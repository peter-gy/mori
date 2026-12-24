/**
 * Interrupts of an R worker: the engine sends `SIGINT` to a process whose requests and
 * answers travel through pipes, so a signal can arrive after the request it was meant
 * for. The spec runs the engine's `turn.ts` against a model of `prelude.R`.
 *
 * @covers packages/@mori-r/src/internal/turn.ts 3a4f1f3fcd8e494e
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.clearTimer d6067104aa21b339
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.pump 0c740cbb4ea004fd
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.armGrace 1fc90fb2468451ae
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.handleDone 61e2f3e4b92e622e
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.handleLine c94c846dda9fed99
 * @covers packages/@mori-r/src/internal/prelude.R 9959566919b1aba8
 * @bounds Two requests, each one either interruptible or waiting in `system()`, and two client interrupts.
 * @omits Output marks: an answer waits for them and nothing is sent or signalled by them.
 * @omits The grace timer: it ends the worker, so it only shortens what is modelled here.
 * @omits Delivery delay: `kill` returns once the signal is pending in the process, which handles it before it reads on.
 * @mutation skipsSync interruptEndsOnlyItsRequest The engine sends the next request right after a signalled answer.
 * @mutation unmasked deadlock The worker takes interrupts between reading a request and answering it, and loses the request.
 * @mutation signalsOnce interruptEnds The engine sends one signal, which R ignores while `system()` waits.
 * @mutation trustsAnswer interruptedIsNoResult The engine reports what a cell made of a command its interrupt ended.
 *
 * @module
 */
import * as Turn from "../src/internal/turn.ts";

const variant = "none" as
  | "none"
  | "skipsSync"
  | "unmasked"
  | "signalsOnce"
  | "trustsAnswer";

type Outcome = "waiting" | "succeeded" | "cancelled";
type Reply = "succeeded" | "cancelled" | "synced";

const requests = 2;

// The engine

let turn: Turn.Turn = Turn.idle;
/** Requests sent so far. The last one is in flight while the turn is busy. */
let sent = 0;
let outcomes: Array<Outcome> = [];
/** Requests a client interrupted. */
let interrupted: Array<boolean> = [];
let interrupts = 0;
/** Whether the engine goes on signalling. */
let repeating = false;

// The pipes, which hold one message each because the engine waits for every answer.

let command: "none" | "request" | "sync" = "none";
let reply: "none" | Reply = "none";

// The worker

let worker: "reading" | "read" | "evaluating" | "system" | "stopped" = "reading";
/** Whether a signal waits until the worker lets interrupts in. */
let pending = false;

/** `pump` */
export const send = () => {
  if (!Turn.free(turn) || sent === requests) {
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
  // C's `system()` ignores the signal, which ends the command it waits for instead.
  if (worker === "system") {
    worker = "evaluating";
  } else {
    pending = true;
  }
};

/** `interrupt` and `cancel`, through `armGrace` */
export const interrupt = () => {
  if (turn._tag !== "Busy" || interrupts === 2 || repeating) {
    return;
  }
  interrupts += 1;
  interrupted = interrupted.map((was, index) => was || index === sent - 1);
  repeating = variant !== "signalsOnce";
  signal();
};

/**
 * The interval in `armGrace`
 *
 * @fair
 */
export const repeat = () => {
  if (repeating && !pending) {
    signal();
  }
};

/**
 * `.mori_step` reads a request
 *
 * @fair
 */
export const read = () => {
  if (worker !== "reading" || command !== "request") {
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
  if (worker !== "reading" || command !== "sync") {
    return;
  }
  command = "none";
  pending = false;
  reply = "synced";
};

/**
 * `.mori_interruptible` lets interrupts in
 *
 * @fair
 */
export const evaluate = () => {
  if (worker !== "read") {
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

/** The cell waits for a command, which may take forever. */
export const callsSystem = () => {
  if (worker === "evaluating" && !pending && !interrupted[sent - 1]) {
    worker = "system";
  }
};

/** The command a cell waits for ends on its own. */
export const systemEnds = () => {
  if (worker === "system") {
    worker = "evaluating";
  }
};

/**
 * The cell unwinds
 *
 * @fair
 */
export const unwind = () => {
  if (worker !== "evaluating" || !pending) {
    return;
  }
  pending = false;
  worker = "reading";
  reply = "cancelled";
};

/** The cell ends. It may also run on forever, until it is interrupted. */
export const finish = () => {
  if (worker !== "evaluating" || pending) {
    return;
  }
  worker = "reading";
  reply = "succeeded";
};

/**
 * `handleLine` and `handleDone`
 *
 * @fair
 */
export const receive = () => {
  if (reply === "none") {
    return;
  }
  const event = reply;

  reply = "none";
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
  turn = variant === "skipsSync" ? Turn.idle : Turn.answer(turn);
  if (turn._tag === "Syncing") {
    command = "sync";
  }
};

/** The runtime stops once every request was answered. */
export const stops = () => {
  if (sent === requests && Turn.free(turn)) {
    process.exit();
  }
};

// Rules

/** A run nobody interrupted never ends cancelled. */
export const interruptEndsOnlyItsRequest = () =>
  outcomes.every((outcome, index) => outcome !== "cancelled" || interrupted[index]);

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
