/**
 * How a tool tells an agent what went wrong and what to do next.
 *
 * Every failure carries the host's problem, or one the agent surface raises itself, and
 * one `next` step. A request whose answer was lost after it was sent has the outcome
 * `unknown`: the host may have applied it, so the agent reads before it retries.
 *
 * @module
 */
import { Schema } from "effect";

const shared = {
  problem: Schema.Struct({
    type: Schema.String,
    title: Schema.String,
    status: Schema.Number,
    detail: Schema.NullOr(Schema.String),
  }),
  next: Schema.String,
  /** What the host holds now, when a precondition failed or a decision is needed. */
  current: Schema.NullOr(Schema.Json),
};

/**
 * A failed tool call: the problem, the next step, and what became of the request.
 *
 * `refused` changed nothing. `partial` did the first step of a call, which `applied`
 * describes, and failed at the next. `unknown` got no definite answer, so the host may
 * have done it.
 */
export const Failure = Schema.Union([
  Schema.Struct({ ...shared, outcome: Schema.Literals(["refused", "unknown"]) }),
  Schema.Struct({
    ...shared,
    outcome: Schema.Literal("partial"),
    applied: Schema.Json,
  }),
]).annotate({ identifier: "MoriAgentFailure" });
export type Failure = typeof Failure.Type;

const steps = new Map([
  [
    "not-found",
    "Call notebook_read for what this notebook has now, or catalog when the notebook itself is gone.",
  ],
  [
    "forbidden",
    "The host refuses this, as the detail says. notebook_read lists the jobs a notebook goes `without`.",
  ],
  [
    "unsupported-operation",
    "This host does not do that. notebook_read lists the jobs a notebook goes `without`.",
  ],
  [
    "precondition-failed",
    "Someone changed it since you read it. Call notebook_read, apply your change to what is there now, and retry.",
  ],
  ["no-runtime", 'Call runtime_control with `action: {"kind": "start"}`, then retry.'],
  ["conflict", "Call notebook_read to see the notebook's current state, then decide."],
  [
    "decision-required",
    "Choose an option for each decision in `current`. Pass `decisions`, a map from decision id to option id, to notebook_save for a save, or to runtime_control's `start` for a runtime.",
  ],
  ["invalid-request", "Change the request as the detail says and send it again."],
  [
    "not-acceptable",
    "The host cannot send this value as JSON or as a table. Read what its cell shows in notebook_read, or bind a copy made of lists, records, and scalars in a new cell and read that.",
  ],
  [
    "stale-binding",
    "The binding changed. `current` holds it now. Commit again if your value still applies.",
  ],
]);

/** A problem as a host answers one. */
export interface Problem {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail?: string | undefined;
}

/** A failure from a problem the host answered with. */
export function fromProblem(problem: Problem, current: Schema.Json = null): Failure {
  const kind = problem.type.split(":").at(-1) ?? problem.type;
  return {
    problem: {
      type: problem.type,
      title: problem.title,
      status: problem.status,
      detail: problem.detail ?? null,
    },
    next: steps.get(kind) ?? "Call notebook_read to see the notebook's current state.",
    outcome: "refused",
    current,
  };
}

/** A failure the agent surface found before asking a host. */
export const local = (
  title: string,
  detail: string,
  next: string,
  current: Schema.Json = null,
): Failure => ({
  problem: { type: "urn:mori:agent:refused", title, status: 400, detail },
  next,
  outcome: "refused",
  current,
});

/** A read whose answer never arrived. Reads change nothing, so nothing applied. */
export const unreachable = (error: unknown): Failure => ({
  problem: {
    type: "urn:mori:agent:unreachable",
    title: "The host did not answer",
    status: 0,
    detail: error instanceof Error ? error.message : String(error),
  },
  next: "Call catalog to check the host is still running, then retry.",
  outcome: "refused",
  current: null,
});

/** A change the host may have applied, after `problem` left that open. */
export const uncertain = (problem: Failure["problem"]): Failure => ({
  problem,
  next: "The host may have applied this request. Call notebook_read before you retry it.",
  outcome: "unknown",
  current: null,
});

/** A change whose answer never arrived. */
export const unknown = (error: unknown): Failure =>
  uncertain(unreachable(error).problem);

/** A call whose first step did `applied` and whose next one failed with `failure`. */
export const partial = (
  failure: Failure,
  applied: Schema.Json,
  next: string,
): Failure => ({
  problem: failure.problem,
  current: failure.current,
  next,
  outcome: "partial",
  applied,
});

/** A call the person in the page declined, so nothing changed. */
export const declined = (detail: string): Failure => ({
  problem: {
    type: "urn:mori:agent:declined",
    title: "The person declined",
    status: 403,
    detail,
  },
  next: "Tell the person what you meant to do and why, and call again once they agree.",
  outcome: "refused",
  current: null,
});

/**
 * A call that ended because the page left what its tools work on. `changing` says whether
 * the call was running and may have changed something by then.
 */
export const left = (changing: boolean): Failure => ({
  problem: {
    type: "urn:mori:agent:page-left",
    title: "The page went elsewhere",
    status: 0,
    detail: "The person left the notebook before the call had an answer.",
  },
  next: changing
    ? "The host may have applied this call. Look at the tools the page offers now, and read the notebook again before you retry it."
    : "Nothing changed. Look at the tools the page offers now.",
  outcome: changing ? "unknown" : "refused",
  current: null,
});
