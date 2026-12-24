/**
 * A call of @mori/agent that starts a runtime when there is none, runs a cell in it, and
 * waits for the result, while a person stops and restarts the runtime and the host itself
 * may restart.
 *
 * The call sees the notebook only through its stream, which shows each state of the host
 * some time later and skips none. `Runs.until` wakes at each of them. The call gives up when
 * its budget is spent, which this spec leaves out on purpose: a state in which only the
 * budget could end the call is a deadlock here, and a wait for nothing in the code.
 *
 * `runtimeSettled` and `runOver` are the shipped predicates.
 *
 * @covers packages/@mori-agent/src/internal/waits.ts e6310e6dcf61e70f
 * @covers packages/@mori-agent/src/Runs.ts#runtime 24ce348c01b1728f
 * @covers packages/@mori-agent/src/Runs.ts#finished cb0b926e52bdce79
 * @covers packages/@mori-agent/src/Handlers.ts#ready 82d5956b2db73311
 * @bounds one call with one run, two interventions by a person, one restart of the host
 * @omits runs that ask for input, which end the wait as a completed run does, and a runtime
 *   that fails to start, which ends as one that stopped. A snapshot cut right before the
 *   host took the run shows it a moment later, which `finished` waits for.
 * @mutation waitsForOneRuntime deadlock A call follows whichever runtime the notebook has, so a restart does not strand it.
 * @mutation forgetsLostRuns deadlock A call ends once the host no longer keeps its run.
 * @mutation trustsTheOldRuntime startsAnotherRuntime The runtime that had ended before the start does not count as the new one.
 * @mutation givesUpAtOnce lostOnlyWhenGone A run the stream has not shown yet is not lost.
 * @mutation asksTheStream lostOnlyWhenGone A run belongs to the runtime its reply names, which the stream may not show yet.
 * @mutation takesTheGapForTheEnd startsAnotherRuntime No runtime on show means a gap between two, unless the stream started over.
 * @module
 */
import { following, runLost, runOver, runtimeSettled } from "../src/internal/waits.ts";

const variant = "none" as
  | "none"
  | "waitsForOneRuntime"
  | "forgetsLostRuns"
  | "trustsTheOldRuntime"
  | "givesUpAtOnce"
  | "asksTheStream"
  | "takesTheGapForTheEnd";

type Status = "none" | "starting" | "ready" | "ended";
type RunStatus = "none" | "running" | "completed";

/** What the host holds, and what the stream says of it when it gets there. */
interface Host {
  readonly runtime: number;
  readonly status: Status;
  readonly run: RunStatus;
  /** Whether the stream starts over here, as it does with a host that is a new process. */
  readonly fresh: boolean;
}

// A runtime that ended is still on show when the call begins, as after a stop.
let host: Host = { runtime: 1, status: "ended", run: "none", fresh: false };
/** The states the stream has yet to deliver, oldest first. */
let coming: ReadonlyArray<Host> = [];
let shown: Host = { runtime: 1, status: "ended", run: "none", fresh: false };
let interventions = 0;
let hostRestarted = false;

/** The call: which step it is at, the runtime it waits for, and the run it follows. */
let step: "begin" | "runtime" | "ready" | "run" | "answered" | "refused" = "begin";
let previous = 0;
let wanted = 0;
let followedIn = 0;
let seen = false;
let hasReached = false;
/** Whether the stream started over since the call began to wait. */
let reset = false;
let answer: "" | "completed" | "lost" | "ended" = "";

// Observations for the rules.
let gaveUpTooSoon = false;
let calledLost = false;

const name = (runtime: number) => `rt${runtime}`;
const runtimeOf = ({ runtime, status }: Host) =>
  status === "none" ? null : { id: name(runtime), state: { status } };
const stateOf = (state: Host) => ({
  phase: "live",
  runtime: runtimeOf(state),
  runs: new Map(
    state.run === "none" ? [] : [["run", { state: { status: state.run } }]],
  ),
});
const over = () => step === "answered" || step === "refused";

const change = (next: Host) => {
  host = next;
  coming = [...coming, next];
};

/** A new runtime starts, and the host removes the old one from the stream before that. */
const succeed = (told: ReadonlyArray<Host>, run: RunStatus) => {
  const next: Host = {
    runtime: host.runtime + 1,
    status: "starting",
    run,
    fresh: false,
  };
  coming = [...coming, ...told, { ...next, status: "none" }, next];
  host = next;
};

/** The outcome of a run whose runtime went away: the host completes it, as a failure. */
const orphaned = (run: RunStatus): RunStatus => (run === "running" ? "completed" : run);

/** A runtime that starts becomes ready. */
export const becomesReady = () => {
  if (host.status === "starting") {
    change({ ...host, status: "ready", fresh: false });
  }
};

/** A run ends. */
export const runEnds = () => {
  if (host.run === "running") {
    change({ ...host, run: "completed", fresh: false });
  }
};

// A person presses restart: the old runtime ends, and the new one starts after it.
export const personRestarts = () => {
  if (interventions >= 2 || (host.status !== "starting" && host.status !== "ready")) {
    return;
  }
  interventions += 1;
  const run = orphaned(host.run);
  succeed([{ ...host, status: "ended", run, fresh: false }], run);
};

// The host process is replaced by one that knows neither the runtime nor its runs.
export const hostRestarts = () => {
  if (hostRestarted || step === "begin") {
    return;
  }
  hostRestarted = true;
  change({ runtime: host.runtime, status: "none", run: "none", fresh: true });
};

/** The stream reconnects until it has delivered everything. */
export const deliver = () => {
  const next = coming[0];
  if (next === undefined) {
    return;
  }
  shown = next;
  if (next.fresh) {
    reset = true;
  }
  coming = coming.slice(1);
};

// ready(): a notebook whose runtime is over gets a new one. A host that restarted since
// is another call's concern, since the start then reaches the new process.
export const starts = () => {
  if (step !== "begin") {
    return;
  }
  previous = variant === "trustsTheOldRuntime" ? 0 : shown.runtime;
  wanted = host.runtime + 1;
  succeed([], "none");
  step = "runtime";
};

// Runs.runtime(): the predicate at every state shown. A runtime that ended may be followed
// by another within a short wait, which can also run out first.
export const seesRuntime = (isFollowed: boolean) => {
  if (step !== "runtime") {
    return;
  }
  const isSettled =
    variant === "waitsForOneRuntime"
      ? shown.runtime === wanted &&
        (shown.status === "ready" || shown.status === "ended")
      : runtimeSettled(
          { phase: "live", runtime: runtimeOf(shown) },
          {
            previous: previous === 0 ? undefined : name(previous),
            reset: reset || variant === "takesTheGapForTheEnd",
          },
        );
  if (!isSettled) {
    return;
  }
  if (shown.status === "ready") {
    step = "ready";
  } else if (!isFollowed || coming.length === 0) {
    // Nothing followed within the short wait.
    gaveUpTooSoon = shown.status === "none" ? !hostRestarted : shown.runtime === 1;
    answer = "ended";
    step = "refused";
  } else if (shown.status === "ended") {
    previous = shown.runtime;
  }
};

// runtime.run: the host refuses it without a ready runtime.
export const asksForRun = () => {
  if (step !== "ready") {
    return;
  }
  if (host.status !== "ready") {
    answer = "ended";
    step = "refused";
    return;
  }
  followedIn = variant === "asksTheStream" ? shown.runtime : host.runtime;
  change({ ...host, run: "running", fresh: false });
  step = "run";
};

// Runs.finished(): the predicate at every state shown.
export const seesRun = () => {
  if (step !== "run") {
    return;
  }
  const state = stateOf(shown);
  const followed = following(state, {
    id: "run",
    runtime: name(followedIn),
    seen,
    reached: hasReached,
    reset,
  });
  const isOver =
    variant === "forgetsLostRuns"
      ? shown.run === "completed"
      : variant === "givesUpAtOnce"
        ? shown.run !== "running"
        : runOver(state, followed);
  if (!isOver) {
    if (followed.seen !== seen || followed.reached !== hasReached) {
      seen = followed.seen;
      hasReached = followed.reached;
    }
    return;
  }
  const isLost = shown.run === "none";
  calledLost = calledLost || (isLost && !hostRestarted);
  answer = isLost && runLost(state, followed) ? "lost" : "completed";
  step = "answered";
};

// Rules

/**
 * A call that started a runtime takes neither the one that was over before nor the gap
 * between the two for the end of its own.
 */
export const startsAnotherRuntime = () => !gaveUpTooSoon;

/** A call says the host lost its run only when the host did. */
export const lostOnlyWhenGone = () => !calledLost;

/** Every step uses something up, so a call that could not end would be a deadlock. */
export const stops = () => {
  if (over() && coming.length === 0) {
    process.exit();
  }
};
