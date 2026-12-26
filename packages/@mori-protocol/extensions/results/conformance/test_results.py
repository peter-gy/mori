"""Questions for the input that gives a result."""

from __future__ import annotations

from contract import problem
from mori_fixtures import extension_path, metadata, ran, validate
from test_host import notebook_path, require


async def records(host, scratch):
    frames = await host.snapshot(notebook_path(scratch) + "/events")
    return [frame.message() for frame in frames if frame.event not in ("attachment", "ready")]


async def shown(host, scratch, program, name="result"):
    """Runs a program whose cell declares `x` from 0 to 100 and shows `2 * x`."""
    require(scratch, "mori.result.solve")
    produced = await ran(host, scratch, program(name))
    results = metadata(produced["output"]["media"], "mori.results")
    assert results is not None, "the output does not describe what it shows"
    assert set(results) == {"parts", "inputs"}
    cell = next(
        record["cell"]
        for record in await records(host, scratch)
        if record.get("cell", {}).get("id") == produced["execution"]["cell_id"]
    )
    return cell, results


async def solve(host, scratch, cell, target, **question):
    return await host.request(
        "POST",
        extension_path(scratch, "mori.result") + "/solve",
        json={
            "cell_id": cell["id"],
            "etag": cell["etag"],
            "target": target,
            **question,
        },
    )


async def answer(host, scratch, cell, target, **question):
    response = await solve(host, scratch, cell, target, **question)
    assert response.status_code == 200, response.text
    validate("MoriSolved", response.json())
    return response.json()


async def test_an_answer_gives_the_result_and_changes_nothing(host, scratch, program):
    cell, results = await shown(host, scratch, program)
    assert results["parts"][0]["kind"] == "number"
    assert results["inputs"] == ["x"]
    before = await records(host, scratch)

    solved = await answer(host, scratch, cell, 60)

    assert (solved["kind"], solved["input"], solved["value"]) == ("found", "x", 30)
    assert solved["result"] == 60
    assert await answer(host, scratch, cell, 60, place={"part": 0}) == solved
    assert await records(host, scratch) == before


async def test_a_target_out_of_reach_answers_the_farthest_result(host, scratch, program):
    cell, _ = await shown(host, scratch, program)

    most = await answer(host, scratch, cell, 1000)
    least = await answer(host, scratch, cell, -5)

    assert (most["kind"], most["value"], most["result"]) == ("most", 100, 200)
    # The slider has 101 values, so a host can have tried them all, but need not.
    assert {most["shown"], least["shown"]} <= {"proven", "tried"}
    assert (least["kind"], least["value"], least["result"]) == ("least", 0, 0)


async def test_an_input_that_does_not_lead_there_is_refused(host, scratch, program):
    cell, results = await shown(host, scratch, program)

    refused = await answer(host, scratch, cell, 60, input="other")

    assert (refused["kind"], refused["reason"]) == ("refused", "no-input")
    assert refused["inputs"] == results["inputs"]


async def test_a_question_about_another_revision_is_refused(host, scratch, program):
    cell, _ = await shown(host, scratch, program)

    stale = problem(
        await solve(host, scratch, {**cell, "etag": "gone"}, 60), 412, "precondition-failed"
    )

    assert stale["cell"]["etag"] == cell["etag"]
