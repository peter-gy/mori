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
import * as Graph from "@mori/core/Graph";
import * as Protocol from "@mori/core/Protocol";
import { Deferred, Effect, Exit } from "effect";
import type * as Analysis from "./Analysis.ts";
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
  /** What evaluates it, or null for cells that nothing can run. */
  readonly engine: string | null;
  /** The public executions the step evaluates, in plan order. */
  readonly executions: Array<Results.Execution>;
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
  inputs: [...segment.inputs.values()],
});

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
  /** Why a name's value could not cross as the run read it, and the revision it had. */
  readonly refused: Map<
    string,
    { readonly revision: Protocol.Revision; readonly reason: string }
  >;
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
  cell: Protocol.CellId,
): Graph.Skip | undefined {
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
  const analysis = run.analysis?.cells[source.id];
  const parents = analysis?.parents ?? [];
  const manual = run.waiting.get(source.id);
  const skip = Graph.skip(
    source,
    analysis,
    new Map(
      parents.flatMap((parent) => {
        const found = obstacle(run, parent);

        return found === undefined ? [] : [[parent, found] as const];
      }),
    ),
    new Map(
      manual === undefined
        ? []
        : [
            [
              source.id,
              { reason: "manual", cause: Protocol.Schemas.CellId.make(manual) },
            ],
          ],
    ),
  );

  if (skip !== undefined) {
    return Graph.skipped(skip, source.id, parents);
  }
  const blocking = Graph.blocking(analysis);

  return blocking && Graph.diagnosed(blocking);
};

/** Points at the cell that defines `name`, for an error of a cell that reads it. */
export const defines = (cell: string, name: string): Related[number] => ({
  cell_id: Protocol.Schemas.CellId.make(cell),
  range: null,
  message: `Defines ${name}`,
});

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
