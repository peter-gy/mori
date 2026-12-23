"""Hurl requests for the pinned host suite's Python-only cell, run, and queue scenarios.

The host under test reads a JavaScript host through the marimo host protocol as
`{{js_api}}`, with its token as the secret `{{js_token}}`, and the id of a notebook
there whose cell bound `price` to 17 as `{{source}}`. The run case asks for a name
spelled "conformance", which the console's `curl` line shows, the cell case binds `x`
to the status of a read the host refuses, and the catalog's event stream, which never
ends, stands in for a long computation.
"""

import os
from pathlib import Path

import pytest


RUN_CASE = 'test_run[print("conformance")-succeeded-succeeded]'
CELL_CASE = "test_run_cells"

CASES = {
    RUN_CASE,
    CELL_CASE,
    "test_interrupt_and_cancel_have_different_queue_scope[interrupt]",
    "test_interrupt_and_cancel_have_different_queue_scope[cancel]",
    "test_cancel_queued_run_leaves_other_runs_untouched",
    "test_idle_interrupt_does_not_arm_future_work",
}

READ = "GET {{js_api}}/extensions/mori.value/notebooks/{{source}}/value?name=%s&execution_id=unknown&update=0\nAuthorization: Bearer {{js_token}}\nHTTP 412"

WORKLOADS = {
    "x = 1": READ % "price" + '\n[Captures]\nx: jsonpath "$.status"',
    'print("conformance")': READ % "conformance",
    "pass": READ % "price",
    "import time\ntime.sleep(60)": "GET {{js_api}}/events\nAuthorization: Bearer {{js_token}}\nHTTP 200",
}


HOST_TESTS = Path(os.environ["MARIMO_CHECKOUT"]).resolve() / "protocols/host/conformance/test_host.py"


def is_python_case(item):
    return item.path == HOST_TESTS and item.name in CASES


def pytest_collection_modifyitems(items):
    for item in items:
        if is_python_case(item) and item.name == RUN_CASE:
            # The case asserts that the run's origin echoes the submitted code.
            item.callspec.params["code"] = WORKLOADS[item.callspec.params["code"]]


def pytest_collection_finish(session):
    found = {item.name for item in session.items if is_python_case(item)}
    if found != CASES:
        raise pytest.UsageError(f"Upstream Python-only cases changed: missing {CASES - found}")


@pytest.fixture(autouse=True)
def hurl_workload(request):
    if not is_python_case(request.node):
        return
    if request.node.name == RUN_CASE:
        return
    monkeypatch = request.getfixturevalue("monkeypatch")
    host = request.getfixturevalue("host")
    send = host.request

    async def execute(method, path, **kwargs):
        if method == "POST" and path.endswith("/runtime/execute"):
            body = kwargs["json"]
            kwargs["json"] = {**body, "code": WORKLOADS[body["code"]]}
        if method == "POST" and path.endswith("/edits"):
            body = kwargs["json"]
            kwargs["json"] = {
                **body,
                "changes": [
                    {**change, "cell": {**change["cell"], "code": WORKLOADS[change["cell"]["code"]]}}
                    if change["kind"] == "create_cell" and change["cell"]["code"] in WORKLOADS
                    else change
                    for change in body["changes"]
                ],
            }
        return await send(method, path, **kwargs)

    monkeypatch.setattr(host, "request", execute)
