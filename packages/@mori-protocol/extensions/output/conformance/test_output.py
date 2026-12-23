"""Previews of capped text outputs and reads of their full text."""

from __future__ import annotations

from mori_fixtures import extension_path, metadata, ran, representation
from test_host import require

PREVIEW = "mori.preview"


async def test_output_read_returns_the_text_a_preview_names(host, scratch, program):
    require(scratch, "mori.output.read")
    produced = await ran(host, scratch, program("long"))
    output = produced["output"]
    preview = metadata(output["media"], PREVIEW)
    assert preview is not None, "the long output carries no preview"
    shown = representation(output["media"], "text/plain")
    assert isinstance(shown, str) and len(shown.encode()) < preview["bytes"]

    response = await host.request(
        "GET",
        extension_path(scratch, "mori.output") + f"/outputs/{output['id']}/text",
        params={"revision": preview["revision"]},
    )

    assert response.status_code == 200, response.text
    text = response.json()
    assert len(text.encode()) == preview["bytes"]
    assert text.startswith(shown.rstrip("…").splitlines()[0][:100])


async def test_output_read_refuses_an_unknown_revision(host, scratch, program):
    require(scratch, "mori.output.read")
    produced = await ran(host, scratch, program("long"))

    response = await host.request(
        "GET",
        extension_path(scratch, "mori.output") + f"/outputs/{produced['output']['id']}/text",
        params={"revision": "replaced"},
    )

    assert response.status_code == 404, response.text
