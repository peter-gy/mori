"""Revision-addressed variable reads through the public HTTP interface."""

from __future__ import annotations

import hashlib
from uuid import uuid4

from contract import accepted, ended, problem
from mori_fixtures import extension_path, mori_problem, ran, validate
from test_host import finish_run, notebook_path, require


def read(host, notebook, variable, accept="application/json", update=None):
    revision = variable["revision"]
    return host.request(
        "GET",
        extension_path(notebook, "mori.value") + "/value",
        params={
            "name": variable["name"],
            "execution_id": revision["execution_id"],
            "update": revision["update"] if update is None else update,
        },
        headers={"accept": accept},
    )


async def test_value_reads_the_published_revision(host, scratch, program):
    require(scratch, "mori.value.read")
    produced = await ran(host, scratch, program("value"))
    price = next(v for v in produced["variables"] if v["name"] == "price")

    response = await read(host, scratch, price)

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].split(";")[0] == "application/json"
    assert response.json() == 17
    assert response.headers["mori-digest"] == hashlib.sha256(response.content).hexdigest()
    assert response.headers["mori-capture"] in ("sample", "snapshot")
    assert response.headers["mori-captured-at"]


async def test_value_refuses_a_revision_the_name_no_longer_holds(host, scratch, program):
    require(scratch, "mori.value.read")
    produced = await ran(host, scratch, program("value"))
    price = next(v for v in produced["variables"] if v["name"] == "price")

    stale = mori_problem(
        await read(host, scratch, price, update=price["revision"]["update"] + 1),
        412,
        "stale-revision",
    )

    validate("Variable", stale["variable"])
    assert stale["variable"]["revision"] == price["revision"]


async def test_value_lists_the_encodings_it_can_produce(host, scratch, program):
    require(scratch, "mori.value.read")
    produced = await ran(host, scratch, program("value"))
    price = next(v for v in produced["variables"] if v["name"] == "price")

    refused = mori_problem(await read(host, scratch, price, accept="text/csv"), 406, "not-acceptable")

    assert "json" in refused["encodings"]


async def test_value_refuses_the_revision_a_new_run_replaced(host, scratch, program):
    require(scratch, "mori.value.read", "runtime.run")
    produced = await ran(host, scratch, program("value"))
    price = next(v for v in produced["variables"] if v["name"] == "price")
    path = notebook_path(scratch)
    async with host.watch(path + "/events") as watch:
        await watch.ready()
        key = uuid4().hex
        run = accepted(
            await host.request(
                "POST", path + "/runtime/runs", key=key, json={"cells": [{"id": produced["cell"]}]}
            ),
            202,
            "Run",
        )
        await finish_run(watch, run, key, "succeeded")

    stale = mori_problem(await read(host, scratch, price), 412, "stale-revision")

    assert stale["variable"]["name"] == "price"
    assert stale["variable"]["revision"] != price["revision"]
    current = await read(host, scratch, stale["variable"])
    assert (current.status_code, current.json()) == (200, 17)


async def test_value_answers_null_for_a_name_nothing_binds(host, scratch, program):
    require(scratch, "mori.value.read")
    produced = await ran(host, scratch, program("value"))
    price = next(v for v in produced["variables"] if v["name"] == "price")

    stale = mori_problem(
        await read(host, scratch, {**price, "name": "missing"}), 412, "stale-revision"
    )

    assert stale["variable"] is None


async def test_value_of_a_stopped_runtime_is_a_snapshot_or_refused(host, scratch, program):
    require(scratch, "mori.value.read", "runtime.stop")
    produced = await ran(host, scratch, program("value"))
    price = next(v for v in produced["variables"] if v["name"] == "price")
    path = notebook_path(scratch)
    async with host.watch(path + "/events") as watch:
        await watch.ready()
        assert (await host.request("DELETE", path + "/runtime")).status_code == 202
        await watch.until(ended)

    response = await read(host, scratch, price)

    if response.status_code == 200:
        assert response.headers["mori-capture"] == "snapshot"
        assert response.json() == 17
    else:
        problem(response, 409, "no-runtime")
