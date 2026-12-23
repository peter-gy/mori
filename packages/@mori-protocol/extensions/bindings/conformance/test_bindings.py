"""Runtime bindings on the notebook stream and their commits."""

from __future__ import annotations

from mori_fixtures import extension_path, mori_problem, ran, validate
from test_host import require


async def binding(host, scratch, program):
    produced = await ran(host, scratch, program("binding"))
    bindings = [
        frame.message()["mori.binding"]
        for frame in produced["snapshot"]
        if frame.event == "mori.binding"
    ]
    assert bindings, "the ready runtime declared no binding"
    for record in bindings:
        validate("MoriBinding", record)
    return next(record for record in bindings if record["id"] == "rate")


def commit(host, scratch, record, value, **changes):
    body = {"runtime_id": record["runtime_id"], "revision": record["revision"], "value": value}
    return host.request(
        "POST",
        extension_path(scratch, "mori.binding") + f"/bindings/{record['id']}/commit",
        json={**body, **changes},
    )


async def test_commit_advances_the_binding(host, scratch, program):
    require(scratch, "mori.binding.commit")
    record = await binding(host, scratch, program)

    response = await commit(host, scratch, record, 0.7)

    assert response.status_code == 200, response.text
    committed = response.json()
    validate("MoriBinding", committed)
    assert committed["value"] == 0.7
    assert committed["revision"] == record["revision"] + 1


async def test_commit_refuses_a_superseded_gesture(host, scratch, program):
    require(scratch, "mori.binding.commit")
    record = await binding(host, scratch, program)
    assert (await commit(host, scratch, record, 0.6)).status_code == 200

    stale = mori_problem(await commit(host, scratch, record, 0.8), 412, "stale-binding")

    assert stale["binding"]["revision"] == record["revision"] + 1


async def test_commit_refuses_a_value_outside_the_control(host, scratch, program):
    require(scratch, "mori.binding.commit")
    record = await binding(host, scratch, program)

    response = await commit(host, scratch, record, 2)

    assert response.status_code == 400, response.text
