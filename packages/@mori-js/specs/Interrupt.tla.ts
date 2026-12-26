/**
 * Interrupts of a JavaScript worker. The supervisor counts them in shared memory and
 * stamps each execution with the count it was sent at, so code that runs later knows
 * whether it was meant. The Lua worker takes the same protocol and never awaits.
 *
 * @covers packages/@mori-js/src/internal/worker.ts#stopped 76adaca6d7ec0b0a
 * @covers packages/@mori-js/src/internal/worker.ts#check bd491c744eff50f2
 * @covers packages/@mori-js/src/internal/worker.ts#resumed c2e13cf068a71ad5
 * @covers packages/@mori-js/src/internal/compile.ts#after d80a8779f593326e
 * @covers packages/@mori-js/src/internal/worker.ts#evaluate b6d36f90684abbbb
 * @covers packages/@mori-js/src/internal/worker.ts#run 1ab3803ca21f48e2
 * @covers packages/@mori-js/src/internal/worker.ts#receive bed65a74946b90a4
 * @covers packages/@mori-js/src/internal/compile.ts#guard ba7f515ec96f2997
 * @covers packages/@mori-js/src/internal/compile.ts#interruptible b36d6f08ad2e88f2
 * @covers packages/@mori-lua/src/internal/worker.ts#halted 2d0ffee6c44d8759
 * @covers packages/@mori-lua/src/internal/worker.ts#evaluate 2feed92621660fd1
 * @covers packages/@mori-core/src/Worker.ts#spawn f5c29bcb4ec481ae
 * @bounds Two executions, each of which awaits once and then changes a shared value, and two interrupts.
 * @omits Code no check reaches, such as one library call, whose worker the supervisor replaces.
 * @omits Cancelling one run, which compares a run instead of the count.
 * @mutation uncheckedAwait abandonedCodeStops Code goes on after its `await` without a check.
 * @mutation stampsLate abandonedCodeStops The worker stamps the execution as it begins, after an interrupt that was meant for it.
 * @mutation usesFlag interruptEndsOnlyEarlier An interrupt sets a flag that later executions read as well.
 * @mutation onlyChecks interruptEnds An interrupt does not end the wait of an execution that awaits.
 *
 * @module
 */

const variant = "none" as
  | "none"
  | "uncheckedAwait"
  | "stampsLate"
  | "usesFlag"
  | "onlyChecks";

type Phase = "none" | "sent" | "looping" | "awaiting" | "ended";
type Result = "none" | "succeeded" | "cancelled";

const executions = 2;

/** The interrupt counter in shared memory. */
let count = 0;
/** Interrupt messages the worker has not read, by the number of executions sent before. */
let messages: Array<number> = [];

let sent = 0;
let phase: Array<Phase> = ["none", "none"];
let stamp = [0, 0];
let result: Array<Result> = ["none", "none"];
/** Whether an interrupt came while the supervisor waited for the execution. */
let meant = [false, false];
/** Whether the promise the code awaits is still to settle. */
let unsettled = [false, false];
/** Whether code changed a value after its execution was abandoned. */
let late = false;

const set = <A>(values: ReadonlyArray<A>, at: number, value: A) =>
  values.map((old, index) => (index === at ? value : old));

const stopped = (at: number) =>
  variant === "usesFlag" ? count > 0 : count !== (stamp[at] ?? 0);

const end = (at: number, how: Result) => {
  phase = set(phase, at, "ended");
  result = set(result, at, how);
};

/** `Supervisor.run`, which the runtime calls once the execution before has ended */
export const send = () => {
  if (sent === executions || (sent > 0 && result[sent - 1] === "none")) {
    return;
  }
  phase = set(phase, sent, "sent");
  stamp = set(stamp, sent, count);
  sent += 1;
};

/** `Supervisor.interrupt` */
export const interrupt = () => {
  if (count === 2 || sent === 0) {
    return;
  }
  count += 1;
  messages = [...messages, sent];
  if (result[sent - 1] === "none") {
    meant = set(meant, sent - 1, true);
  }
};

/**
 * The worker's event loop takes the execution, after the interrupts sent before it
 *
 * @fair
 */
export const begin = () => {
  const at = sent - 1;

  if (phase[at] !== "sent" || messages.some((before) => before < sent)) {
    return;
  }
  if (variant === "stampsLate") {
    stamp = set(stamp, at, count);
  }
  phase = set(phase, at, "looping");
};

/**
 * The worker's event loop takes an interrupt, which abandons what awaits
 *
 * @fair
 */
export const abandon = () => {
  if (messages.length === 0 || phase.includes("looping")) {
    return;
  }
  const at = sent - 1;

  if (phase[at] === "sent" && messages[0] === sent) {
    return;
  }
  messages = messages.slice(1);
  if (variant !== "onlyChecks" && phase[at] === "awaiting") {
    end(at, "cancelled");
  }
};

/**
 * `check` in a loop
 *
 * @fair
 */
export const checks = (at: 0 | 1) => {
  if (phase[at] === "looping" && stopped(at)) {
    end(at, "cancelled");
  }
};

export const awaits = (at: 0 | 1) => {
  if (phase[at] !== "looping" || unsettled[at]) {
    return;
  }
  phase = set(phase, at, "awaiting");
  unsettled = set(unsettled, at, true);
};

/** The promise settles, maybe long after its execution was abandoned, and code goes on. */
export const resumes = (at: 0 | 1) => {
  if (!unsettled[at] || phase.includes("looping")) {
    return;
  }
  unsettled = set(unsettled, at, false);
  if (variant !== "uncheckedAwait" && stopped(at)) {
    if (phase[at] === "awaiting") {
      end(at, "cancelled");
    }
    return;
  }
  if (result[at] === "cancelled") {
    late = true;
  }
  if (phase[at] === "awaiting") {
    end(at, stopped(at) ? "cancelled" : "succeeded");
  }
};

export const rests = () => {
  if (sent === executions && result[1] !== "none") {
    process.exit();
  }
};

// Rules

/** Code changes nothing once its execution was reported cancelled. */
export const abandonedCodeStops = () => !late;

/** An execution nobody interrupted never ends cancelled. */
export const interruptEndsOnlyEarlier = () =>
  result.every((how, index) => how !== "cancelled" || meant[index]);

const settled = () => !meant.some((was, index) => was && result[index] === "none");

/**
 * An interrupted execution ends, also while it loops or awaits forever.
 *
 * @leadsTo settled
 */
export const interruptEnds = () => !settled();
