/**
 * A call of @mori/agent that needs a runtime: it waits out one that is stopping, starts one
 * when there is none, and waits until it is ready, while a person restarts the runtime and
 * the host itself may restart.
 *
 * The call sees the notebook only through its stream, which shows each state of the host
 * some time later and skips none. `Runs.until` wakes at each of them. The call gives up when
 * its budget is spent, which this spec leaves out on purpose: a state in which only the
 * budget could end the call is a deadlock here, and a wait for nothing in the code.
 *
 * `runtimeSettled` is the shipped predicate.
 *
 * @covers packages/@mori-agent/src/internal/waits.ts 81f9a4946a0e780b
 * @covers packages/@mori-agent/src/Runs.ts#runtime 24ce348c01b1728f
 * @covers packages/@mori-agent/src/Runs.ts#startingOver 651e14a2545c2a22
 * @covers packages/@mori-agent/src/Handlers.ts#ready 2b6315eeb297f861
 * @bounds one call, two restarts by a person, one restart of the host
 * @omits a runtime that fails to start, which ends as one that stopped, a start that a host
 *   refuses because of another one, which the call then follows as if a person had restarted
 *   it, the run, whose end is the session's to tell, and a stream that closes for good, which
 *   fails the call at once with that as the cause
 * @mutation waitsForOneRuntime deadlock a call follows whichever runtime the notebook has, so a restart does not strand it
 * @mutation trustsTheOldRuntime refusedOnlyForACause the runtime that had ended before the start does not count as the new one
 * @mutation takesTheGapForTheEnd refusedOnlyForACause no runtime on show means a gap between two, unless the stream started over
 * @mutation waitsForAStop refusedOnlyForACause a runtime that is stopping is not waited for as if it could become ready
 * @mutation forgetsTheReset deadlock a stream that starts over without a runtime ends the wait
 * @module
 */
import { runtimeSettled } from "../src/internal/waits.ts";

const variant = "none" as
  | "none"
  | "waitsForOneRuntime"
  | "trustsTheOldRuntime"
  | "takesTheGapForTheEnd"
  | "waitsForAStop"
  | "forgetsTheReset";

type Status = "none" | "starting" | "ready" | "stopping" | "ended";

/** What the host holds, and what the stream says of it when it gets there. */
interface Host {
  readonly runtime: number;
  readonly status: Status;
  /** Whether the stream starts over here, as it does with a host that is a new process. */
  readonly fresh: boolean;
}

// A person pressed stop right before the call began.
let host: Host = { runtime: 1, status: "stopping", fresh: false };
/** The states the stream has yet to deliver, oldest first. */
let coming: ReadonlyArray<Host> = [];
let shown: Host = { runtime: 1, status: "stopping", fresh: false };
let restarts = 0;
let hostRestarted = false;

/** The call: its step, the runtime that was over before, and the one it asked for. */
let step: "begin" | "waiting" | "ready" | "refused" = "begin";
let previous = 0;
let wanted = 0;
/** Whether the stream started over since the call began to wait. */
let reset = false;

const name = (runtime: number) => `rt${runtime}`;
const change = (next: Host) => {
  host = next;
  coming = [...coming, next];
};

/** A new runtime starts, and the host removes the old one from the stream before that. */
const succeed = (told: ReadonlyArray<Host>) => {
  const next: Host = { runtime: host.runtime + 1, status: "starting", fresh: false };
  coming = [...coming, ...told, { ...next, status: "none" }, next];
  host = next;
};

export const becomesReady = () => {
  if (host.status === "starting") {
    change({ ...host, status: "ready", fresh: false });
  }
};

export const stopEnds = () => {
  if (host.status === "stopping") {
    change({ ...host, status: "ended", fresh: false });
  }
};

// A person presses restart: the old runtime ends, and the new one starts after it.
export const personRestarts = () => {
  if (restarts >= 2 || (host.status !== "starting" && host.status !== "ready")) {
    return;
  }
  restarts += 1;
  succeed([{ ...host, status: "ended", fresh: false }]);
};

// The host process is replaced by one that knows no runtime.
export const hostRestarts = () => {
  if (hostRestarted || step === "begin") {
    return;
  }
  hostRestarted = true;
  change({ runtime: host.runtime, status: "none", fresh: true });
};

/** The stream reconnects until it has delivered everything. */
export const deliver = () => {
  const next = coming[0];
  if (next === undefined) {
    return;
  }
  shown = next;
  coming = coming.slice(1);
  if (next.fresh && step === "waiting") {
    reset = true;
  }
};

// ready(): waits out a runtime that is stopping, and starts one when there is none.
export const begins = () => {
  if (step !== "begin") {
    return;
  }
  if (shown.status === "stopping") {
    if (variant === "waitsForAStop") {
      step = "waiting";
    }
    return;
  }
  previous = variant === "trustsTheOldRuntime" ? 0 : shown.runtime;
  wanted = host.runtime + 1;
  succeed([]);
  step = "waiting";
};

// Runs.runtime(): the predicate at every state shown. A runtime that ended may be followed
// by another within a short wait, which can also run out first.
export const sees = (isFollowed: boolean) => {
  if (step !== "waiting") {
    return;
  }
  const runtime =
    shown.status === "none"
      ? null
      : { id: name(shown.runtime), state: { status: shown.status } };
  const isSettled =
    variant === "waitsForOneRuntime"
      ? shown.runtime === wanted &&
        (shown.status === "ready" || shown.status === "ended")
      : runtimeSettled(
          { phase: "live", runtime },
          {
            previous: previous === 0 ? undefined : name(previous),
            reset:
              variant === "takesTheGapForTheEnd" ||
              (reset && variant !== "forgetsTheReset"),
          },
        );
  if (!isSettled) {
    return;
  }
  if (shown.status === "ready") {
    step = "ready";
  } else if (!isFollowed || coming.length === 0) {
    // Nothing followed within the short wait.
    step = "refused";
  } else if (shown.status === "ended") {
    previous = shown.runtime;
  }
};

// Rules

/**
 * A call that needs a runtime gets one, unless a person or the host's restart took it
 * away. Neither the runtime that was over before nor the gap between two is a reason.
 */
export const refusedOnlyForACause = () =>
  step !== "refused" || restarts > 0 || hostRestarted;

/** Every step uses something up, so a call that could not end would be a deadlock. */
export const stops = () => {
  if ((step === "ready" || step === "refused") && coming.length === 0) {
    process.exit();
  }
};
