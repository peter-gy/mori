"""Runtime bindings on the notebook stream and their commits."""

from __future__ import annotations

from uuid import uuid4

from contract import ended, problem
from mori_fixtures import extension_path, mori_problem, ran, validate
from test_host import edit, notebook_path, require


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
        if record["control"]["kind"] == "number":
            assert record["control"]["min"] <= record["value"] <= record["control"]["max"]
    return next(record for record in bindings if record["id"] == "rate")


def commit(host, scratch, record, value, key=None):
    body = {"runtime_id": record["runtime_id"], "revision": record["revision"], "value": value}
    return host.request(
        "POST",
        extension_path(scratch, "mori.binding") + f"/bindings/{record['id']}/commit",
        key=key,
        json=body,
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


async def test_commit_publishes_the_binding_with_the_request_key(host, scratch, program):
    require(scratch, "mori.binding.commit")
    record = await binding(host, scratch, program)
    key = uuid4().hex

    async with host.watch(
        notebook_path(scratch) + "/events", params={"kinds": "mori.binding"}
    ) as watch:
        await watch.ready()
        committed = await commit(host, scratch, record, 0.7, key=key)
        frames = await watch.until(lambda frame: frame.event == "mori.binding")

    assert committed.status_code == 200, committed.text
    assert frames[-1].message()["mori.binding"] == committed.json()
    assert frames[-1].message()["request_id"] == key


async def test_each_commit_finds_its_value_and_its_run(host, scratch, program):
    require(scratch, "mori.binding.commit")
    record = await binding(host, scratch, program)
    await ran(host, scratch, program("reader"))
    keys = [uuid4().hex for _ in range(3)]

    async with host.watch(notebook_path(scratch) + "/events") as watch:
        await watch.ready()
        for key, value in zip(keys, (0.6, 0.7, 0.8), strict=True):
            committed = await commit(host, scratch, record, value, key=key)
            assert committed.status_code == 200, committed.text
            record = committed.json()
        runs = {}
        waiting = set(keys)

        def followed(frame):
            message = frame.message()
            if frame.event == "run":
                run = message["run"]
                if message.get("request_id") in keys:
                    runs.setdefault(message["request_id"], run["id"])
                if run["state"]["status"] == "completed":
                    waiting.difference_update(key for key in keys if runs.get(key) == run["id"])
            return not waiting

        frames = await watch.until(followed)

    messages = [(frame.event, frame.message()) for frame in frames]
    changes = [
        message
        for event, message in messages
        if event == "variable" and message["variable"]["name"] == record["id"]
    ]
    assert [change["request_id"] for change in changes] == keys
    revisions = [change["variable"]["revision"] for change in changes]
    executions = [message for event, message in messages if event == "execution"]
    for key, revision in zip(keys, revisions, strict=True):
        own = [each for each in executions if each["execution"]["run_id"] == runs[key]]
        assert own, "the run of a commit evaluates no cell"
        # The run keeps the key of the commit that queued it, and no older one.
        assert {each["request_id"] for each in own} <= set(keys)
        read = own[-1]["execution"]["state"]["depends_on"][record["id"]]
        assert read["execution_id"] == revision["execution_id"]
        assert read["update"] >= revision["update"], "the run read an earlier value"


async def test_commit_of_the_current_value_keeps_the_revision(host, scratch, program):
    require(scratch, "mori.binding.commit")
    record = await binding(host, scratch, program)

    response = await commit(host, scratch, record, record["value"])

    assert response.status_code == 200, response.text
    assert response.json() == record


async def test_commit_retry_returns_the_first_answer(host, scratch, program):
    require(scratch, "mori.binding.commit")
    record = await binding(host, scratch, program)
    key = uuid4().hex
    first = await commit(host, scratch, record, 0.6, key=key)
    assert first.status_code == 200, first.text
    newer = await commit(host, scratch, first.json(), 0.8)
    assert newer.status_code == 200, newer.text

    again = await commit(host, scratch, record, 0.6, key=key)

    assert (again.status_code, again.json()) == (200, first.json())
    problem(await commit(host, scratch, record, 0.7, key=key), 409, "conflict")


async def test_commit_names_an_unknown_binding(host, scratch, program):
    require(scratch, "mori.binding.commit")
    record = await binding(host, scratch, program)

    problem(await commit(host, scratch, {**record, "id": "missing"}, 0.6), 404, "not-found")


async def test_stop_removes_the_bindings_before_the_runtime_stops(host, scratch, program):
    require(scratch, "mori.binding.commit", "runtime.stop")
    record = await binding(host, scratch, program)
    path = notebook_path(scratch)

    async with host.watch(path + "/events") as watch:
        await watch.ready()
        response = await host.request("DELETE", path + "/runtime")
        assert response.status_code == 202, response.text
        frames = await watch.until(ended)

    names = [frame.event for frame in frames if frame.event in ("runtime", "mori.binding.removed")]
    assert names[0] == "mori.binding.removed", "the runtime changed before its bindings left"
    removed = [f.message()["id"] for f in frames if f.event == "mori.binding.removed"]
    assert record["id"] in removed
    problem(await commit(host, scratch, record, 0.6), 409, "no-runtime")


async def test_deleting_its_cell_removes_the_binding(host, scratch, program):
    require(scratch, "mori.binding.commit", "notebook.edit")
    record = await binding(host, scratch, program)
    path = notebook_path(scratch)

    async with host.watch(path + "/events") as watch:
        opened = await watch.ready()
        cells = [frame.message()["cell"] for frame in opened if frame.event == "cell"]
        cell = next(cell for cell in cells if cell["code"] == program("binding"))
        deleted = {"kind": "delete_cell", "id": cell["id"], "base_etag": cell["etag"]}
        response = await edit(host, path, [deleted], key=uuid4().hex)
        assert response.status_code == 200, response.text
        frames = await watch.until(lambda frame: frame.event == "mori.binding.removed")

    assert frames[-1].message()["id"] == record["id"]
    assert not any(frame.event == "runtime" for frame in frames), "the runtime changed"
    problem(await commit(host, scratch, record, 0.6), 404, "not-found")
