"""Code that is tried before the document has it."""

from __future__ import annotations

from uuid import uuid4

import pytest
from contract import problem
from mori_fixtures import extension_path, ran, validate
from test_host import notebook_path, require


async def snapshot(host, scratch):
    async with host.watch(notebook_path(scratch) + "/events") as watch:
        return await watch.ready()


def cells(frames):
    found = [frame.message()["cell"] for frame in frames if frame.event == "cell"]
    return {cell["id"]: cell for cell in found}


def attempt(host, scratch, cell, code, base=None, key=None):
    return host.request(
        "POST",
        extension_path(scratch, "mori.cell") + f"/cells/{cell['id']}/try",
        key=key,
        json={"base_etag": base or cell["etag"], "code": code},
    )


async def first_cell(host, scratch, program):
    """The first cell of a notebook that ran, and whether its code can be tried."""
    require(scratch, "mori.cell.try")
    await ran(host, scratch, program("value"))
    frames = await snapshot(host, scratch)
    cell = next(iter(cells(frames).values()))
    syntax = next(
        frame.message()["mori.syntax"] for frame in frames if frame.event == "mori.syntax"
    )
    return cell, syntax["cells"].get(cell["id"], {}).get("reversible", False)


async def opened(host, scratch, program):
    cell, reversible = await first_cell(host, scratch, program)
    if not reversible:
        pytest.skip("a run of this cell cannot be taken back")
    return cell


async def test_code_that_cannot_be_taken_back_is_refused(host, scratch, program):
    cell, reversible = await first_cell(host, scratch, program)
    if reversible:
        pytest.skip("a run of this cell can be taken back")

    problem(await attempt(host, scratch, cell, cell["code"] + "\n"), 400, "invalid-request")


async def test_code_that_does_not_fit_changes_nothing(host, scratch, program):
    cell = await opened(host, scratch, program)
    before = [frame.message() for frame in await snapshot(host, scratch) if frame.event != "attachment"]

    response = await attempt(host, scratch, cell, cell["code"] + "\n(")

    assert response.status_code == 200, response.text
    tried = response.json()
    validate("MoriTried", tried)
    assert (tried["kind"], tried["cell_id"]) == ("refused", cell["id"])
    after = [frame.message() for frame in await snapshot(host, scratch) if frame.event != "attachment"]
    assert after == before


async def test_code_that_fits_is_edited_and_run(host, scratch, program):
    cell = await opened(host, scratch, program)
    key = uuid4().hex

    async with host.watch(notebook_path(scratch) + "/events") as watch:
        await watch.ready()
        response = await attempt(host, scratch, cell, cell["code"] + "\n", key=key)
        tried = response.json()
        frames = await watch.until(
            lambda frame: (
                frame.event == "run"
                and frame.message()["run"]["id"] == tried["run_id"]
                and frame.message()["run"]["state"]["status"] == "completed"
            )
        )

    assert response.status_code == 200, response.text
    validate("MoriTried", tried)
    assert tried["kind"] == "accepted"
    changed = next(frame.message() for frame in frames if frame.event == "cell")
    assert changed["cell"]["etag"] == tried["edit"]["cells"][cell["id"]]["etag"]
    assert changed["request_id"] == key
    again = await attempt(host, scratch, cell, cell["code"] + "\n", key=key)
    assert (again.status_code, again.json()) == (200, tried)


async def test_code_the_cell_has_changes_nothing(host, scratch, program):
    cell = await opened(host, scratch, program)

    tried = (await attempt(host, scratch, cell, cell["code"], base="gone")).json()

    assert (tried["kind"], tried["run_id"]) == ("accepted", None)
    assert tried["edit"]["cells"][cell["id"]]["etag"] == cell["etag"]


async def test_a_try_over_another_revision_is_refused(host, scratch, program):
    cell = await opened(host, scratch, program)

    stale = problem(
        await attempt(host, scratch, cell, cell["code"] + "\n", base="gone"),
        412,
        "precondition-failed",
    )

    assert stale["cell"]["etag"] == cell["etag"]
