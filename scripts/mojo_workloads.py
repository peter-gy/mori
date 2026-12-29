"""Mojo programs for the pinned host suite's Python-only cell and queue scenarios."""

import os
from pathlib import Path

import pytest


CELL_CASE = "test_run_cells"

CASES = {
    CELL_CASE,
    "test_interrupt_and_cancel_have_different_queue_scope[interrupt]",
    "test_interrupt_and_cancel_have_different_queue_scope[cancel]",
    "test_cancel_queued_run_leaves_other_runs_untouched",
    "test_idle_interrupt_does_not_arm_future_work",
}

WORKLOADS = {
    "x = 1": "var x = 1",
    "pass": "pass",
    "import time\ntime.sleep(60)": (
        'from std.python import Python\n_ = Python.import_module("time").sleep(60)'
    ),
}


HOST_TESTS = Path(os.environ["MARIMO_CHECKOUT"]).resolve() / "protocols/host/conformance/test_host.py"


def is_python_case(item):
    return item.path == HOST_TESTS and item.name in CASES


def pytest_collection_finish(session):
    found = {item.name for item in session.items if is_python_case(item)}
    if found != CASES:
        raise pytest.UsageError(f"Upstream Python-only cases changed: missing {CASES - found}")


@pytest.fixture(autouse=True)
def mojo_workload(request):
    if not is_python_case(request.node):
        return
    host = request.getfixturevalue("host")
    monkeypatch = request.getfixturevalue("monkeypatch")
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
