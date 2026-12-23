"""File formats a project lists and the uploads it imports."""

from __future__ import annotations

from uuid import uuid4

import pytest
from contract import accepted, objects, problem
from mori_fixtures import validate
from test_host import notebook_path

CSV = b"region,revenue\nEU,120\nUS,80\n"


def importing_project(catalog):
    project = next(
        (p for p in objects(catalog, "project") if "mori.files.import" in p["operations"]), None
    )
    if project is None:
        pytest.skip("no project offers mori.files.import")
    return f"/extensions/mori.files/projects/{project['id']}"


def upload(host, route, filename, content, key=None):
    return host.request(
        "POST",
        route,
        key=key,
        params={"filename": filename},
        content=content,
        headers={"content-type": "application/octet-stream"},
    )


async def test_import_registers_one_notebook_for_a_file(host, catalog):
    route = importing_project(catalog)
    formats = await host.request("GET", route + "/formats")
    assert formats.status_code == 200, formats.text
    validate("MoriFileFormats", formats.json())
    assert ".csv" in {f["extension"] for f in formats.json()["formats"]}
    name = f"conformance-{uuid4().hex}.csv"
    key = uuid4().hex

    async with host.watch(params={"kinds": "notebook"}) as watch:
        await watch.ready()
        record = accepted(await upload(host, route, name, CSV, key), 201, "Notebook")
        frames = await watch.until(
            lambda frame: frame.event == "notebook"
            and frame.message()["notebook"]["id"] == record["id"]
        )
    try:
        assert frames[-1].message()["request_id"] == key
        again = accepted(await upload(host, route, name, CSV, key), 201, "Notebook")
        assert again["id"] == record["id"]
        problem(await upload(host, route, name, CSV + b"JP,1\n", key), 409, "conflict")
        problem(await upload(host, route, name, CSV), 409, "conflict")
    finally:
        await host.request("DELETE", notebook_path(record))


@pytest.mark.parametrize(
    ("filename", "content"),
    [("../escape.csv", CSV), ("program.exe", CSV), ("empty.csv", b"")],
)
async def test_import_refuses_what_it_cannot_store(host, catalog, filename, content):
    route = importing_project(catalog)
    before = objects(catalog, "notebook")

    problem(await upload(host, route, filename, content), 400, "invalid-request")

    after = objects(await host.snapshot(), "notebook")
    assert {n["id"] for n in after} == {n["id"] for n in before}
