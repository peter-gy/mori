/**
 * A composite run as the coordinator works on it: its public executions, its plan
 * steps, and the child run it admitted for a step.
 *
 * The coordinator creates and settles these records. Its mirror reads them to translate
 * what a child reports, and fills in what the child says about each one.
 *
 * @module
 */
import type * as Document from "@mori/core/Document";
import type * as Protocol from "@mori/core/Protocol";
import type { Deferred } from "effect";
import type * as Analysis from "./Analysis.ts";
import type * as Child from "./Child.ts";

type Related = Protocol.CellAnalysis["diagnostics"][number]["related"];

/** A public execution the coordinator reports, and what it already published for it. */
export interface Mirrored {
  readonly id: Protocol.ExecutionId;
  readonly cell: string;
  readonly run: RunState;
  readonly fingerprint: string;
  /** The public execution whose code was running when it was scheduled, once known. */
  cause: Protocol.ExecutionId | null;
  started: boolean;
  completed: boolean;
  reads?: Readonly<Record<string, Protocol.Revision | null>>;
  output: string | null;
  /** What each public console item last showed. */
  readonly consoles: Map<string, string>;
}

/** A blob staged for a bridge: its digest and the composite revision it holds. */
export interface Staged {
  readonly revision: Protocol.Revision;
  readonly digest: string;
}

type Transfer = Protocol.Segment["inputs"][number];

/** One step of a run's plan, as its `mori.segment` record publishes it. */
export interface Segment {
  readonly id: string;
  readonly engine: string;
  readonly executions: Array<Protocol.ExecutionId>;
  state: Protocol.Segment["state"];
  startedAt: Protocol.Timestamp | null;
  completedAt: Protocol.Timestamp | null;
  /** What each private bridge cell of the segment's child run loads. */
  readonly inputs: Map<string, Transfer>;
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
  readonly planned: Map<string, Mirrored>;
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
  readonly executions: Map<string, Mirrored>;
  /** Why a cell did not succeed in this run, so its readers skip. */
  readonly causes: Map<string, { readonly reason: string; readonly cause: string }>;
  /** The planned cells a manual ancestor keeps from running, with that ancestor. */
  waiting: ReadonlyMap<string, string>;
  /** Why a name has no capture in this run. */
  readonly transfers: Map<string, string>;
  /** Whether an execution of the run failed. */
  failed: boolean;
  /** Whether the run's end was reported. */
  done: boolean;
  /** The run's plan steps, published once the plan is made. */
  segments: ReadonlyArray<Segment>;
}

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
