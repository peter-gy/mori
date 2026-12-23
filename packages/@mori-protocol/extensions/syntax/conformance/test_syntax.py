"""The syntax record of each document revision, and cells that run only by name."""

from __future__ import annotations

from uuid import uuid4

import pytest
from contract import accepted, document_state, objects
from mori_fixtures import validate
from test_host import create_cell, edit, finish_run, notebook_path, require, start


def syntax_of(snapshot):
    records = objects(snapshot, "mori.syntax")
    assert len(records) == 1, "a snapshot carries one syntax record"
    validate("MoriSyntax", records[0])
    return records[0]


async def test_syntax_describes_each_document_revision(host, scratch, program):
    require(scratch, "notebook.edit")
    path = notebook_path(scratch)
    key = uuid4().hex
    async with host.watch(path + "/events") as watch:
        await watch.ready()
        accepted(
            await edit(host, path, [create_cell("check_a", program("value"))], key=key),
            200,
            "EditResponse",
        )
        frames = await watch.until(
            lambda f: f.event == "document" and f.message().get("request_id") == key
        )

    document = frames[-1].message()["document"]
    published = objects(frames, "mori.syntax")
    assert published, "the change group ends before its syntax"
    assert published[-1]["document_etag"] == document["etag"]
    snapshot = await host.snapshot(path + "/events")
    record = syntax_of(snapshot)
    _, cells = document_state(snapshot)
    assert record["document_etag"] == document["etag"]
    assert {id: cell["etag"] for id, cell in record["cells"].items()} == {
        id: cells[id]["etag"] for id in record["cells"]
    }
    assert "check_a" in record["cells"]


async def test_a_manual_cell_runs_only_by_name(host, scratch, program, pytestconfig):
    if pytestconfig.getoption("--mori-engine") != "hurl":
        pytest.skip("the engine has no manual cells")
    require(scratch, "notebook.edit", "runtime.start", "runtime.run")
    path = notebook_path(scratch)
    accepted(
        await edit(
            host,
            path,
            [
                create_cell("check_value", program("value")),
                create_cell(
                    "check_post",
                    "POST {{files}}/rows.json?price={{price}}\nHTTP *\n[Captures]\nposted: status",
                ),
                create_cell("check_reader", "GET {{files}}/rows.json?posted={{posted}}\nHTTP 200"),
            ],
        ),
        200,
        "EditResponse",
    )
    record = syntax_of(await host.snapshot(path + "/events"))
    assert record["cells"]["check_post"]["manual"]
    assert not record["cells"]["check_value"]["manual"]

    async def run(cell):
        async with host.watch(path + "/events") as watch:
            await watch.ready()
            key = uuid4().hex
            begun = accepted(
                await host.request(
                    "POST", path + "/runtime/runs", key=key, json={"cells": [{"id": cell}]}
                ),
                202,
                "Run",
            )
            _, executions = await finish_run(watch, begun, key, "succeeded")
        return {execution["cell_id"] for execution in executions}

    async with host.watch(path + "/events") as watch:
        await watch.ready()
        await start(host, path, watch)
    assert "check_post" not in await run("check_value"), "a dependent manual cell ran"
    assert "check_post" not in await run("check_reader"), "an ancestor manual cell ran"
    assert "check_post" in await run("check_post")
