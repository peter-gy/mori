"""Guides for agents on the catalog stream."""

from __future__ import annotations

from contract import objects
from mori_fixtures import validate


async def test_guides_decode_and_name_their_projects(catalog):
    guides = [frame.message()["mori.guide"] for frame in catalog if frame.event == "mori.guide"]
    projects = {project["id"] for project in objects(catalog, "project")}

    for guide in guides:
        validate("MoriGuide", guide)
        if guide["layer"] == "project":
            assert guide["project_id"] in projects, guide["id"]
        else:
            assert guide["project_id"] is None, guide["id"]
    assert len({guide["id"] for guide in guides}) == len(guides)
