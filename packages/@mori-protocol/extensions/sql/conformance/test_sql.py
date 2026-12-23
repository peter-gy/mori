"""The catalog, draft previews, Selection SQL, and joins of a SQL host."""

from __future__ import annotations

from uuid import uuid4

import pytest
from contract import accepted, document_state, objects, problem
from mori_fixtures import extension_path, metadata, mori_problem, ran, validate
from test_host import notebook_path, require


async def catalog_of(host, scratch):
    response = await host.request("GET", extension_path(scratch, "mori.sql") + "/catalog")
    assert response.status_code == 200, response.text
    validate("MoriSqlCatalog", response.json())
    return response.json()


async def relation_after(host, scratch, statement):
    """The catalog relation `checked` after a new cell ran `statement`."""
    require(scratch, "mori.sql.catalog", "mori.sql.catalog.query")
    await ran(host, scratch, statement)
    catalog = await catalog_of(host, scratch)
    found = [relation for relation in catalog["relations"] if relation["name"] == "checked"]
    assert len(found) == 1, "the catalog misses the table a run created"
    return found[0]


def query_catalog(host, scratch, relation, **changes):
    return host.request(
        "POST",
        extension_path(scratch, "mori.sql") + "/catalog/query",
        json={
            "reference": relation["reference"],
            "revision": relation["revision"],
            "query": {"kind": "page", "offset": 0, "limit": 10},
            **changes,
        },
    )


async def test_catalog_answers_without_a_runtime(host, scratch):
    require(scratch, "mori.sql.catalog")

    await catalog_of(host, scratch)

    snapshot = await host.snapshot(notebook_path(scratch) + "/events")
    assert not objects(snapshot, "runtime"), "reading the catalog started a runtime"


async def test_catalog_query_reads_a_relation_at_its_revision(host, scratch):
    relation = await relation_after(
        host, scratch, "CREATE TABLE checked AS SELECT 1 AS a UNION ALL SELECT 2"
    )

    page = await query_catalog(host, scratch, relation)
    missing = await query_catalog(host, scratch, relation, reference='"main"."missing"')

    assert page.status_code == 200, page.text
    validate("MoriRelationResult", page.json())
    assert page.json()["total"] == 2
    problem(missing, 404, "not-found")


async def test_catalog_query_refuses_a_changed_relation(host, scratch):
    before = await relation_after(host, scratch, "CREATE TABLE checked AS SELECT 1 AS a")
    after = await relation_after(host, scratch, "ALTER TABLE checked ADD COLUMN b INTEGER")
    assert after["revision"] != before["revision"]

    stale = mori_problem(
        await query_catalog(host, scratch, before), 412, "stale-catalog-relation"
    )

    assert stale["revision"] == after["revision"]


async def test_preview_leaves_the_notebook_as_it_is(host, scratch):
    require(scratch, "mori.sql.preview")
    path = notebook_path(scratch)
    before = document_state(await host.snapshot(path + "/events"))
    route = extension_path(scratch, "mori.sql") + "/preview"

    accepted(await host.request("POST", route, json={"code": "SELECT 1 AS a"}), 200, "Media")

    after = await host.snapshot(path + "/events")
    assert document_state(after) == before
    assert not objects(after, "run") and not objects(after, "runtime")


@pytest.mark.parametrize("code", ["CREATE TABLE t (a INTEGER)", "SELECT 1; SELECT 2"])
async def test_preview_refuses_anything_but_one_select(host, scratch, code):
    require(scratch, "mori.sql.preview")

    response = await host.request(
        "POST", extension_path(scratch, "mori.sql") + "/preview", json={"code": code}
    )

    problem(response, 400, "invalid-request")


async def test_selection_checks_the_revision_and_keeps_the_notebook(host, scratch, program):
    require(scratch, "mori.sql.selection")
    produced = await ran(host, scratch, program("export"))
    path = notebook_path(scratch)
    before = document_state(await host.snapshot(path + "/events"))
    descriptor = metadata(produced["output"]["media"], "mori.relation")
    route = (
        extension_path(scratch, "mori.sql")
        + f"/executions/{produced['execution']['id']}/selection"
    )

    selected = await host.request(
        "POST",
        route,
        json={"revision": descriptor["revision"], "selection": {"columns": [0]}},
    )
    stale = mori_problem(
        await host.request("POST", route, json={"revision": "stale", "selection": {}}),
        412,
        "stale-relation",
    )

    assert selected.status_code == 200, selected.text
    validate("MoriSqlSelection", selected.json())
    assert stale["revision"] == descriptor["revision"]
    assert document_state(await host.snapshot(path + "/events")) == before


def joining_project(catalog):
    project = next(
        (p for p in objects(catalog, "project") if "mori.sql.join" in p["operations"]), None
    )
    if project is None:
        pytest.skip("no project offers mori.sql.join")
    return f"/extensions/mori.sql/projects/{project['id']}"


async def test_join_attaches_two_sources_once(host, catalog):
    route = joining_project(catalog)
    answer = await host.request("GET", route + "/sources")
    assert answer.status_code == 200, answer.text
    sources = answer.json()
    for source in sources:
        validate("MoriSqlSource", source)
    left = sources[0]
    right = next(
        (s for s in sources[1:] if s["dialect"] == left["dialect"]), None
    )
    assert right is not None, "the project has no two sources of one engine"
    body = {"left": left["id"], "right": right["id"]}
    key = uuid4().hex

    first = accepted(await host.request("POST", route + "/join", key=key, json=body), 201, "Notebook")
    again = accepted(await host.request("POST", route + "/join", key=key, json=body), 201, "Notebook")

    try:
        assert again["id"] == first["id"]
        records = objects(await host.snapshot(), "notebook")
        assert [r["id"] for r in records].count(first["id"]) == 1
        problem(
            await host.request(
                "POST", route + "/join", key=key, json={"left": right["id"], "right": left["id"]}
            ),
            409,
            "conflict",
        )
        problem(
            await host.request(
                "POST", route + "/join", json={"left": left["id"], "right": left["id"]}
            ),
            400,
            "invalid-request",
        )
    finally:
        await host.request("DELETE", notebook_path(first))
