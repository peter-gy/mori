/**
 * A composite run as the coordinator works on it: its public executions, its plan
 * steps, and the child run it admitted for a step.
 *
 * The coordinator creates and settles these records. Its mirror reads them to translate
 * what a child reports, and fills in what the child says about each step.
 *
 * @module
 */
import type * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { Deferred, Effect, Exit } from "effect";
import * as Analysis from "./Analysis.ts";
import type * as Child from "./Child.ts";
import type * as Results from "./Results.ts";

type Related = Protocol.CellAnalysis["diagnostics"][number]["related"];

/** A blob staged for a bridge: its digest and the composite revision it holds. */
export interface Staged {
  readonly revision: Protocol.Revision;
  readonly digest: string;
}

type Transfer = Protocol.Segment["inputs"][number];

/** One step of a run's plan, which its `mori.segment` record publishes. */
export interface Segment {
  readonly id: string;
  readonly engine: string;
  /** The public executions the step evaluates, in plan order. */
  readonly executions: Array<Results.Execution>;
  state: Protocol.Segment["state"];
  /** What each private bridge cell of the segment's child run loads. */
  readonly inputs: Map<string, Transfer>;
}

/** Whether an execution of the run failed. */
export const failed = (run: RunState) =>
  run.segments.some(({ executions }) =>
    executions.some(
      ({ state }) => state.status === "completed" && state.outcome.kind === "failed",
    ),
  );

/** Ends what the run may still start, and wakes whatever waits on its fence. */
export const fence = (run: RunState) => {
  if (!run.fenced) {
    run.fenced = true;
    Deferred.doneUnsafe(run.fence, Exit.void);
  }
};

/** A segment's record as it stands now. */
export const record = (run: RunState, segment: Segment): Protocol.Segment => ({
  id: segment.id,
  run_id: run.id,
  engine: segment.engine,
  execution_ids: segment.executions.map((execution) => execution.id),
  state: segment.state,
  inputs: [...segment.inputs.values()],
});

type SegmentOutcome = Extract<
  Protocol.Segment["state"],
  { readonly status: "completed" }
>["outcome"];

/**
 * How a segment's work ended, by the rules a run's outcome follows. An execution that
 * was cancelled, or that the segment left unfinished, cut the segment short.
 */
export function outcomeOf(segment: Segment): SegmentOutcome {
  const kinds = new Set(
    segment.executions.map(({ state }) =>
      state.status === "completed" ? state.outcome.kind : "cancelled",
    ),
  );

  return kinds.has("cancelled")
    ? { kind: "cancelled" }
    : kinds.has("failed")
      ? { kind: "failed", message: null }
      : { kind: "succeeded" };
}

/** One child run a composite run admitted, until it ends. */
export interface Attempt {
  readonly kind: string;
  readonly child: Child.Child;
  readonly run: RunState;
  readonly segment: Segment;
  /** The child run, as the child answered the admission. */
  readonly childRun: string;
  /** The planned public execution of each private cell, until a child execution takes it. */
  readonly planned: Map<string, Results.Execution>;
  /** The blob each private bridge cell materializes. */
  readonly bridges: ReadonlyMap<string, Staged>;
  /** Why each private bridge cell that failed could not materialize its value. */
  readonly failures: Map<string, string>;
  /**
   * Whether the attempt staged blobs or runs export cells, which is when it needs the
   * shared spool and the spool settles it at its end.
   */
  readonly transfers: boolean;
  /** Done once the attempt has ended. */
  readonly done: Deferred.Deferred<void>;
  /**
   * Whether the child cancelled a cell of the attempt that the composite never asked
   * to cancel. A private notebook's work is cancelled by no one else, so its runtime
   * is ending.
   */
  abandoned: boolean;
}

/** A composite run while the coordinator works on it. */
export interface RunState {
  readonly id: Protocol.RunId;
  readonly document: Document.State;
  /** The cells the run was accepted for. */
  readonly requested: ReadonlyArray<string>;
  fenced: boolean;
  readonly fence: Deferred.Deferred<void>;
  analysis: Analysis.Result | null;
  /** The latest public execution of each cell in this run. */
  readonly executions: Map<string, Results.Execution>;
  /**
   * How cells end that a step cannot run, until every cell above them has ended. What such
   * an execution would have read is known only then.
   */
  readonly settling: Map<string, Protocol.ExecutionOutcome>;
  /** The planned cells a manual ancestor keeps from running, with that ancestor. */
  waiting: ReadonlyMap<string, string>;
  /** Why a name has no capture in this run. */
  readonly transfers: Map<string, string>;
  /** Whether the run's end was reported. */
  done: boolean;
  /** The run's plan steps, published once the plan is made. */
  segments: ReadonlyArray<Segment>;
}

/** Publishes queued executions of `cells` in `run`, caused by `cause` when given. */
export const plan = (
  results: Results.Results,
  run: RunState,
  cells: ReadonlyArray<string>,
  cause: Protocol.ExecutionId | null = null,
) =>
  Effect.tap(results.plan(run, cells, cause), (planned) =>
    Effect.sync(() => {
      for (const execution of planned) {
        run.executions.set(execution.cell, execution);
      }
    }),
  );

/** Why the readers of `cell` skip in `run`, or undefined while nothing stops them. */
function obstacle(
  run: Pick<RunState, "executions" | "settling">,
  cell: string,
): { readonly reason: string; readonly cause: string } | undefined {
  const state = run.executions.get(cell)?.state;
  const outcome =
    run.settling.get(cell) ??
    (state?.status === "completed" ? state.outcome : undefined);

  switch (outcome?.kind) {
    case undefined:
    case "succeeded":
      return undefined;
    case "skipped":
      return {
        reason: outcome.reason,
        cause: outcome.related[0]?.cell_id ?? cell,
      };
    case "failed":
      return { reason: "upstream-failed", cause: cell };
    case "cancelled":
      return { reason: "upstream-stopped", cause: cell };
  }
}

/** How a cell ends that `run` cannot evaluate, or undefined for one it can. */
export const prevented = (
  run: Pick<RunState, "analysis" | "document" | "executions" | "settling" | "waiting">,
  source: Document.Cell,
): Protocol.ExecutionOutcome | undefined => {
  if (source.config.disabled) {
    return {
      kind: "skipped",
      reason: "disabled",
      message: "This cell is disabled.",
      related: [],
    };
  }
  const held = run.waiting.get(source.id);

  if (held !== undefined) {
    return {
      kind: "skipped",
      reason: "manual",
      message: `Cell ${held} changes something outside the document, so it runs only when you run it. Run it first.`,
      related: [
        {
          cell_id: Protocol.Schemas.CellId.make(held),
          range: null,
          message: "Runs only when you run it",
        },
        { cell_id: source.id, range: null, message: "Reads from it" },
      ],
    };
  }
  const blocking = Analysis.blocking(run.analysis?.cells[source.id]);

  if (blocking !== undefined) {
    return {
      kind: "failed",
      error: { ...blocking, name: null, traceback: null },
    };
  }
  const parents = run.analysis?.cells[source.id]?.parents ?? [];
  const disabled = parents.find(
    (parent) => run.document.cells.get(parent)?.config.disabled === true,
  );
  const cause =
    disabled === undefined
      ? parents.flatMap((parent) => obstacle(run, parent) ?? [])[0]
      : { reason: "disabled", cause: disabled };

  return cause === undefined
    ? undefined
    : {
        kind: "skipped",
        reason: cause.reason,
        message:
          cause.reason === "disabled"
            ? "A cell this one reads from is disabled."
            : cause.reason === "manual"
              ? "A cell this one reads from waits for a cell that runs only when you run it."
              : "A cell this one reads from did not complete.",
        related: [
          {
            cell_id: Protocol.Schemas.CellId.make(cause.cause),
            range: null,
            message: "Did not complete",
          },
          { cell_id: source.id, range: null, message: "Reads from it" },
        ],
      };
};

/** A failed outcome with an error from mori. */
export const failure = (
  kind: string,
  message: string,
  related: Related = [],
): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: {
    kind,
    message,
    source: "mori",
    severity: "error",
    range: null,
    name: null,
    traceback: null,
    related,
  },
});
