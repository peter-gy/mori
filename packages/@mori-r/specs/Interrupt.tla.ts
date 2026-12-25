/**
 * Interrupts of an R worker: the engine sends `SIGINT` to a process whose requests and
 * answers travel through pipes, so a signal can arrive after the request it was meant
 * for. A worker that does not react in time is killed, and its values are lost. The spec
 * runs the engine's `turn.ts` against a model of `prelude.R`.
 *
 * @covers packages/@mori-r/src/internal/turn.ts 3a4f1f3fcd8e494e
 * @covers packages/@mori-r/src/internal/prelude.R 743408269fd3e723
 * @covers packages/@mori-r/src/internal/engine.ts#commands 6bdc57c5dc0af162
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.clearTimer d6067104aa21b339
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.end c5c6035977c41831
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.pump 0c740cbb4ea004fd
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.armGrace 71061db265446dd2
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.handleDone 2150a030d6e28611
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.settle 542b60eb369b3a9d
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.handleLine 73461be33402e10c
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.receive 241760dedbf41ca6
 * @bounds Two requests, whose cells may wait in `system()`, hold interrupts off, or catch one and go on, and two client interrupts.
 * @omits Output marks, which `Output.tla.ts` checks.
 * @omits How long a step takes: the grace timer may end while the worker is in one that does not take interrupts, or whose answer is still arriving, and never while the worker is about to react.
 * @omits Delivery delay: `kill` returns once the signal is pending in the process, which handles it before it reads on.
 * @mutation skipsSync interruptEndsOnlyItsRequest The engine uses a late signal up before it sends the next request.
 * @mutation unmasked interruptKeepsNamespace The worker holds interrupts off between reading a request and evaluating it, so none loses the request.
 * @mutation signalsOnce interruptKeepsNamespace The engine repeats the signal for a cell that caught one and went on.
 * @mutation missesInSystem interruptEnds R looks for the interrupt as each command returns, since it ignores the signal while `system()` waits.
 * @mutation encodesHeld interruptKeepsNamespace The worker takes interrupts while it encodes an answer.
 * @mutation killsMidAnswer interruptKeepsNamespace The grace timer waits for an answer that is arriving.
 * @mutation keepsTimer interruptEndsOnlyItsRequest An answer ends the grace timer.
 * @mutation neverKills interruptEnds The grace timer ends a cell that holds interrupts off.
 * @mutation trustsAnswer interruptedIsNoResult What a cell made of a command its interrupt ended is no result.
 *
 * @module
 */
import * as Turn from "../src/internal/turn.ts";

const variant = "none" as
  | "none"
  | "skipsSync"
  | "unmasked"
  | "signalsOnce"
  | "missesInSystem"
  | "encodesHeld"
  | "killsMidAnswer"
  | "keepsTimer"
  | "neverKills"
  | "trustsAnswer";

type Outcome = "waiting" | "succeeded" | "cancelled";

const requests = 2;

// The engine

let turn: Turn.Turn = Turn.idle;
/** Requests sent so far. The last one is in flight while the turn is busy. */
let sent = 0;
let outcomes: Array<Outcome> = [];
/** Requests a client interrupted. */
let interrupted: Array<boolean> = [];
let interrupts = 0;
/** Whether a cell caught an interrupt, which one that does so forever is killed for. */
let caught = false;
/** Whether the engine goes on signalling. */
let repeating = false;
/** Whether the grace timer runs. */
let armed = false;
/** Whether the engine killed the worker, and whether the cell had held interrupts off. */
let killed: "no" | "held" | "lost" = "no";

// The pipes, which hold one message each because the engine waits for every answer.

let command: "none" | "request" | "sync" = "none";
let reply: "none" | "succeeded" | "cancelled" | "synced" = "none";
/** Whether all of the reply arrived. A large one takes a while. */
let whole = false;

// The worker

let worker: "reading" | "read" | "evaluating" | "system" | "holding" | "encoding" =
  "reading";
/** Whether a signal waits until the worker lets interrupts in. */
let pending = false;

const running = () => killed === "no";

/** `pump` */
export const send = () => {
  if (!running() || !Turn.free(turn) || sent === requests) {
    return;
  }
  sent += 1;
  turn = Turn.begin(sent);
  command = "request";
  outcomes = [...outcomes, "waiting"];
  interrupted = [...interrupted, false];
};

const signal = () => {
  if (!Turn.holds(turn, sent)) {
    return;
  }
  turn = Turn.signal(turn);
  // C's `system()` ignores the signal, which ends the command it waits for instead. The
  // file the engine left then tells R.
  if (worker === "system") {
    worker = "evaluating";
    pending = variant !== "missesInSystem";
  } else {
    pending = true;
  }
};

/** `interrupt` and `cancel`, through `armGrace` */
export const interrupt = () => {
  if (!running() || turn._tag !== "Busy" || interrupts === 2 || armed) {
    return;
  }
  interrupts += 1;
  interrupted = interrupted.map((was, index) => was || index === sent - 1);
  repeating = variant !== "signalsOnce";
  armed = true;
  signal();
};

/**
 * The interval in `armGrace`
 *
 * @fair
 */
export const repeat = () => {
  if (running() && repeating && !pending) {
    signal();
  }
};

/** Whether the worker takes the signal that is pending or is about to be sent again. */
const reacts = () =>
  (pending || repeating) &&
  (command === "request" ||
    worker === "read" ||
    worker === "evaluating" ||
    worker === "system" ||
    (worker === "encoding" && variant !== "encodesHeld"));

/**
 * `expire` in `armGrace`
 *
 * @fair
 */
export const expire = () => {
  if (!running() || !armed || variant === "neverKills" || turn._tag !== "Busy") {
    return;
  }
  if (reply === "none" ? reacts() : whole || variant !== "killsMidAnswer") {
    return;
  }
  killed = worker === "holding" ? "held" : "lost";
  outcomes = outcomes.map((was) => (was === "waiting" ? "cancelled" : was));
};

/**
 * `.mori_step` reads a request
 *
 * @fair
 */
export const read = () => {
  if (!running() || worker !== "reading" || command !== "request") {
    return;
  }
  command = "none";
  worker = "read";
};

/**
 * `.mori_step` handles `sync`
 *
 * @fair
 */
export const sync = () => {
  if (!running() || worker !== "reading" || command !== "sync") {
    return;
  }
  command = "none";
  pending = false;
  reply = "synced";
  whole = true;
};

/**
 * `.mori_interruptible` lets interrupts in
 *
 * @fair
 */
export const evaluate = () => {
  if (!running() || worker !== "read") {
    return;
  }
  if (variant === "unmasked" && pending) {
    // The interrupt escapes to the request loop, which starts over without an answer.
    pending = false;
    worker = "reading";
    return;
  }
  worker = "evaluating";
};

/** The cell waits for a command, or in code that takes no interrupt, maybe forever. */
export const waits = (where: "system" | "holding") => {
  if (running() && worker === "evaluating" && !pending) {
    worker = where;
  }
};

/** The cell catches the interrupt and goes on. */
export const catches = () => {
  if (!running() || worker !== "evaluating" || !pending || caught) {
    return;
  }
  caught = true;
  pending = false;
};

/** What the cell waits for ends on its own. */
export const goesOn = () => {
  if (running() && (worker === "system" || worker === "holding")) {
    worker = "evaluating";
  }
};

/**
 * An interrupt ends what `.mori_interruptible` evaluates
 *
 * @fair
 */
export const unwind = () => {
  if (!running() || !pending) {
    return;
  }
  if (worker !== "evaluating" && (worker !== "encoding" || variant === "encodesHeld")) {
    return;
  }
  pending = false;
  worker = "reading";
  reply = "cancelled";
  whole = true;
};

/** The cell ends. It may also run on forever, until it is interrupted. */
export const finish = () => {
  if (running() && worker === "evaluating") {
    worker = "encoding";
  }
};

/**
 * `.mori_reply` encoded the answer and writes it
 *
 * @fair
 */
export const encoded = () => {
  if (!running() || worker !== "encoding") {
    return;
  }
  worker = "reading";
  reply = "succeeded";
  whole = false;
};

/**
 * The rest of the answer arrives
 *
 * @fair
 */
export const arrives = () => {
  if (running() && reply !== "none") {
    whole = true;
  }
};

/**
 * `handleLine` and `handleDone`
 *
 * @fair
 */
export const receive = () => {
  if (!running() || reply === "none" || !whole) {
    return;
  }
  const event = reply;

  reply = "none";
  whole = false;
  if (event === "synced") {
    turn = Turn.synced(turn);
    return;
  }
  const outcome: Outcome =
    event === "cancelled" || (variant !== "trustsAnswer" && Turn.signalled(turn))
      ? "cancelled"
      : "succeeded";

  outcomes = outcomes.map((was, index) => (index === sent - 1 ? outcome : was));
  repeating = false;
  armed = variant === "keepsTimer" && armed;
  turn = variant === "skipsSync" ? Turn.idle : Turn.answer(turn);
  if (turn._tag === "Syncing") {
    command = "sync";
  }
};

/** The runtime stops once every request was answered, or is replaced after a kill. */
export const stops = () => {
  if (!running() || (sent === requests && Turn.free(turn))) {
    process.exit();
  }
};

// Rules

/** A run nobody interrupted never ends cancelled. */
export const interruptEndsOnlyItsRequest = () =>
  outcomes.every((outcome, index) => outcome !== "cancelled" || interrupted[index]);

/** An interrupt costs the values of other cells only when the cell held it off. */
export const interruptKeepsNamespace = () => killed !== "lost";

/** What an interrupted run leaves is never shown as its result. */
export const interruptedIsNoResult = () =>
  outcomes.every((outcome, index) => outcome !== "succeeded" || !interrupted[index]);

const settled = () =>
  !interrupted.some((was, index) => was && outcomes[index] === "waiting");

/**
 * A run that was interrupted ends.
 *
 * @leadsTo settled
 */
export const interruptEnds = () => !settled();
