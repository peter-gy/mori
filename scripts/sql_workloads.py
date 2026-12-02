"""SQL scratch programs for the pinned host suite's Python-only run and queue scenarios.

A SQL host reports a scratch result as an `output` item and has no console stream,
so the successful run case reads its expected text from the run's rendered outputs.
"""

import os
from pathlib import Path

import pytest


RUN_CASE = 'test_run[print("conformance")-succeeded-succeeded]'

CASES = {
    RUN_CASE,
    "test_interrupt_and_cancel_have_different_queue_scope[interrupt]",
    "test_interrupt_and_cancel_have_different_queue_scope[cancel]",
    "test_cancel_queued_run_leaves_other_runs_untouched",
    "test_idle_interrupt_does_not_arm_future_work",
}

WORKLOADS = {
    'print("conformance")': "SELECT 'conformance' AS conformance",
    "pass": "SELECT 1",
    "import time\ntime.sleep(60)": "SELECT count(*) FROM range(100000000) a, range(100000000) b",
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
def sql_workload(request):
    if not is_python_case(request.node):
        return
    monkeypatch = request.getfixturevalue("monkeypatch")
    if request.node.name == RUN_CASE:
        objects = request.module.objects

        def rendered(snapshot, kind):
            if kind != "console":
                return objects(snapshot, kind)
            return [
                {"content": {"text": output["media"]["data"]}}
                for output in objects(snapshot, "output")
                if output["media"] is not None
            ]

        monkeypatch.setattr(request.module, "objects", rendered)
        return
    host = request.getfixturevalue("host")
    send = host.request

    async def execute(method, path, **kwargs):
        if method == "POST" and path.endswith("/runtime/execute"):
            body = kwargs["json"]
            kwargs["json"] = {**body, "code": WORKLOADS[body["code"]]}
        return await send(method, path, **kwargs)

    monkeypatch.setattr(host, "request", execute)
