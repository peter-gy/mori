"""Guides for agents on the catalog stream."""

from __future__ import annotations

from pathlib import Path
from uuid import uuid4

from contract import objects
from mori_fixtures import validate


async def test_guides_decode_and_name_their_projects(catalog):
    guides = [frame.message()["mori.guide"] for frame in catalog if frame.event == "mori.guide"]
    projects = {project["id"] for project in objects(catalog, "project")}

    assert guides, "the host publishes no guide"
    for guide in guides:
        validate("MoriGuide", guide)
        if guide["layer"] == "project":
            assert guide["project_id"] in projects, guide["id"]
        else:
            assert "project_id" not in guide, guide["id"]
    assert len({guide["id"] for guide in guides}) == len(guides)
    # A client reads them in this order, and the later one wins.
    narrows = [guide["languages"] is not None for guide in guides if guide["layer"] == "host"]
    assert narrows == sorted(narrows), "a guide for some languages comes before a broader one"


async def test_a_project_guide_follows_its_agents_file(host, catalog):
    project = next(
        (project for project in objects(catalog, "project") if project["root"] is not None),
        None,
    )
    assert project is not None, "no project has a root to keep an AGENTS.md in"
    path = Path(project["root"]) / "AGENTS.md"
    assert not path.exists(), "the project already has an AGENTS.md"
    guide = f"project:{project['id']}"
    body = f"Check every total twice. {uuid4().hex}"

    async with host.watch("/events") as watch:
        await watch.ready()
        path.write_text(body)
        try:
            published = await watch.until(
                lambda frame: frame.event == "mori.guide"
                and frame.message()["mori.guide"]["id"] == guide
            )
            record = published[-1].message()["mori.guide"]
            validate("MoriGuide", record)
            assert record["layer"] == "project"
            assert record["project_id"] == project["id"]
            assert record["body"] == body
            path.write_text(body + " And once more.")
            changed = await watch.until(
                lambda frame: frame.event == "mori.guide"
                and frame.message()["mori.guide"]["id"] == guide
            )
            assert changed[-1].message()["mori.guide"]["body"] == body + " And once more."
        finally:
            path.unlink()
        await watch.until(
            lambda frame: frame.event == "mori.guide.removed"
            and frame.message()["id"] == guide
        )
