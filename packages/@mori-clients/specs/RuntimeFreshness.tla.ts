/**
 * Cell freshness and residency across a notebook's runtimes: what `Freshness.compute`
 * and `Freshness.residency` report for each cell while runtimes start, stop, exit,
 * restart, and reset, and cells run and change.
 *
 * The records are the ones a host publishes, as `Notebook.ts` and `executions.ts` in
 * @mori/core keep them. A run plans the cell's execution, which takes its previous
 * execution's variables out of the namespace, and later completes it, binding what it
 * defines and stamping `depends_on` with the revision the namespace holds for each name
 * it reads, or null. A runtime that ends completes its unfinished execution and forgets
 * every binding, while its results and their variables stay published. A restart ends
 * the runtime and publishes its replacement `starting`. So does a reset, which an engine
 * reports when it terminated a worker that ignored an interrupt and so lost every
 * value the runtime held, as `engine.ts` in @mori/js and @mori/lua do.
 *
 * Cell `a` binds `x` and cell `b` reads it. Two sets of rules hold the shipped code.
 * Freshness is the protocol's: a result is current exactly when its fingerprint matches
 * its cell and every revision it read is still bound by a current execution, whatever
 * the runtime does. Residency is the client's: a cell is up to date, current and live, only
 * if the live runtime executed it and holds the values it bound and read.
 *
 * @covers packages/@mori-clients/src/Freshness.ts 119ba6b2b0686ddb
 * @covers packages/@mori-core/src/Notebook.ts a8880e8e0e7cc97c
 * @covers packages/@mori-core/src/internal/executions.ts 133ea05cab3fa4e6
 * @covers packages/@mori-js/src/internal/engine.ts 1152a2e689b7f6a8
 * @covers packages/@mori-lua/src/internal/engine.ts 63bc91b28f470f4a
 * @bounds two cells, two runtimes, three executions, one edit of `a`
 * @module
 */
import * as Freshness from "../src/Freshness.ts";

type CellId = "a" | "b";
type Status = "starting" | "ready" | "ended";

interface Execution {
  readonly id: string;
  readonly runtime: string;
  readonly fingerprint: number;
  readonly status: "running" | "completed";
  readonly dependsOn: Record<string, Freshness.Revision | null>;
  // The ticks of the model's clock at which it started and completed.
  readonly startedAt: number;
  readonly completedAt: number;
}

const cells: ReadonlyArray<CellId> = ["a", "b"];

// The notebook's runtime as `setRuntime` publishes it, with how many have started.
let runtime = "none";
let status: Status = "ended";
let runtimes = 0;
// Each cell's code, as an edit count, and its latest execution.
const fingerprint = new Map<CellId, number>([
  ["a", 0],
  ["b", 0],
]);
const latest = new Map<CellId, Execution | null>([
  ["a", null],
  ["b", null],
]);
let executions = 0;
// A clock that every start and completion of an execution advances.
let clock = 0;
const tick = () => {
  clock += 1;
  return clock;
};
/** The clock's tick as the timestamp a host stamps on an execution. */
const timestamp = (at: number) =>
  "2026-10-01T09:20:" + (at < 10 ? "0" : "") + String(at) + "Z";
// The published variable `x`, retained after its runtime ends, and the execution the
// live namespace binds `x` to, as `Executions` keeps `#names`.
let variable: string | "none" = "none";
let namespace: string | "none" = "none";

const running = () => cells.find((cell) => latest.get(cell)?.status === "running");

/** endRuntime(): completes the unfinished execution and forgets every binding. */
const end = () => {
  const cell = running();
  const execution = cell === undefined ? null : (latest.get(cell) ?? null);
  if (cell !== undefined && execution !== null) {
    latest.set(cell, { ...execution, status: "completed", completedAt: tick() });
  }
  namespace = "none";
  status = "ended";
};

const begin = () => {
  runtimes += 1;
  runtime = "rt" + String(runtimes);
  status = "starting";
};

/** start(): a notebook without a live runtime starts one. */
export const start = () => {
  if (status !== "ended" || runtimes === 2) {
    return;
  }
  begin();
};

/** The backend's Running report. */
export const ready = () => {
  if (status !== "starting") {
    return;
  }
  status = "ready";
};

/** stop(): only a ready runtime stops. */
export const stop = () => {
  if (status !== "ready") {
    return;
  }
  end();
};

/** The backend's Exited report, from a runtime that is starting or ready. */
export const exit = () => {
  if (status === "ended") {
    return;
  }
  end();
};

/** restart(): a ready runtime ends, and its replacement is published starting. */
export const restart = () => {
  if (status !== "ready" || runtimes === 2) {
    return;
  }
  end();
  begin();
};

/**
 * The backend's Reset report, as an engine sends it once it terminated a worker that
 * ignored an interrupt and lost the namespace: a ready runtime ends, and its
 * replacement is published starting, as a restart's is.
 */
export const reset = () => {
  if (status !== "ready" || runtimes === 2) {
    return;
  }
  end();
  begin();
};

/**
 * plan(): a ready runtime runs one cell at a time. The cell's previous execution gives
 * up its variables, in the namespace and in the published records.
 */
export const run = (cell: CellId) => {
  if (status !== "ready" || running() !== undefined || executions === 3) {
    return;
  }
  executions += 1;
  const id = "e" + String(executions);
  const previous = latest.get(cell);
  if (cell === "a" && previous !== null && previous !== undefined) {
    if (variable === previous.id) {
      variable = "none";
    }
    if (namespace === previous.id) {
      namespace = "none";
    }
  }
  latest.set(cell, {
    id,
    runtime,
    fingerprint: fingerprint.get(cell) ?? 0,
    status: "running",
    dependsOn: {},
    startedAt: tick(),
    completedAt: 0,
  });
};

/** complete(): `a` binds `x`, and `b` records the revision of `x` the namespace holds. */
export const finish = () => {
  const cell = running();
  const execution = cell === undefined ? null : (latest.get(cell) ?? null);
  if (cell === undefined || execution === null) {
    return;
  }
  if (cell === "a") {
    variable = execution.id;
    namespace = execution.id;
    latest.set(cell, { ...execution, status: "completed", completedAt: tick() });
    return;
  }
  latest.set(cell, {
    ...execution,
    status: "completed",
    completedAt: tick(),
    dependsOn: {
      x: namespace === "none" ? null : { execution_id: namespace, update: 0 },
    },
  });
};

/** An edit changes the code of `a` once, which outdates `b` through `x`. */
export const edit = () => {
  if ((fingerprint.get("a") ?? 0) === 1) {
    return;
  }
  fingerprint.set("a", 1);
};

/** What a client's stream holds, as `Freshness.compute` reads it. */
const inputs = (): Freshness.Inputs => {
  const records = new Map<string, Freshness.Execution>();
  for (const cell of cells) {
    const execution = latest.get(cell);
    if (execution !== null && execution !== undefined) {
      records.set(execution.id, {
        id: execution.id,
        cell_id: cell,
        runtime_id: execution.runtime,
        code_fingerprint: "f" + String(execution.fingerprint),
        state:
          execution.status === "running"
            ? { status: "running", started_at: timestamp(execution.startedAt) }
            : {
                status: "completed",
                started_at: timestamp(execution.startedAt),
                completed_at: timestamp(execution.completedAt),
                outcome: { kind: "succeeded" },
                depends_on: execution.dependsOn,
              },
      });
    }
  }
  return {
    runtime: runtime === "none" ? null : { id: runtime, state: { status } },
    cells: new Map(
      cells.map((cell) => [
        cell,
        { id: cell, name: cell, code_fingerprint: "f" + String(fingerprint.get(cell)) },
      ]),
    ),
    executions: records,
    variables:
      variable === "none"
        ? new Map()
        : new Map([
            [
              "x",
              {
                name: "x",
                execution_id: variable,
                revision: { execution_id: variable, update: 0 },
              },
            ],
          ]),
  };
};

const current = (cell: CellId) =>
  Freshness.compute(inputs()).get(cell)?.status === "current";

/** Current, and held by the live runtime: what a run of the stale cells leaves alone. */
const upToDate = (cell: CellId) => {
  const state = inputs();
  const freshness = Freshness.compute(state).get(cell);
  return (
    freshness !== undefined &&
    freshness.status === "current" &&
    !Freshness.needsRun(freshness, Freshness.residency(state).get(cell))
  );
};

/**
 * The protocol's definition of a current result, written out for the two cells: its
 * fingerprint matches, and a read of `x` that `b` recorded names the revision the
 * published variable holds, bound by a current `a`, or names none while `x` is unbound
 * for `b`. A variable published by an earlier runtime's `a` that completed before `b`
 * leaves `x` unbound, as the runtime recorded it. An execution a stop cancelled before it
 * read `x` recorded no read.
 */
const protocolCurrent = (cell: CellId): boolean => {
  const execution = latest.get(cell);
  if (
    execution === null ||
    execution === undefined ||
    execution.status !== "completed" ||
    execution.fingerprint !== fingerprint.get(cell)
  ) {
    return false;
  }
  if (cell === "a") {
    return true;
  }
  if (!("x" in execution.dependsOn)) {
    return true;
  }
  const read = execution.dependsOn.x;
  if (read === null || read === undefined) {
    const binder = latest.get("a");
    return (
      variable === "none" ||
      (binder !== null &&
        binder !== undefined &&
        binder.id === variable &&
        binder.runtime !== execution.runtime &&
        binder.completedAt < execution.completedAt)
    );
  }
  return variable === read.execution_id && protocolCurrent("a");
};

/** @terminating */
export const exhausted = () => executions === 3 || runtimes === 2;

// Rules

/** Freshness is the protocol's verdict, which no runtime event changes. */
export const currentIsTheProtocolsVerdict = () =>
  cells.every((cell) => current(cell) === protocolCurrent(cell));

/** A cell reads up to date only while the runtime that executed it is live. */
export const upToDateOnlyFromTheLiveRuntime = () =>
  cells.every(
    (cell) =>
      !upToDate(cell) || (latest.get(cell)?.runtime === runtime && status !== "ended"),
  );

/** An up-to-date `a` is the execution the live namespace binds `x` to. */
export const upToDateHoldsItsBindings = () =>
  !upToDate("a") || namespace === latest.get("a")?.id;

/**
 * An up-to-date `b` read what the live namespace holds now: the revision of `x` it recorded,
 * or nothing when it recorded `x` as unbound.
 */
export const upToDateReadsWhatTheRuntimeHolds = () => {
  const read = latest.get("b")?.dependsOn.x;
  return (
    !upToDate("b") ||
    (read === null || read === undefined
      ? namespace === "none"
      : namespace === read.execution_id)
  );
};

/** After a restart or a reset, nothing reads up to date until it runs in the new runtime. */
export const replacementLeavesNothingUpToDate = () =>
  status !== "starting" || cells.every((cell) => !upToDate(cell));

/**
 * The model's observable state, which property tests compare with a real notebook: each
 * cell as `Freshness.describe` words its freshness and residency, and the runtime's
 * status with the runtimes and executions the bounds count. It returns a record, not a
 * boolean, so tla-ts evaluates it without treating it as a rule.
 */
export const observe = () => {
  const state = inputs();
  const freshness = Freshness.compute(state);
  const residency = Freshness.residency(state);
  const of = (cell: CellId) =>
    Freshness.describe(
      freshness.get(cell) ?? { status: "unexecuted" },
      residency.get(cell),
    );
  return {
    cells: { a: of("a"), b: of("b") },
    runtime: runtime === "none" ? "none" : status,
    runtimes,
    executions,
  };
};
