/**
 * The start and stop of `mori serve` and `mori demo`, and of a `mori agent` call that
 * renders: signals that arrive while hosts start, serve or stop, or while a call draws,
 * and a host that does not start while others do.
 *
 * `mori demo` starts marimo in a fiber beside the hosts of this process, and stops all of
 * them when one fails. A host's start has two parts: it acquires what has to be cleaned
 * up, such as a process or a discovery record, and then waits until it answers. The first
 * signal interrupts the program, which closes its scope, and each finalizer takes a step
 * of its own. A finalizer can hang, as one that waits for a process that ignores its end.
 *
 * @covers apps/@mori-cli/src/main.ts#untilSignal 7efe7cb6c83cb847
 * @covers apps/@mori-cli/src/main.ts#writeExamples 57b20593be8dfc44
 * @covers apps/@mori-cli/src/Signals.ts#shutdown 9fa262d9ff3550f5
 * @covers apps/@mori-cli/src/main.ts#agentCommand 596d5886a06c3608
 * @bounds two hosts that start side by side, one that fails, one finalizer that hangs, any
 *   number of signals, one call
 * @omits the order of the finalizers, since no rule depends on it, and a signal before
 *   the program listens, when it holds nothing
 * @omits `mori web` and `mori mcp`, which hold a browser as a call does and end as a
 *   server does, and the commands that only read or run, which leave nothing behind
 * @omits Python's supervisor, which ends its process group once this process is gone
 * @mutation cutsExamples nothingStaysBehind a signal waits for the examples under way
 * @mutation cutsAcquire nothingStaysBehind an interrupt waits for what a host acquires
 * @mutation dropsLate nothingStaysBehind what a host acquires as the scope closes is
 *   released at once
 * @mutation failsAlone nothingStaysBehind a host that fails stops the others
 * @mutation firstOnly repeatedSignalIsAbsorbed a repeated signal changes nothing at first
 * @mutation neverForces deadlock a signal after the notice ends a shutdown that hangs
 * @mutation callsBare nothingStaysBehind a call runs until a signal closes its scope too
 * @mutation hidesSignal cutCallFails a call that a signal cut off reports a failure
 * @finding killed nothingStaysBehind a second Ctrl-C after the notice ends the process with
 *   what is left, because the person asked for that and a finalizer may never end. Hosts
 *   skip a record whose process is gone
 * @module
 */
const variant = "none" as
  | "none"
  | "cutsExamples"
  | "cutsAcquire"
  | "dropsLate"
  | "failsAlone"
  | "firstOnly"
  | "neverForces"
  | "callsBare"
  | "hidesSignal"
  | "killed";

type Host = "marimo" | "local";
/** `acquired` holds something that the scope releases, `orphaned` something nobody does. */
type Step = "waiting" | "acquiring" | "acquired" | "serving" | "released" | "orphaned";

const hosts: ReadonlyArray<Host> = ["marimo", "local"];

/** What runs: a server of several hosts, or one call that opens a browser. */
let command: "undecided" | "server" | "call" = "undecided";
let browser: "none" | "open" | "closed" = "none";
let answered = false;
let status: "none" | "success" | "failure" = "none";

let examples: "writing" | "staged" | "written" = "writing";
const step = { marimo: "waiting" as Step, local: "waiting" as Step };
let failed = false;
let hanging = false;

// Whether the scope closes, a signal arrived, and the notice was shown.
let stopping = false;
let signalled = false;
let noticed = false;
let ended: "no" | "itself" | "forced" = "no";

const holds = (host: Host) => step[host] === "acquired" || step[host] === "serving";

export const run = (which: "server" | "call") => {
  if (command !== "undecided") {
    return;
  }
  command = which;
};

// notebook_render opens Chromium, whose profile is a folder that closing it removes.
export const open = () => {
  if (command !== "call" || ended !== "no" || stopping || browser !== "none") {
    return;
  }
  browser = "open";
};

export const answer = () => {
  if (ended !== "no" || stopping || browser !== "open") {
    return;
  }
  answered = true;
  stopping = true;
};

export const closeBrowser = () => {
  if (ended !== "no" || !stopping || hanging || browser !== "open") {
    return;
  }
  browser = "closed";
};

// writeExamples(): the files are staged beside their place, and then take it.
export const stage = () => {
  if (command !== "server" || ended !== "no" || examples !== "writing" || stopping) {
    return;
  }
  examples = "staged";
};

export const place = () => {
  if (ended !== "no" || examples !== "staged") {
    return;
  }
  if (stopping && variant === "cutsExamples") {
    return;
  }
  examples = "written";
};

export const acquire = (host: Host) => {
  if (
    ended !== "no" ||
    examples !== "written" ||
    stopping ||
    step[host] !== "waiting"
  ) {
    return;
  }
  step[host] = "acquiring";
};

// acquireRelease(): an acquisition under way ends, also once the scope closes, and then
// its finalizer runs at once.
export const acquired = (host: Host) => {
  if (ended !== "no" || step[host] !== "acquiring") {
    return;
  }
  if (!stopping) {
    step[host] = "acquired";
  } else {
    step[host] = variant === "dropsLate" ? "orphaned" : "released";
  }
};

export const answers = (host: Host) => {
  if (ended !== "no" || stopping || step[host] !== "acquired") {
    return;
  }
  step[host] = "serving";
};

// A host that was acquired never answers, so the program fails and its scope closes.
export const fails = (host: Host) => {
  if (ended !== "no" || stopping || failed || step[host] !== "acquired") {
    return;
  }
  failed = true;
  if (variant === "failsAlone") {
    step[host] = "released";
    ended = "itself";
    return;
  }
  stopping = true;
};

// shutdown(): the first signal closes the scope. Repeats change nothing before the notice,
// and after it the next one ends the process.
export const signal = () => {
  if (ended !== "no" || command === "undecided") {
    return;
  }
  if (command === "call" && variant === "callsBare") {
    ended = "itself";
    status = "failure";
    return;
  }
  if (!signalled) {
    signalled = true;
    stopping = true;
    return;
  }
  if ((noticed && variant !== "neverForces") || variant === "firstOnly") {
    // `killed` holds a forced end to what an end by itself has to leave.
    ended = variant === "killed" ? "itself" : "forced";
  }
};

export const notice = () => {
  if (ended !== "no" || !signalled || noticed) {
    return;
  }
  noticed = true;
};

export const release = (host: Host) => {
  if (ended !== "no" || !stopping || hanging || !holds(host)) {
    return;
  }
  step[host] = "released";
};

export const hang = () => {
  if (
    ended !== "no" ||
    !stopping ||
    hanging ||
    !(hosts.some(holds) || browser === "open")
  ) {
    return;
  }
  hanging = true;
};

// Every finalizer ran, so the process exits.
export const exit = () => {
  if (ended !== "no" || !stopping || hosts.some(holds) || browser === "open") {
    return;
  }
  if (examples === "staged" && variant !== "cutsExamples") {
    return;
  }
  if (hosts.some((host) => step[host] === "acquiring") && variant !== "cutsAcquire") {
    return;
  }
  ended = "itself";
  status =
    command === "call" && !answered && variant !== "hidesSignal"
      ? "failure"
      : "success";
};

// Rules

/** A process that stopped by itself left no process, record or half-written folder. */
export const nothingStaysBehind = () =>
  ended !== "itself" ||
  (browser !== "open" &&
    examples !== "staged" &&
    hosts.every((host) => step[host] === "waiting" || step[host] === "released"));

/** A signal that one keypress or a wrapper delivers twice does not cut the cleanup off. */
export const repeatedSignalIsAbsorbed = () => ended !== "forced" || noticed;

/** A call without an answer never reports success, whatever ended it. */
export const cutCallFails = () =>
  command !== "call" || answered || status !== "success";

export const stops = () => {
  if (
    ended !== "no" ||
    (!stopping && hosts.every((host) => step[host] === "serving"))
  ) {
    process.exit();
  }
};
