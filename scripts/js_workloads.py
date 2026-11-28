"""JavaScript scratch programs for the pinned host suite's queue scenarios."""

import os
from pathlib import Path

import pytest


CASES = {
    "test_interrupt_and_cancel_have_different_queue_scope[interrupt]",
    "test_interrupt_and_cancel_have_different_queue_scope[cancel]",
    "test_cancel_queued_run_leaves_other_runs_untouched",
    "test_idle_interrupt_does_not_arm_future_work",
}

WORKLOADS = {
    "pass": "void 0",
    "import time\ntime.sleep(60)": "for (const end = Date.now() + 60_000; Date.now() < end;) {}",
}


HOST_TESTS = Path(os.environ["MARIMO_CHECKOUT"]).resolve() / "protocols/host/conformance/test_host.py"


def is_queue_case(item):
    return item.path == HOST_TESTS and item.name in CASES


def pytest_collection_finish(session):
    found = {item.name for item in session.items if is_queue_case(item)}
    if found != CASES:
        raise pytest.UsageError(f"Upstream JS queue cases changed: missing {CASES - found}")


@pytest.fixture(autouse=True)
def js_workload(request):
    if not is_queue_case(request.node):
        return
    host = request.getfixturevalue("host")
    monkeypatch = request.getfixturevalue("monkeypatch")
    send = host.request

    async def execute(method, path, **kwargs):
        if method == "POST" and path.endswith("/runtime/execute"):
            body = kwargs["json"]
            kwargs["json"] = {**body, "code": WORKLOADS[body["code"]]}
        return await send(method, path, **kwargs)

    monkeypatch.setattr(host, "request", execute)
