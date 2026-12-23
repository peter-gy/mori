"""Revision-addressed variable reads through the public HTTP interface."""

from __future__ import annotations

import hashlib

from mori_fixtures import extension_path, mori_problem, ran, validate
from test_host import require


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
