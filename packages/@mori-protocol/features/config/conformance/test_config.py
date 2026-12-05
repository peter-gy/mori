"""App-config edits under the app config's own etag."""

from __future__ import annotations

from contract import accepted, problem
from test_host import notebook_path, require


def configure(host, scratch, base_etag, keys):
    return host.request(
        "POST",
        notebook_path(scratch) + "/app-config",
        json={"base_etag": base_etag, "set": keys},
    )


async def test_configure_replaces_keys_and_publishes_the_document(host, scratch):
    require(scratch, "mori.notebook.configure")
    path = notebook_path(scratch)
    snapshot = await host.snapshot(path + "/events", params={"kinds": "document"})
    document = next(f.message()["document"] for f in snapshot if f.event == "document")

    async with host.watch(path + "/events", params={"kinds": "document"}) as watch:
        await watch.ready()
        answer = accepted(
            await configure(host, scratch, document["app_config_etag"], {"example.width": 3}),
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
            host, scratch, answer["document"]["app_config_etag"], {"example.width": None}
        ),
        200,
        "EditResponse",
    )
    assert "example.width" not in removed["document"]["app_config"]


async def test_configure_refuses_a_stale_etag_with_the_current_document(host, scratch):
    require(scratch, "mori.notebook.configure")

    stale = problem(await configure(host, scratch, "stale", {"example.width": 1}), 412, "precondition-failed")

    assert stale["index"] == 0
    assert stale["cell"] is None
    assert "app_config_etag" in stale["document"]


async def test_configure_checks_the_keys_the_host_owns(host, scratch):
    require(scratch, "mori.notebook.configure")

    invalid = problem(await configure(host, scratch, "*", {"mori.guide": 3}), 400, "invalid-request")
    owned = problem(await configure(host, scratch, "*", {"mori.example": 1}), 403, "forbidden")

    assert invalid["status"] == 400 and owned["status"] == 403
