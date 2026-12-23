"""Queries and exports of a displayed table through the public HTTP interface."""

from __future__ import annotations

import io

import pyarrow.parquet as parquet
from mori_fixtures import extension_path, metadata, mori_problem, ran, representation, validate
from test_host import require

RELATION = "mori.relation"


async def table(host, scratch, program, name="table"):
    produced = await ran(host, scratch, program(name))
    output = produced["output"]
    assert output is not None, "the table program displayed nothing"
    descriptor = metadata(output["media"], RELATION)
    assert descriptor is not None, "the output does not describe its table"
    drawn = representation(output["media"], "text/html") or representation(
        output["media"], "text/plain"
    )
    assert drawn, "the output has no HTML or text for a stock client to draw"
    assert isinstance(descriptor["revision"], str) and descriptor["revision"]
    assert all(set(column) == {"name", "type"} for column in descriptor["columns"])
    assert isinstance(descriptor["rows"], int)
    route = (
        extension_path(scratch, "mori.relation")
        + f"/executions/{produced['execution']['id']}"
    )
    return descriptor, route


async def test_query_pages_and_profiles_the_described_table(host, scratch, program):
    require(scratch, "mori.relation.query")
    descriptor, route = await table(host, scratch, program)
    assert descriptor["rows"] == 2
    assert len(descriptor["columns"]) == 2

    page = await host.request(
        "POST",
        route + "/query",
        json={
            "revision": descriptor["revision"],
            "query": {"kind": "page", "offset": 0, "limit": 10},
        },
    )
    assert page.status_code == 200, page.text
    body = page.json()
    validate("MoriRelationResult", body)
    assert body["kind"] == "page"
    assert body["total"] == 2
    assert len(body["rows"]) == 2

    profile = await host.request(
        "POST",
        route + "/query",
        json={"revision": descriptor["revision"], "query": {"kind": "profile", "column": 0}},
    )
    assert profile.status_code == 200, profile.text
    assert profile.json()["kind"] == "profile"
    assert profile.json()["total"] == 2


async def test_query_refuses_a_stale_revision_and_unknown_columns(host, scratch, program):
    require(scratch, "mori.relation.query")
    descriptor, route = await table(host, scratch, program)

    stale = mori_problem(
        await host.request(
            "POST",
            route + "/query",
            json={"revision": "stale", "query": {"kind": "page", "offset": 0, "limit": 1}},
        ),
        412,
        "stale-relation",
    )
    assert stale["revision"] == descriptor["revision"]

    outside = await host.request(
        "POST",
        route + "/query",
        json={
            "revision": descriptor["revision"],
            "query": {"kind": "profile", "column": len(descriptor["columns"])},
        },
    )
    assert outside.status_code == 400, outside.text


async def test_export_streams_a_parquet_file(host, scratch, program):
    require(scratch, "mori.relation.export")
    descriptor, route = await table(host, scratch, program, "export")
    assert "parquet" in descriptor.get("export", []), "the exportable table lists no Parquet"

    response = await host.request(
        "POST",
        route + "/export",
        json={"revision": descriptor["revision"], "format": "parquet", "selection": {}},
    )

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].split(";")[0] == "application/vnd.apache.parquet"
    assert int(response.headers["content-length"]) == len(response.content)
    rows = parquet.read_table(io.BytesIO(response.content)).to_pylist()
    assert rows == [{"a": 1, "b": "x"}, {"a": 2, "b": "y"}]


async def test_export_answers_as_the_descriptor_lists(host, scratch, program):
    require(scratch, "mori.relation.export")
    descriptor, route = await table(host, scratch, program)

    response = await host.request(
        "POST",
        route + "/export",
        json={"revision": descriptor["revision"], "format": "parquet", "selection": {}},
    )

    if "parquet" in descriptor.get("export", []):
        assert response.status_code == 200, response.text
    else:
        assert response.status_code == 501, response.text
        assert response.json()["type"].endswith("unsupported-operation")
