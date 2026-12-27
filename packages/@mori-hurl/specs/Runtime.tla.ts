/**
 * One Hurl runtime: its start waits for a binary, its cells are processes that share a
 * cookie jar, and a cancel or a stop may end a process at any moment.
 *
 * @covers packages/@mori-hurl/src/internal/session.ts#open.launch 4c09436fc312e192
 * @covers packages/@mori-core/src/internal/cells.ts#stoppable 22a5823b057785ec
 * @covers packages/@mori-core/src/internal/cells.ts#end e7d0b8398bfc7742
 * @covers packages/@mori-core/src/internal/cells.ts#launch 047c63443bc25ff9
 * @covers packages/@mori-hurl/src/internal/guard.ts 2227c7cc25c9314b
 * @covers packages/@mori-hurl/src/Hurl.ts#execute fed42a6871fc90b8
 * @covers packages/@mori-hurl/src/Hurl.ts#version 4524868ef359fd8e
 * @covers packages/@mori-hurl/src/Hurl.ts#run c4270a972714f108
 * @bounds One runtime, two cell runs, one of which may be cancelled, one stop, and a host that is killed at any moment.
 * @omits What a process sends: a request that left before the process ended reached its server.
 * @omits What the run loop does besides, such as its reports, which `CellsRuntime` follows.
 * @omits The instant between the spawn of a process and the guard hearing of it, in which a kill leaves the process until its `max-time`.
 * @mutation unguarded killedLeavesNothing A guard outlives the host and ends what the runtime left.
 * @mutation blocksOnStart stopEnds A stop does not wait until the binary answered.
 * @mutation keepsStarting stoppedLeavesNothing A stop interrupts the launch, which would make a directory for a runtime that ended.
 * @mutation writesInPlace jarStaysWhole Hurl writes a jar of its own, which replaces the runtime's once whole.
 * @mutation closesEarly runsInItsDirectory The process belongs to the scope of the session, which ends it before it removes the directory.
 * @mutation bindsCancelled cancelledBindsNothing An execution that was interrupted answers nothing to bind.
 * @mutation keepsDirectory stoppedLeavesNothing A launch that was interrupted closes its scope, which removes the directory.
 *
 * @module
 */

const variant = "none" as
  | "none"
  | "unguarded"
  | "blocksOnStart"
  | "keepsStarting"
  | "writesInPlace"
  | "closesEarly"
  | "bindsCancelled"
  | "keepsDirectory";

let runtime: "none" | "starting" | "ready" | "ended" = "none";
let binary: "asked" | "hangs" | "answered" = "asked";
let directory = false;
/** Whether the fiber that starts the runtime goes on. */
let launching = false;
let stopping = false;
/** Whether the process that runs mori was killed. */
let dead = false;

let child: "none" | "requesting" | "writing" | "written" = "none";
let runs = 0;
let cancelling = false;
let jar: "whole" | "part" = "whole";
/** The jar that the process writes. */
let written: "whole" | "part" = "whole";
/** Whether the run reads what its process reported. */
let reading = false;
/** How the last run ended, and whether its captures were bound. */
let last: "none" | "succeeded" | "cancelled" = "none";
let bound = false;

/** `start` */
export const start = () => {
  if (dead) {
    return;
  }
  if (runtime === "none") {
    runtime = "starting";
    launching = true;
  }
};

export const hangs = () => {
  if (dead) {
    return;
  }
  if (launching && binary === "asked") {
    binary = "hangs";
  }
};

/**
 * `Hurl.version`
 *
 * @fair
 */
export const answers = () => {
  if (dead) {
    return;
  }
  if (!launching || binary !== "asked") {
    return;
  }
  binary = "answered";
  directory = true;
};

/**
 * `start` reports `Running`
 *
 * @fair
 */
export const running = () => {
  if (dead) {
    return;
  }
  if (runtime === "starting" && binary === "answered" && !stopping) {
    runtime = "ready";
    launching = false;
  }
};

/** `request`, which runs one process */
export const run = () => {
  if (dead) {
    return;
  }
  if (runtime !== "ready" || stopping || child !== "none" || reading || runs === 2) {
    return;
  }
  runs += 1;
  child = "requesting";
  last = "none";
  bound = false;
};

/** Hurl begins to write its jar. */
export const writes = () => {
  if (child !== "requesting") {
    return;
  }
  child = "writing";
  written = "part";
  if (variant === "writesInPlace") {
    jar = written;
  }
};

/** Hurl wrote its jar. */
export const wrote = () => {
  if (child !== "writing") {
    return;
  }
  child = "written";
  written = "whole";
  if (variant === "writesInPlace") {
    jar = written;
  }
};

/** The process ended, and its jar replaces the runtime's. */
export const ended = () => {
  if (dead) {
    return;
  }
  if (child !== "written") {
    return;
  }
  child = "none";
  jar = written;
  reading = true;
};

/** The run binds the captures. A cancel may still come too late for that. */
export const binds = () => {
  if (dead || !reading) {
    return;
  }
  reading = false;
  cancelling = false;
  bound = true;
  if (last !== "cancelled") {
    last = "succeeded";
  }
};

export const cancel = () => {
  if (dead) {
    return;
  }
  if (child !== "none" || reading) {
    cancelling = true;
  }
};

/**
 * `stoppable` interrupts the execution, whose scope ends the process
 *
 * @fair
 */
export const halted = () => {
  if (dead) {
    return;
  }
  if ((child === "none" && !reading) || (!cancelling && !stopping)) {
    return;
  }
  child = "none";
  reading = variant === "bindsCancelled" && reading;
  cancelling = false;
  last = "cancelled";
};

export const stop = () => {
  if (dead) {
    return;
  }
  if (runtime === "starting" || runtime === "ready") {
    stopping = true;
  }
};

/**
 * `end` interrupts the launch, and closes the scope of the session
 *
 * @fair
 */
export const close = () => {
  if (dead) {
    return;
  }
  if (!stopping || runtime === "ended") {
    return;
  }
  if (variant === "blocksOnStart" && runtime === "starting" && binary !== "answered") {
    return;
  }
  if (variant !== "closesEarly" && (child !== "none" || reading)) {
    return;
  }
  if (variant !== "keepsDirectory" || runtime !== "starting") {
    directory = false;
  }
  launching = variant === "keepsStarting" && launching;
  runtime = "ended";
};

export const rests = () => {
  if (dead || runtime === "ended" || (runtime === "ready" && runs === 2)) {
    process.exit();
  }
};

/** The host is killed. */
export const kill = () => {
  if (runtime !== "ended") {
    dead = true;
  }
};

/**
 * `guard.ts` sees its stdin close
 *
 * @fair
 */
export const cleans = () => {
  if (!dead || variant === "unguarded" || (child === "none" && !directory)) {
    return;
  }
  child = "none";
  directory = false;
};

// Rules

const clean = () => child === "none" && !directory;

/**
 * No process and no secret of a runtime outlives a killed host for long.
 *
 * @leadsTo clean
 */
export const killedLeavesNothing = () => dead && !clean();

const isEnded = () => dead || runtime === "ended";

/**
 * A stop ends the runtime, also while its binary hangs.
 *
 * @leadsTo isEnded
 */
export const stopEnds = () => stopping && !isEnded();

/** No process that was ended leaves part of a jar to later cells. */
export const jarStaysWhole = () => dead || child !== "none" || jar === "whole";

export const runsInItsDirectory = () => child === "none" || directory;

export const cancelledBindsNothing = () => last !== "cancelled" || !bound;

export const stoppedLeavesNothing = () => runtime !== "ended" || !directory;
