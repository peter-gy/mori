"""Hurl requests for the pinned host suite's Python-only cell, run, and queue scenarios.

The host under test serves the example API beside itself and binds its origin as
`{{api}}`. The run case echoes "conformance", which the console's `curl` line shows,
the cell case binds `x` to 1 from an echoed body, and a slow request stands in for a
long computation.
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

WORKLOADS = {
    "x = 1": 'POST {{api}}/echo\n{"x": 1}\nHTTP 200\n[Captures]\nx: jsonpath "$.x"',
    'print("conformance")': "POST {{api}}/echo\n```\nconformance\n```\nHTTP 200",
    "pass": "GET {{api}}/health\nHTTP 200",
    "import time\ntime.sleep(60)": "GET {{api}}/slow?ms=60000\nHTTP 200",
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
