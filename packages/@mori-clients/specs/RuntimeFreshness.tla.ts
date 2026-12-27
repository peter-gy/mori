/**
 * Cell freshness and residency across a notebook's runtimes: what `Freshness.compute`
 * and `Freshness.residency` report for each cell while runtimes start, stop, exit,
 * restart, and reset, and cells run and change.
 *
 * The records are the ones a host publishes, as `executions.ts` in @mori/core keeps
 * them. A run plans the cell's execution, which takes its previous execution's
 * variables out of the namespace, and later completes it, binding what it defines and
 * stamping `depends_on` with the revision the namespace holds for each name it reads,
 * or null. A runtime that ends completes its unfinished execution and forgets every
 * binding, while its results and their variables stay published. A restart ends the
 * runtime and publishes its replacement `starting`. So does a reset, which an engine
 * reports when it terminated a worker that ignored an interrupt and so lost every
 * value the runtime held, as `Worker.ts` does. An interrupt that the worker heeds ends the
 * execution and leaves the runtime as it is. An execution that ends unfinished, by either,
 * is cancelled: it bound nothing, though nothing it recorded changed.
 *
 * A cell's previous result stays published while its next execution runs and until the
 * host drops it, one event after the next one completed. The protocol lets the host
 * publish that result again meanwhile, when the cell's code updates a value it read. No
 * known host does, but a client that resumes then holds the new execution before it.
 *
 * Cell `a` binds `x` and cell `b` reads it. Two sets of rules hold the shipped code.
 * Freshness is the protocol's: a result is current exactly when its fingerprint matches
 * its cell and every revision it read is still bound by a current execution, whatever
 * the runtime does. Residency is the client's: a cell is up to date, current and live, only
 * if the live runtime executed it to its end and holds the values it bound and read. After a
 * restart nothing is therefore up to date until it runs again.
 *
 * @covers packages/@mori-clients/src/Freshness.ts#cellExecutions baeaa9528277e04f
 * @covers packages/@mori-clients/src/Freshness.ts#compute 48946b09e17c0f03
 * @covers packages/@mori-clients/src/Freshness.ts#boundSince d8655b309989dee2
 * @covers packages/@mori-clients/src/Freshness.ts#residency c972689d3ecbf1c1
 * @covers packages/@mori-clients/src/Freshness.ts#isCancelled b950d8b2b49c1a9a
 * @covers packages/@mori-clients/src/Freshness.ts#needsRun d607c0b5d0f20c9e
 * @covers packages/@mori-clients/src/internal/executions.ts 3c992a5583844009
 * @covers packages/@mori-clients/src/Session.ts#reduceNotebook a014f2a408442e21
 * @covers packages/@mori-core/src/internal/executions.ts#Executions.plan a5b123f4e55b845f
 * @covers packages/@mori-core/src/internal/executions.ts#Executions.complete dd6fb17fa951ccab
 * @covers packages/@mori-core/src/internal/executions.ts#Executions.bind cfc7f1e0c38493eb
 * @covers packages/@mori-core/src/internal/executions.ts#Executions.interrupt dcd3f7799f77cf65
 * @covers packages/@mori-core/src/internal/executions.ts#Executions.forgetBindings f9edafdbbcbc6195
 * @covers packages/@mori-core/src/internal/executions.ts#Executions.#clearVariables 083639f2446abd75
 * @covers packages/@mori-core/src/internal/executions.ts#Executions.#retirePrevious 217335ea8a0cb059
 * @covers packages/@mori-core/src/internal/lifecycle.ts#restart 26cc0ab0bea696b3
 * @covers packages/@mori-core/src/internal/lifecycle.ts#reset a5fa0a325bfa4d59
 * @covers packages/@mori-core/src/internal/lifecycle.ts#end 413128b6add80b21
 * @bounds two cells, two runtimes, three executions, one edit of `a`
 * @omits Updates of a value without a new execution, skipped and failed executions, and cycles, which Freshness.test.ts takes from marimo's own table.
 * @mutation ignoresEdits currentIsTheProtocolsVerdict A result would stay current after an edit of its cell.
 * @mutation keepsItsPlace currentIsTheProtocolsVerdict A new result that arrived before the one it replaces would keep its place before it.
 * @mutation missesTheEnd upToDateOnlyFromTheLiveRuntime Results of a runtime that stopped would need no run.
 * @mutation missesTheCancel upToDateRanToItsEnd A cell whose run was cancelled would need no run.
 * @mutation keepsTheRuntime upToDateHoldsItsBindings A runtime that lost its values would keep its id instead of being replaced.
 * @mutation keepsTheRevision upToDateReadsWhatTheRuntimeHolds A cell's new value would be published under the revision of its old one.
 * @module
 */
import * as Freshness from "../src/Freshness.ts";
import * as Words from "../src/Words.ts";
import * as Executions from "../src/internal/executions.ts";

const variant = "none" as
  | "none"
  | "ignoresEdits"
  | "keepsItsPlace"
  | "missesTheEnd"
  | "missesTheCancel"
  | "keepsTheRuntime"
  | "keepsTheRevision";

type CellId = "a" | "b";
type Status = "starting" | "ready" | "ended";

interface Execution {
  readonly id: string;
  readonly runtime: string;
  readonly fingerprint: number;
  readonly status: "running" | "completed" | "cancelled";
  readonly dependsOn: Record<string, Freshness.Revision | null>;
  // The ticks of the model's clock at which it started and completed.
  readonly startedAt: number;
  readonly completedAt: number;
}

const cells: ReadonlyArray<CellId> = ["a", "b"];

// The notebook's runtime as `advance` publishes it, with how many have started.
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
// A cell's completed result that the host has not dropped yet.
let retained: { readonly cell: CellId; readonly execution: Execution } | null = null;
// The executions a client holds, in the order they arrived.
let held: ReadonlyMap<string, Freshness.Execution> = new Map();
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

const record = (cell: CellId, execution: Execution): Freshness.Execution => ({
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
          outcome: {
            kind:
              execution.status === "cancelled" && variant !== "missesTheCancel"
                ? "cancelled"
                : "succeeded",
          },
          depends_on: execution.dependsOn,
        },
});

/** The host publishes a cell's latest execution, and the client folds it in. */
const publish = (cell: CellId, execution: Execution) => {
  latest.set(cell, execution);
  const published = record(cell, execution);
  held =
    variant === "keepsItsPlace"
      ? new Map(held).set(published.id, published)
      : Executions.publish(new Map(held), published);
};

/** interrupt(): cancels the unfinished execution, which bound and recorded nothing. */
const cancel = () => {
  const cell = running();
  const execution = cell === undefined ? null : (latest.get(cell) ?? null);
  if (cell !== undefined && execution !== null) {
    publish(cell, { ...execution, status: "cancelled", completedAt: tick() });
  }
};

/** endRuntime(): cancels the unfinished execution and forgets every binding. */
const end = () => {
  cancel();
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
  if (variant === "keepsTheRuntime") {
    namespace = "none";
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
  if (
    status !== "ready" ||
    running() !== undefined ||
    retained !== null ||
    executions === 3
  ) {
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
  retained =
    previous === null || previous === undefined ? null : { cell, execution: previous };
  publish(cell, {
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
    variable =
      variant === "keepsTheRevision" && retained !== null
        ? retained.execution.id
        : execution.id;
    namespace = execution.id;
    publish(cell, { ...execution, status: "completed", completedAt: tick() });
    return;
  }
  publish(cell, {
    ...execution,
    status: "completed",
    completedAt: tick(),
    dependsOn: {
      x: namespace === "none" ? null : { execution_id: namespace, update: 0 },
    },
  });
};

/** The backend reports that the worker heeded an interrupt. */
export const interrupt = () => {
  if (status !== "ready" || running() === undefined) {
    return;
  }
  cancel();
};

/** `execution.removed`: the host drops the result that the new one replaced. */
export const retire = () => {
  if (retained === null || running() !== undefined) {
    return;
  }
  const dropped = retained.execution.id;
  held = new Map([...held].filter(([id]) => id !== dropped));
  retained = null;
};

/**
 * The host publishes the retained result again while the next execution runs, and a
 * client that missed both resumes: each arrives in the order it was last published.
 */
export const republish = () => {
  const again = retained?.execution.id;
  if (running() === undefined || again === undefined) {
    return;
  }
  const result = held.get(again);
  if (result === undefined || [...held.keys()].at(-1) === again) {
    return;
  }
  held = new Map([...held].filter(([id]) => id !== again)).set(again, result);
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
  return {
    runtime:
      runtime === "none"
        ? null
        : {
            id: runtime,
            state: { status: variant === "missesTheEnd" ? "ready" : status },
          },
    cells: new Map(
      cells.map((cell) => [
        cell,
        {
          id: cell,
          name: cell,
          code_fingerprint:
            "f" + String(variant === "ignoresEdits" ? 0 : fingerprint.get(cell)),
        },
      ]),
    ),
    executions: held,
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
    execution.status === "running" ||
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

const exhausted = () => executions === 3 || runtimes === 2;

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

/** Only an execution that ran to its end leaves its cell up to date. */
export const upToDateRanToItsEnd = () =>
  cells.every((cell) => !upToDate(cell) || latest.get(cell)?.status === "completed");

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

/**
 * The model's observable state, which property tests compare with a real notebook: each
 * cell as `Words.describe` words its freshness and residency, and the runtime's
 * status with the runtimes and executions the bounds count. It returns a record, not a
 * boolean, so tla-ts evaluates it without treating it as a rule.
 */
export const observe = () => {
  const state = inputs();
  const freshness = Freshness.compute(state);
  const residency = Freshness.residency(state);
  const of = (cell: CellId) =>
    Words.describe(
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

export const stops = () => {
  if (exhausted()) {
    process.exit();
  }
};
