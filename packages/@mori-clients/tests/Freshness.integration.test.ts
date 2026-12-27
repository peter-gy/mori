import { Schema } from "effect";
import { Schemas } from "@mori/protocol/Schemas";
import * as Backend from "@mori/core/Backend";
import { afterEach, describe, expect, it } from "vite-plus/test";
import * as Freshness from "../src/Freshness.ts";
import * as Words from "../src/Words.ts";
import * as Session from "../src/Session.ts";
import { notebookId, serve, token } from "./fixtures.ts";
import type { Served } from "./fixtures.ts";

let served: Served | undefined;
let session: Session.NotebookSession | undefined;

afterEach(async () => {
  session?.close();
  await served?.close();
  served = session = undefined;
});

async function open(cells: ReadonlyArray<readonly [string, string]>) {
  served = await serve(cells);
  session = new Session.NotebookSession(
    Session.connect({ url: served.url, token }).notebook(notebookId),
  );
  await session.ready;

  return { served, session, notebook: session.client };
}

async function started(cells: ReadonlyArray<readonly [string, string]>) {
  const opened = await open(cells);
  expect((await opened.notebook.start()).ok).toBe(true);
  await opened.session.waitFor((state) => state.runtime?.state.status === "ready");

  return opened;
}

async function run(ids: ReadonlyArray<string>) {
  const result = await session!.client.run({ cells: ids.map((id) => ({ id })) });

  if (!result.ok) {
    throw new Error(`The run was refused: ${result.problem.title}`);
  }
  await session!.settled(result.data.id);
}

const freshness = () => Freshness.compute(session!.state);
const residency = () => Freshness.residency(session!.state);

describe("freshness over a live host", () => {
  it("reports cells without an execution as unexecuted", async () => {
    await open([
      ["a", "let x = 1"],
      ["b", "use x"],
    ]);
    expect([...freshness()]).toEqual([
      ["a", { status: "unexecuted" }],
      ["b", { status: "unexecuted" }],
    ]);
  });

  it("keeps results current after their runtime stops and reads them as ended", async () => {
    await started([
      ["a", "let x = 1"],
      ["b", "use x\nshow done"],
    ]);
    await run(["a", "b"]);
    expect(freshness().get("a")).toMatchObject({ status: "current" });
    expect(residency().get("a")).toBe("live");
    expect(freshness().get("b")).toMatchObject({
      status: "current",
      outcome: "succeeded",
    });

    expect((await session!.client.stop()).ok).toBe(true);
    await session!.waitFor((state) => state.runtime?.state.status === "ended");
    expect(freshness().get("a")).toMatchObject({ status: "current" });
    expect(freshness().get("b")).toMatchObject({ status: "current" });
    expect(residency().get("a")).toBe("ended");
    expect(residency().get("b")).toBe("ended");
    expect(Freshness.needsRun(freshness().get("b")!, residency().get("b"))).toBe(true);
    expect(Words.describe(freshness().get("b")!, residency().get("b"))).toBe(
      "current, ended",
    );
  });

  it("reads results from before a restart as ended until they run again", async () => {
    await started([
      ["a", "let x = 1"],
      ["b", "use x\nshow done"],
    ]);
    await run(["a", "b"]);
    const before = session!.state.runtime?.id;
    expect((await session!.client.restart()).ok).toBe(true);
    await session!.waitFor(
      (state) =>
        state.runtime !== null &&
        state.runtime.id !== before &&
        state.runtime.state.status === "ready",
    );
    expect(freshness().get("a")).toMatchObject({ status: "current" });
    expect(residency().get("a")).toBe("ended");
    expect(residency().get("b")).toBe("ended");

    await run(["a", "b"]);
    expect(freshness().get("a")).toMatchObject({ status: "current" });
    expect(freshness().get("b")).toMatchObject({ status: "current" });
    expect(residency().get("a")).toBe("live");
    expect(residency().get("b")).toBe("live");
  });

  it("keeps a reader of a name bound only by an earlier runtime current until it is bound again", async () => {
    await started([
      ["a", "let x = 1"],
      ["b", "use x\nshow done"],
    ]);
    await run(["a"]);
    const before = session!.state.runtime?.id;
    expect((await session!.client.restart()).ok).toBe(true);
    await session!.waitFor(
      (state) =>
        state.runtime !== null &&
        state.runtime.id !== before &&
        state.runtime.state.status === "ready",
    );

    // The new runtime holds no x, so b records it as unbound while a's binding stays
    // published from the earlier runtime.
    await run(["b"]);
    const { current } = Freshness.cellExecutions(session!.state.executions);
    const read = current.get("b")?.state;
    expect(read?.status === "completed" ? read.depends_on : undefined).toEqual({
      x: null,
    });
    expect(freshness().get("b")).toMatchObject({ status: "current" });
    expect(residency().get("b")).toBe("live");
    expect(Freshness.needsRun(freshness().get("b")!, residency().get("b"))).toBe(false);

    await run(["a"]);
    expect(freshness().get("b")).toMatchObject({
      status: "outdated",
      reason: "replaced",
      detail: "x is now bound",
    });
  });

  it("marks an edited cell and everything that read from it as edited", async () => {
    await started([
      ["a", "let x = 1"],
      ["b", "use x\nlet y = 2"],
      ["c", "use y"],
    ]);
    await run(["a", "b", "c"]);

    const edited = await session!.client.edit([
      { kind: "replace_cell", base_etag: "*", cell: { id: "a", code: "let x = 10" } },
    ]);

    expect(edited.ok).toBe(true);
    await session!.waitFor((state) => state.cells.get("a")?.code === "let x = 10");

    const after = freshness();
    expect(after.get("a")).toMatchObject({ status: "outdated", reason: "edited" });
    expect(after.get("b")).toMatchObject({
      status: "outdated",
      reason: "edited",
      detail: expect.stringContaining("x comes from cell a"),
    });
    // c reads y from b, which is outdated only because a was edited.
    expect(after.get("c")).toMatchObject({
      status: "outdated",
      reason: "edited",
      detail: expect.stringContaining("y comes from cell b"),
    });
  });

  it("marks a reader as updated when a value advances without rebinding", async () => {
    await started([
      ["a", "let x = 1"],
      ["b", "use x"],
    ]);
    await run(["a", "b"]);
    await served!.report(
      Backend.Event.VariableUpdated({
        runtimeId: served!.runtimeId(),
        name: "x",
        preview: "2",
      }),
    );
    await session!.waitFor((state) =>
      [...state.variables.values()].some((v) => v.revision.update === 1),
    );
    expect(freshness().get("a")).toMatchObject({ status: "current" });
    expect(freshness().get("b")).toMatchObject({
      status: "outdated",
      reason: "updated",
      detail: "x was updated (revision 0 → 1)",
    });
  });

  it("marks a reader as replaced when the binding cell runs again", async () => {
    await started([
      ["a", "let x = 1"],
      ["b", "use x"],
    ]);
    await run(["a", "b"]);
    const first = freshness().get("a");
    await run(["a"]);
    expect(freshness().get("a")).toMatchObject({ status: "current" });
    expect(freshness().get("a")).not.toEqual(first);
    expect(freshness().get("b")).toMatchObject({
      status: "outdated",
      reason: "replaced",
      detail: "x was bound again by another execution",
    });
  });

  it("follows an execution through queued and running", async () => {
    await started([["slow", "sleep 300\nlet z = 1"]]);
    const result = await session!.client.run({ cells: [{ id: "slow" }] });
    expect(result.ok).toBe(true);
    await session!.waitFor((state) => {
      const status = Freshness.compute(state).get("slow")?.status;

      return status === "queued" || status === "running";
    });
    await session!.waitFor(
      (state) => Freshness.compute(state).get("slow")?.status === "running",
    );
    await session!.waitFor(
      (state) => Freshness.compute(state).get("slow")?.status === "current",
    );
  });

  it("reads a current failure as failed", async () => {
    await started([["boom", "fail boom"]]);
    await run(["boom"]);
    const cell = freshness().get("boom")!;
    expect(cell).toMatchObject({ status: "current", outcome: "failed" });
    expect(Freshness.isFailed(cell)).toBe(true);
    expect(Words.glyph(cell)).toBe("✕");
  });
});

// ---- the rules on hand-built state -------------------------------------
// The records go through the protocol's schemas, which brand their ids.

const cell = (id: string, fingerprint: string) =>
  Schema.decodeUnknownSync(Schemas.Cell)({
    id,
    notebook_id: "n1",
    code: "",
    name: id,
    config: { column: null, disabled: false, hide_code: false, expand_output: false },
    etag: `e-${fingerprint}`,
    code_fingerprint: fingerprint,
    version: 1,
  });

const execution = (
  id: string,
  cellId: string,
  fingerprint: string,
  dependsOn: Record<string, { execution_id: string; update: number } | null>,
) =>
  Schema.decodeUnknownSync(Schemas.Execution)({
    id,
    run_id: "r1",
    runtime_id: "rt1",
    caused_by_id: null,
    cell_id: cellId,
    code_fingerprint: fingerprint,
    created_at: null,
    state: {
      status: "completed",
      started_at: null,
      completed_at: null,
      outcome: { kind: "succeeded" },
      depends_on: dependsOn,
    },
  });

const variable = (
  name: string,
  executionId: string,
  revision: { execution_id: string; update: number },
) =>
  Schema.decodeUnknownSync(Schemas.Variable)({
    id: `v-${name}`,
    execution_id: executionId,
    name,
    revision,
    type: null,
    preview: null,
  });

const live = Schema.decodeUnknownSync(Schemas.Runtime)({
  id: "rt1",
  notebook_id: "n1",
  marimo_version: null,
  created_at: "2026-11-27T12:00:01.000Z",
  state: { status: "ready" },
});

const byId = <T extends { readonly id: string }>(...records: ReadonlyArray<T>) =>
  new Map(records.map((record) => [record.id, record]));

describe("freshness rules", () => {
  it("keeps dependency-free results current and reads them as restored without a runtime", () => {
    const inputs = {
      runtime: null,
      cells: byId(cell("a", "fa"), cell("b", "fb")),
      executions: byId(
        execution("ea", "a", "fa", {}),
        execution("eb", "b", "fb", { x: { execution_id: "ea", update: 0 } }),
      ),
      variables: byId(variable("x", "ea", { execution_id: "ea", update: 0 })),
    };
    const result = Freshness.compute(inputs);
    const held = Freshness.residency(inputs);

    expect(result.get("a")).toEqual({
      status: "current",
      executionId: "ea",
      outcome: "succeeded",
    });
    expect(result.get("b")).toMatchObject({ status: "current" });
    expect(held.get("a")).toBe("restored");
    expect(Freshness.needsRun(result.get("a")!, held.get("a"))).toBe(true);
    expect(Words.describe(result.get("a")!, held.get("a"))).toBe("current, restored");
    expect(Words.glyph(result.get("a")!, held.get("a"))).toBe("○");
  });

  it("reads a result from another runtime as ended beside the live one", () => {
    const inputs = {
      runtime: live,
      cells: byId(cell("a", "fa"), cell("b", "fb")),
      executions: byId(
        {
          ...execution("ea", "a", "fa", {}),
          runtime_id: Schemas.RuntimeId.make("rt0"),
        },
        execution("eb", "b", "fb", {}),
      ),
      variables: new Map(),
    };

    expect(Freshness.residency(inputs)).toEqual(
      new Map([
        ["a", "ended"],
        ["b", "live"],
      ]),
    );
  });

  it("prefers replaced over updated over edited when several apply", () => {
    const result = Freshness.compute({
      runtime: live,
      cells: byId(cell("a", "fa"), cell("b", "fb2")),
      executions: byId(
        execution("ea", "a", "fa", {}),
        execution("eb", "b", "fb1", {
          x: { execution_id: "ea", update: 0 },
          gone: null,
        }),
      ),
      variables: byId(
        variable("x", "ea", { execution_id: "ea", update: 3 }),
        variable("gone", "ea", { execution_id: "ea", update: 0 }),
      ),
    });

    expect(result.get("b")).toMatchObject({
      status: "outdated",
      reason: "replaced",
      detail: "gone is now bound",
    });
  });

  it("matches a revision carried forward from an earlier execution", () => {
    const result = Freshness.compute({
      runtime: live,
      cells: byId(cell("a", "fa"), cell("b", "fb")),
      executions: byId(
        execution("ea2", "a", "fa", {}),
        execution("eb", "b", "fb", { np: { execution_id: "ea1", update: 0 } }),
      ),
      variables: byId(variable("np", "ea2", { execution_id: "ea1", update: 0 })),
    });

    expect(result.get("b")).toMatchObject({ status: "current" });
  });

  it("judges executions in a dependency cycle by their other dependencies", () => {
    const result = Freshness.compute({
      runtime: live,
      cells: byId(cell("a", "fa"), cell("b", "fb")),
      executions: byId(
        execution("ea", "a", "fa", { q: { execution_id: "eb", update: 0 } }),
        execution("eb", "b", "fb", { p: { execution_id: "ea", update: 0 } }),
      ),
      variables: byId(
        variable("p", "ea", { execution_id: "ea", update: 0 }),
        variable("q", "eb", { execution_id: "eb", update: 0 }),
      ),
    });

    expect(result.get("a")).toMatchObject({ status: "current" });
    expect(result.get("b")).toMatchObject({ status: "current" });
  });

  it("gives each execution in a cycle its own reason before a binder's, in either order", () => {
    // a was edited and reads q from b, while b's x was updated and b reads p from a.
    // Each has a reason of its own, which comes before the one its binder carries.
    const records = {
      cells: [cell("a", "fa2"), cell("b", "fb")],
      executions: [
        execution("ea", "a", "fa1", { q: { execution_id: "eb", update: 0 } }),
        execution("eb", "b", "fb", {
          p: { execution_id: "ea", update: 0 },
          x: { execution_id: "ex", update: 0 },
        }),
      ],
      variables: [
        variable("p", "ea", { execution_id: "ea", update: 0 }),
        variable("q", "eb", { execution_id: "eb", update: 0 }),
        variable("x", "ex", { execution_id: "ex", update: 1 }),
      ],
    };

    const verdicts = [false, true].map((reversed) => {
      const order = <T>(list: ReadonlyArray<T>) =>
        reversed ? [...list].reverse() : list;

      const result = Freshness.compute({
        runtime: live,
        cells: byId(...order(records.cells)),
        executions: byId(...order(records.executions)),
        variables: byId(...order(records.variables)),
      });

      return [result.get("a"), result.get("b")];
    });

    expect(verdicts[0]).toEqual(verdicts[1]);
    expect(verdicts[0]).toMatchObject([
      { status: "outdated", reason: "edited", detail: "Cell a changed since it ran" },
      {
        status: "outdated",
        reason: "updated",
        detail: "x was updated (revision 0 → 1)",
      },
    ]);
  });

  it("marks a reader in a cycle with an edited cell as edited in either order", () => {
    const records = {
      cells: [cell("a", "fa2"), cell("b", "fb")],
      executions: [
        execution("ea", "a", "fa1", { q: { execution_id: "eb", update: 0 } }),
        execution("eb", "b", "fb", { p: { execution_id: "ea", update: 0 } }),
      ],
      variables: [
        variable("p", "ea", { execution_id: "ea", update: 0 }),
        variable("q", "eb", { execution_id: "eb", update: 0 }),
      ],
    };

    for (const reversed of [false, true]) {
      const order = <T>(list: ReadonlyArray<T>) =>
        reversed ? [...list].reverse() : list;

      const result = Freshness.compute({
        runtime: live,
        cells: byId(...order(records.cells)),
        executions: byId(...order(records.executions)),
        variables: byId(...order(records.variables)),
      });

      expect(result.get("a")).toMatchObject({ status: "outdated", reason: "edited" });
      expect(result.get("b")).toMatchObject({
        status: "outdated",
        reason: "edited",
        detail: "p comes from cell a, which is outdated: Cell a changed since it ran",
      });
    }
  });
});
