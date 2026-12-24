/**
 * One Hurl runtime: its start waits for a binary, its cells are processes that share a
 * cookie jar, and a cancel or a stop may end a process at any moment.
 *
 * @covers packages/@mori-hurl/src/internal/runtime.ts#make.request f6d9b8d2866b0ebe
 * @covers packages/@mori-hurl/src/internal/runtime.ts#make.close 3b153bd189e4f65b
 * @covers packages/@mori-hurl/src/internal/runtime.ts#make.giveUp 25db13d2e61968f5
 * @covers packages/@mori-hurl/src/internal/runtime.ts#make.backend c9ca72611f2a9aa6
 * @covers packages/@mori-hurl/src/Hurl.ts#execute 08f9a4dc1b860e42
 * @covers packages/@mori-hurl/src/Hurl.ts#version 4524868ef359fd8e
 * @covers packages/@mori-hurl/src/Hurl.ts#run 02bbcb20a7fa378b
 * @bounds One runtime, two cell runs, one of which may be cancelled, and one stop.
 * @omits What a process sends: a request that left before the process ended reached its server.
 * @omits Runner's bookkeeping: a halt waits until the process ended, as `Runner.halt` promises.
 * @mutation blocksOnStart stopEnds The notebook's next command waits until the binary answered.
 * @mutation writesInPlace jarStaysWhole Hurl writes the runtime's jar itself.
 * @mutation closesEarly runsInItsDirectory A stop removes the directory while a process runs.
 * @mutation bindsCancelled cancelledBindsNothing A cancelled run keeps what its process captured.
 * @mutation keepsDirectory stoppedLeavesNothing A stop during the start leaves the directory.
 *
 * @module
 */

const variant = "none" as
  | "none"
  | "blocksOnStart"
  | "writesInPlace"
  | "closesEarly"
  | "bindsCancelled"
  | "keepsDirectory";

let runtime: "none" | "starting" | "ready" | "ended" = "none";
let binary: "asked" | "hangs" | "answered" = "asked";
let directory = false;
let stopping = false;

let child: "none" | "requesting" | "writing" | "written" = "none";
let runs = 0;
let cancelling = false;
let jar: "whole" | "part" = "whole";
/** How the last run ended, and whether its captures were bound. */
let last: "none" | "succeeded" | "cancelled" = "none";
let bound = false;

/** `start` */
export const start = () => {
  if (runtime === "none") {
    runtime = "starting";
  }
};

export const hangs = () => {
  if (runtime === "starting" && binary === "asked") {
    binary = "hangs";
  }
};

/**
 * `Hurl.version`
 *
 * @fair
 */
export const answers = () => {
  if (runtime !== "starting" || binary !== "asked") {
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
  if (runtime === "starting" && binary === "answered" && !stopping) {
    runtime = "ready";
  }
};

/** `request`, which runs one process */
export const run = () => {
  if (runtime !== "ready" || stopping || child !== "none" || runs === 2) {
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
  if (variant === "writesInPlace") {
    jar = "part";
  }
};

/** Hurl wrote its jar. */
export const wrote = () => {
  if (child !== "writing") {
    return;
  }
  child = "written";
  if (variant === "writesInPlace") {
    jar = "whole";
  }
};

/** The process ended, its jar replaces the runtime's, and its captures are bound. */
export const ended = () => {
  if (child !== "written" || cancelling || stopping) {
    return;
  }
  child = "none";
  last = "succeeded";
  bound = true;
};

export const cancel = () => {
  if (child !== "none") {
    cancelling = true;
  }
};

/**
 * `Runner.halt` interrupts the run, whose scope ends the process
 *
 * @fair
 */
export const halted = () => {
  if (child === "none" || (!cancelling && !stopping)) {
    return;
  }
  bound = variant === "bindsCancelled" && child === "written";
  child = "none";
  cancelling = false;
  last = "cancelled";
};

export const stop = () => {
  if (runtime === "starting" || runtime === "ready") {
    stopping = true;
  }
};

/**
 * `stop` gives the start up, waits for the run, and closes
 *
 * @fair
 */
export const close = () => {
  if (!stopping || runtime === "ended") {
    return;
  }
  if (variant === "blocksOnStart" && runtime === "starting" && binary !== "answered") {
    return;
  }
  if (variant !== "closesEarly" && child !== "none") {
    return;
  }
  directory = variant === "keepsDirectory" && runtime === "starting" && directory;
  runtime = "ended";
};

export const rests = () => {
  if (runtime === "ended" || (runtime === "ready" && runs === 2)) {
    process.exit();
  }
};

// Rules

const isEnded = () => runtime === "ended";

/**
 * A stop ends the runtime, also while its binary hangs.
 *
 * @leadsTo isEnded
 */
export const stopEnds = () => stopping && !isEnded();

/** No process that was ended leaves part of a jar to later cells. */
export const jarStaysWhole = () => child !== "none" || jar === "whole";

export const runsInItsDirectory = () => child === "none" || directory;

export const cancelledBindsNothing = () => last !== "cancelled" || !bound;

export const stoppedLeavesNothing = () => runtime !== "ended" || !directory;
