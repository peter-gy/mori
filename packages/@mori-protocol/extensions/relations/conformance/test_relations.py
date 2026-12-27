"""Queries and exports of a displayed table through the public HTTP interface."""

from __future__ import annotations

import io
import json

import pyarrow.parquet as parquet
import pytest
from contract import document_state, objects, problem
from mori_fixtures import extension_path, metadata, mori_problem, ran, representation, validate
from test_host import notebook_path, require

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
        problem(response, 501, "unsupported-operation")


async def test_export_as_sql_answers_a_query_and_keeps_the_notebook(host, scratch, program):
    require(scratch, "mori.relation.export")
    descriptor, route = await table(host, scratch, program, "export")
    path = notebook_path(scratch)
    before = document_state(await host.snapshot(path + "/events"))
    request = {"format": "sql", "selection": {"columns": [0]}}

    answer = await host.request(
        "POST", route + "/export", json={"revision": descriptor["revision"], **request}
    )
    stale = mori_problem(
        await host.request("POST", route + "/export", json={"revision": "stale", **request}),
        412,
        "stale-relation",
    )

    if "sql" in descriptor["export"]:
        assert answer.status_code == 200, answer.text
        assert answer.headers["content-type"].split(";")[0] == "application/sql"
        assert "select" in answer.text.lower()
    else:
        problem(answer, 501, "unsupported-operation")
    assert stale["revision"] == descriptor["revision"]
    assert document_state(await host.snapshot(path + "/events")) == before


async def select(host, route, descriptor, **query):
    """The rows a page of the table holds under `query`."""
    response = await host.request(
        "POST",
        route + "/query",
        json={
            "revision": descriptor["revision"],
            "query": {"kind": "page", "offset": 0, "limit": 10, **query},
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    validate("MoriRelationResult", body)
    return [row[0] for row in body["rows"]]


async def test_query_sorts_by_value_with_nulls_last(host, scratch, program):
    require(scratch, "mori.relation.query")
    descriptor, route = await table(host, scratch, program, "sparse")
    names = {"columns": [1]}

    up = await select(host, route, descriptor, sort=[{"column": 0, "direction": "asc"}], **names)
    down = await select(host, route, descriptor, sort=[{"column": 0, "direction": "desc"}], **names)

    assert up == ["Two", "Ten", "None"], "an ascending sort compares numbers and puts nulls last"
    assert down == ["Ten", "Two", "None"], "a descending sort puts nulls last"


async def test_query_filters_by_value_text_and_null(host, scratch, program):
    require(scratch, "mori.relation.query")
    descriptor, route = await table(host, scratch, program, "sparse")

    async def names(*filters, **query):
        return sorted(
            await select(host, route, descriptor, columns=[1], filters=list(filters), **query)
        )

    def compare(op, value, column=0):
        return {"column": column, "op": op, "value": value}

    assert await names(compare("gt", "1.5")) == ["Ten", "Two"]
    assert await names(compare("gt", "2")) == ["Ten"]
    assert await names(compare("eq", "2.5")) == []
    assert await names(compare("ne", "2")) == ["Ten"], "a null cell passes a comparison"
    assert await names({"column": 0, "op": "is_null"}) == ["None"]
    assert await names({"column": 0, "op": "not_null"}) == ["Ten", "Two"]
    assert await names(compare("contains", "tEN", 1)) == ["Ten"]
    assert await names(compare("gte", "2"), compare("lt", "10")) == ["Two"]
    assert await names(search="tW") == ["Two"]


async def test_query_ends_a_page_at_the_byte_budget(host, scratch, program):
    require(scratch, "mori.relation.query")
    descriptor, route = await table(host, scratch, program, "wide")
    offset, pages = 0, 0
    while offset < descriptor["rows"]:
        response = await host.request(
            "POST",
            route + "/query",
            json={
                "revision": descriptor["revision"],
                "query": {"kind": "page", "offset": offset, "limit": 1000},
            },
        )
        assert response.status_code == 200, response.text
        page = response.json()
        assert page["total"] == descriptor["rows"]
        assert page["rows"], "a page before the last row is empty"
        size = sum(
            len(json.dumps(row, separators=(",", ":"), ensure_ascii=False).encode()) + 1
            for row in page["rows"]
        )
        assert size <= 4 * 1024 * 1024 or len(page["rows"]) == 1
        offset += len(page["rows"])
        pages += 1
    assert offset == descriptor["rows"]
    assert pages > 1, "the table fits one page, so it never meets the budget"


async def test_query_refuses_repeated_columns(host, scratch, program):
    require(scratch, "mori.relation.query")
    descriptor, route = await table(host, scratch, program)

    for repeated in (
        {"columns": [0, 0]},
        {"sort": [{"column": 0, "direction": "asc"}, {"column": 0, "direction": "desc"}]},
    ):
        problem(
            await host.request(
                "POST",
                route + "/query",
                json={
                    "revision": descriptor["revision"],
                    "query": {"kind": "page", "offset": 0, "limit": 1, **repeated},
                },
            ),
            400,
            "invalid-request",
        )


async def test_query_finds_no_table_where_none_is_shown(host, scratch, program):
    require(scratch, "mori.relation.query")
    produced = await ran(host, scratch, program("value"))
    body = {"revision": "r1", "query": {"kind": "page", "offset": 0, "limit": 1}}

    for execution in (produced["execution"]["id"], "missing"):
        route = extension_path(scratch, "mori.relation") + f"/executions/{execution}"
        problem(await host.request("POST", route + "/query", json=body), 404, "not-found")


async def test_export_is_refused_where_the_notebook_does_not_offer_it(host, catalog, scratch):
    if "mori.relation.export" in scratch["operations"]:
        pytest.skip("the notebook offers mori.relation.export")
    offered = objects(catalog, "host")[0]["operations"]

    response = await host.request(
        "POST",
        extension_path(scratch, "mori.relation") + "/executions/missing/export",
        content=b"not json",
    )

    if "mori.relation.export" in offered:
        problem(response, 403, "forbidden")
    else:
        problem(response, 501, "unsupported-operation")
