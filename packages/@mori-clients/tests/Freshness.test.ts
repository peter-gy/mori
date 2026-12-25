/**
 * marimo's freshness table, from `frontend/src/core/executions/__tests__/freshness.test.ts`
 * at the pinned revision, checked against `Freshness.compute`.
 *
 * The editor answers two questions per cell, whether its source changed and whether a
 * value it read changed, where mori reports the protocol's ranked verdict. Each case
 * states mori's verdict and the editor's answer, and {@link agrees} checks that the two
 * say the same: a changed input is an outdated result replaced or updated, here or
 * upstream, and otherwise a changed source is the cell's own edit. The editor counts an
 * ancestor that was only edited as unchanged input, where the protocol outdates the
 * reader as edited through its binder.
 *
 * The editor also compares a cell's source with its queued or running execution, which
 * mori reports as the cell's state, so those cases have no counterpart here.
 */
import { describe, expect, it } from "vite-plus/test";
import * as Freshness from "../src/Freshness.ts";

const T0 = "2026-10-01T09:20:11Z";
const T1 = "2026-10-01T09:20:12.500Z";
const C3_FINGERPRINT = "0f71456db2ea83f4";
const K7F2_FINGERPRINT = "db2b1c9e4a7f0d36";

type Execution = Freshness.Execution;
type Completed = Extract<Execution["state"], { status: "completed" }>;

const cell = (id: string, code_fingerprint: string): Freshness.Cell => ({
  id,
  name: "_",
  code_fingerprint,
});

const completed = (
  depends_on: Completed["depends_on"] = {},
  outcome: Completed["outcome"] = { kind: "succeeded" },
): Completed => ({
  status: "completed",
  started_at: T0,
  completed_at: T1,
  outcome,
  depends_on,
});

const record = (
  fields: Partial<Execution> & {
    id: string;
    cell_id: string;
    code_fingerprint: string;
  },
): Execution => ({ runtime_id: "r1", state: completed(), ...fields });

const variable = (name: string, execution: string, update = 0): Freshness.Variable => ({
  name,
  execution_id: execution,
  revision: { execution_id: execution, update },
});

/** A stream holding `executions`, whose variables are the ones each binds now. */
const inputs = (
  cells: ReadonlyArray<Freshness.Cell>,
  executions: ReadonlyArray<readonly [Execution, ReadonlyArray<Freshness.Variable>?]>,
): Freshness.Inputs => ({
  cells: new Map(cells.map((c) => [c.id, c])),
  executions: new Map(executions.map(([e]) => [e.id, e])),
  variables: new Map(
    executions.flatMap(([e, bound = []]) => bound.map((v) => [`${e.id}-${v.name}`, v])),
  ),
  runtime: { id: "r2", state: { status: "ready" } },
});

interface Editor {
  readonly sourceChanged: boolean;
  readonly inputsChanged: boolean;
}

/** Whether mori's verdict and the editor's answer describe the same result. */
const agrees = (verdict: Freshness.Freshness | undefined, editor: Editor) => {
  const outdated = verdict?.status === "outdated" ? verdict : undefined;
  const inputsChanged =
    outdated?.reason === "replaced" || outdated?.reason === "updated";
  if (inputsChanged !== editor.inputsChanged) {
    return false;
  }
  return (
    inputsChanged ||
    editor.sourceChanged ===
      (outdated !== undefined && !outdated.detail.includes(" comes from "))
  );
};

/** The fields of mori's verdict a case names. */
interface Verdict {
  readonly status: Freshness.Freshness["status"];
  readonly reason?: Freshness.Reason;
  readonly detail?: string;
  readonly outcome?: Freshness.Outcome;
}

const check = (
  state: Freshness.Inputs,
  cellId: string,
  editor: Editor,
  verdict: Verdict,
) => {
  const freshness = Freshness.compute(state).get(cellId);
  expect(freshness).toMatchObject(verdict);
  expect(agrees(freshness, editor)).toBe(true);
};

const unchanged = { sourceChanged: false, inputsChanged: false };
const inputsChanged = { sourceChanged: false, inputsChanged: true };

const c3 = cell("c3", C3_FINGERPRINT);
const k7f2 = cell("k7f2", K7F2_FINGERPRINT);
const e12 = record({ id: "e12", cell_id: "c3", code_fingerprint: C3_FINGERPRINT });
const e13 = record({
  id: "e13",
  cell_id: "k7f2",
  code_fingerprint: K7F2_FINGERPRINT,
  state: completed({ x: { execution_id: "e12", update: 0 } }),
});
const e14 = record({ id: "e14", cell_id: "c3", code_fingerprint: C3_FINGERPRINT });

describe("marimo's freshness table", () => {
  it("is unexecuted for a cell that never completed", () => {
    expect(Freshness.compute(inputs([c3], [])).get("c3")).toEqual({
      status: "unexecuted",
    });
  });

  it("finds both executions of the worked example current", () => {
    const state = inputs([c3, k7f2], [[e12, [variable("x", "e12")]], [e13]]);
    check(state, "c3", unchanged, { status: "current" });
    check(state, "k7f2", unchanged, { status: "current" });
  });

  it("is outdated as updated once a value it depends on advances", () => {
    const state = inputs([c3, k7f2], [[e12, [variable("x", "e12", 1)]], [e13]]);
    check(state, "c3", unchanged, { status: "current" });
    check(state, "k7f2", inputsChanged, { status: "outdated", reason: "updated" });
  });

  it("is outdated as edited when the cell's code changed, and so are its dependents", () => {
    const state = inputs(
      [cell("c3", "ffff000011112222"), k7f2],
      [[e12, [variable("x", "e12")]], [e13]],
    );
    check(
      state,
      "c3",
      { sourceChanged: true, inputsChanged: false },
      {
        status: "outdated",
        reason: "edited",
      },
    );
    check(state, "k7f2", unchanged, {
      status: "outdated",
      reason: "edited",
      detail: expect.stringContaining("x comes from cell c3"),
    });
  });

  it("marks changed inputs through a binder that did not run again", () => {
    const m = cell("m", "aaaa111122223333");
    const e15 = record({
      id: "e15",
      cell_id: "m",
      code_fingerprint: "aaaa111122223333",
      state: completed({ y: { execution_id: "e13", update: 0 } }),
    });
    const state = inputs(
      [c3, k7f2, m],
      [[e14, [variable("x", "e14")]], [e13, [variable("y", "e13")]], [e15]],
    );
    check(state, "k7f2", inputsChanged, { status: "outdated", reason: "replaced" });
    check(state, "m", inputsChanged, {
      status: "outdated",
      reason: "replaced",
      detail: expect.stringContaining("y comes from cell k7f2"),
    });
  });

  it("is outdated as replaced once the binding execution runs again", () => {
    const state = inputs([c3, k7f2], [[e14, [variable("x", "e14")]], [e13]]);
    check(state, "k7f2", inputsChanged, { status: "outdated", reason: "replaced" });
  });

  it("is outdated as replaced while the binding cell runs again and the name is unbound", () => {
    const queued = record({
      id: "e14",
      cell_id: "c3",
      code_fingerprint: C3_FINGERPRINT,
      state: { status: "queued" },
    });
    const state = inputs([c3, k7f2], [[e12], [queued], [e13]]);
    check(state, "k7f2", inputsChanged, { status: "outdated", reason: "replaced" });
  });

  it("is outdated as replaced once a name it read as unbound is bound", () => {
    const reader = record({
      id: "e20",
      cell_id: "k7f2",
      code_fingerprint: K7F2_FINGERPRINT,
      state: completed({ y: null }),
    });
    check(inputs([c3, k7f2], [[reader]]), "k7f2", unchanged, { status: "current" });
    check(
      inputs([c3, k7f2], [[e12, [variable("y", "e12")]], [reader]]),
      "k7f2",
      inputsChanged,
      {
        status: "outdated",
        reason: "replaced",
        detail: "y is now bound",
      },
    );
  });

  it("reports both facts when the source and a value it read changed", () => {
    const reader = record({
      id: "e21",
      cell_id: "k7f2",
      code_fingerprint: "stale",
      state: completed({
        x: { execution_id: "e12", update: 0 },
        z: { execution_id: "e30", update: 0 },
      }),
    });
    const state = inputs([c3, k7f2], [[e12, [variable("x", "e12", 2)]], [reader]]);
    check(
      state,
      "k7f2",
      { sourceChanged: true, inputsChanged: true },
      {
        status: "outdated",
        reason: "replaced",
      },
    );
  });

  it("compares a skipped execution by the dependencies it would have read", () => {
    const skipped = record({
      id: "e22",
      cell_id: "k7f2",
      code_fingerprint: K7F2_FINGERPRINT,
      state: completed(
        { x: { execution_id: "e12", update: 0 } },
        { kind: "skipped", reason: "upstream-failed" },
      ),
    });
    const state = inputs([c3, k7f2], [[e12, [variable("x", "e12", 1)]], [skipped]]);
    check(state, "k7f2", inputsChanged, {
      status: "outdated",
      reason: "updated",
      outcome: "skipped",
    });
  });

  it("treats a result whose cell left the document as edited, and its readers through it", () => {
    const state = inputs([k7f2], [[e12, [variable("x", "e12")]], [e13]]);
    expect(Freshness.compute(state).has("c3")).toBe(false);
    check(state, "k7f2", unchanged, {
      status: "outdated",
      reason: "edited",
      detail: "x comes from cell c3, which is outdated: Its cell was deleted",
    });
  });

  it.each(["running", "completed"] as const)(
    "detects a binding in a newer runtime while its execution is %s",
    (status) => {
      const reader = record({
        id: "reader-r2",
        cell_id: "k7f2",
        runtime_id: "r2",
        code_fingerprint: K7F2_FINGERPRINT,
        state: {
          ...completed({ x: null }),
          started_at: "2026-10-01T09:21:00Z",
          completed_at: "2026-10-01T09:21:01Z",
        },
      });
      const binder = record({
        id: "binder-r3",
        cell_id: "c3",
        runtime_id: "r3",
        code_fingerprint: C3_FINGERPRINT,
        state:
          status === "completed"
            ? {
                ...completed(),
                started_at: "2026-10-01T09:22:00Z",
                completed_at: "2026-10-01T09:22:01Z",
              }
            : { status, started_at: "2026-10-01T09:22:00Z" },
      });
      const state = inputs(
        [c3, k7f2],
        [[binder, [variable("x", binder.id)]], [reader]],
      );
      check(state, "k7f2", inputsChanged, {
        status: "outdated",
        reason: "replaced",
        detail: "x is now bound",
      });
    },
  );

  it("treats a name bound only by an earlier runtime as unbound until it is bound again", () => {
    const reader = record({
      id: "e20",
      cell_id: "k7f2",
      runtime_id: "r2",
      code_fingerprint: K7F2_FINGERPRINT,
      state: completed({ x: null }),
    });
    const retained = inputs([c3, k7f2], [[e12, [variable("x", "e12")]], [reader]]);
    check(retained, "k7f2", unchanged, { status: "current" });
    expect(Freshness.residency(retained).get("k7f2")).toBe("live");

    const rebound = record({
      id: "e14",
      cell_id: "c3",
      runtime_id: "r2",
      code_fingerprint: C3_FINGERPRINT,
    });
    check(
      inputs([c3, k7f2], [[rebound, [variable("x", "e14")]], [reader]]),
      "k7f2",
      inputsChanged,
      {
        status: "outdated",
        reason: "replaced",
        detail: "x is now bound",
      },
    );
  });
});

const dependent = (
  id: string,
  fields: Partial<Freshness.Dependent> = {},
): Freshness.Dependent => ({
  id,
  parents: [],
  manual: false,
  needsRun: false,
  failed: false,
  ...fields,
});

it("calls a cancelled run cancelled, and has the cell run again", () => {
  const [verdict] = Freshness.compute(
    inputs(
      [{ id: "a", name: "a", code_fingerprint: "f" }],
      [
        [
          record({
            id: "e1",
            cell_id: "a",
            code_fingerprint: "f",
            state: completed({}, { kind: "cancelled" }),
          }),
        ],
      ],
    ),
  ).values();
  // Nothing it read changed, so the protocol has it current.
  expect(verdict?.status).toBe("current");
  if (verdict !== undefined) {
    expect(Freshness.describe(verdict, "live")).toBe("cancelled");
    expect(Freshness.describe(verdict, "ended")).toBe("cancelled, ended");
    expect(Freshness.tone(verdict, "live")).toBe("cancelled");
    expect(Freshness.glyph(verdict, "live")).toBe("■");
    expect(Freshness.needsRun(verdict, "live")).toBe(true);
    expect(Freshness.isFailed(verdict)).toBe(false);
  }
});

describe("stale", () => {
  it("runs the cells that need a run and leaves current failures to be named", () => {
    expect(
      Freshness.stale([
        dependent("outdated", { needsRun: true }),
        dependent("broken", { failed: true }),
        dependent("reader", { parents: ["broken"], needsRun: true }),
        dependent("post", { manual: true, needsRun: true }),
        dependent("after", { parents: ["post"], needsRun: true }),
      ]),
    ).toEqual(["outdated", "reader"]);
  });
});

it("holds every cell of a cycle below a manual cell, in any order", () => {
  const cells = [
    dependent("post", { manual: true, needsRun: true }),
    dependent("a", { parents: ["b"], needsRun: true }),
    dependent("b", { parents: ["a", "post"], needsRun: true }),
    dependent("free", { needsRun: true }),
  ];

  for (const order of [cells, cells.toReversed()]) {
    expect(Object.fromEntries(Freshness.held(order))).toEqual({ a: "post", b: "post" });
    expect(Freshness.stale(order)).toEqual(["free"]);
  }
});
