"""App-config edits under the app config's own etag."""

from __future__ import annotations

from uuid import uuid4

from contract import accepted, problem
from mori_fixtures import extension_path
from test_host import create_cell, edit, notebook_path, replace_cell, require


def configure(host, scratch, base_etag, key=None, **change):
    return host.request(
        "POST",
        extension_path(scratch, "mori.notebook") + "/app-config",
        key=key,
        json={"base_etag": base_etag, **change},
    )


async def test_configure_replaces_keys_and_publishes_the_document(host, scratch):
    require(scratch, "mori.notebook.configure")
    path = notebook_path(scratch)
    snapshot = await host.snapshot(path + "/events", params={"kinds": "document"})
    document = next(f.message()["document"] for f in snapshot if f.event == "document")

    async with host.watch(path + "/events", params={"kinds": "document"}) as watch:
        await watch.ready()
        answer = accepted(
            await configure(host, scratch, document["app_config_etag"], set={"example.width": 3}),
            200,
            "EditResponse",
        )
        assert answer["document"]["app_config"]["example.width"] == 3
        assert answer["document"]["app_config_etag"] != document["app_config_etag"]
        published = await watch.until(
            lambda f: f.event == "document"
            and f.message()["document"]["app_config_etag"]
            == answer["document"]["app_config_etag"]
        )
        assert published[-1].message()["document"] == answer["document"]

    removed = accepted(
        await configure(
            host, scratch, answer["document"]["app_config_etag"], remove=["example.width"]
        ),
        200,
        "EditResponse",
    )
    assert "example.width" not in removed["document"]["app_config"]


async def test_configure_refuses_a_stale_etag_with_the_current_document(host, scratch):
    require(scratch, "mori.notebook.configure")

    stale = problem(await configure(host, scratch, "stale", set={"example.width": 1}), 412, "precondition-failed")

    assert stale["index"] == 0
    assert stale["cell"] is None
    assert "app_config_etag" in stale["document"]


async def test_configure_checks_the_keys_the_host_owns(host, scratch):
    require(scratch, "mori.notebook.configure")

    problem(await configure(host, scratch, "*", set={"mori.guide": 3}), 400, "invalid-request")
    problem(
        await configure(host, scratch, "*", set={"mori.canvas": {"version": 2}}),
        400,
        "invalid-request",
    )
    problem(await configure(host, scratch, "*", set={"mori.example": 1}), 403, "forbidden")
    problem(await configure(host, scratch, "*", remove=["mori.example"]), 403, "forbidden")


async def test_configure_keeps_null_and_ignores_a_missing_key(host, scratch):
    require(scratch, "mori.notebook.configure")

    answer = accepted(
        await configure(
            host, scratch, "*", set={"example.width": None}, remove=["example.missing"]
        ),
        200,
        "EditResponse",
    )

    assert answer["document"]["app_config"]["example.width"] is None


async def test_configure_refuses_an_ambiguous_change(host, scratch):
    require(scratch, "mori.notebook.configure")

    problem(await configure(host, scratch, "*"), 400, "invalid-request")
    problem(
        await configure(
            host, scratch, "*", set={"example.width": 1}, remove=["example.width"]
        ),
        400,
        "invalid-request",
    )


async def test_configure_and_cell_edits_do_not_conflict(host, scratch):
    require(scratch, "mori.notebook.configure", "notebook.edit")
    path = notebook_path(scratch)
    created = accepted(
        await edit(host, path, [create_cell("check_a", "")]), 200, "EditResponse"
    )

    edited = accepted(
        await edit(host, path, [create_cell("check_b", "")]), 200, "EditResponse"
    )
    assert edited["document"]["app_config_etag"] == created["document"]["app_config_etag"]
    configured = accepted(
        await configure(
            host, scratch, created["document"]["app_config_etag"], set={"example.width": 1}
        ),
        200,
        "EditResponse",
    )

    assert configured["document"]["order_etag"] == edited["document"]["order_etag"]
    accepted(
        await edit(
            host, path, [replace_cell("check_a", "", created["cells"]["check_a"]["etag"])]
        ),
        200,
        "EditResponse",
    )


async def test_configure_retry_returns_the_first_answer(host, scratch):
    require(scratch, "mori.notebook.configure")
    key = uuid4().hex
    first = await configure(host, scratch, "*", key=key, set={"example.width": 1})
    accepted(await configure(host, scratch, "*", set={"example.width": 2}), 200, "EditResponse")

    again = await configure(host, scratch, "*", key=key, set={"example.width": 1})

    assert accepted(again, 200, "EditResponse") == accepted(first, 200, "EditResponse")
    problem(
        await configure(host, scratch, "*", key=key, set={"example.width": 3}), 409, "conflict"
    )


async def test_configure_marks_a_retry_whose_change_no_longer_stands(host, scratch):
    require(scratch, "mori.notebook.configure")
    key = uuid4().hex

    async def width(value, key=None):
        answer = await configure(host, scratch, "*", key=key, set={"example.width": value})
        accepted(answer, 200, "EditResponse")
        return answer.headers.get("mori-replay")

    assert await width(1, key) is None
    assert await width(1, key) is None
    assert await width(2) is None
    assert await width(1, key) == "superseded"
    assert await width(1) is None
    assert await width(1, key) is None
