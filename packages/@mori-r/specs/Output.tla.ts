/**
 * What R cells print: text arrives over the process's stdout and stderr, and answers over
 * a third pipe, so an answer can overtake the text before it. `prelude.R` ends each
 * request's output with a mark on both streams, and the engine settles an answer only
 * once it read both.
 *
 * @covers packages/@mori-r/src/internal/prelude.R 653c92681ac3463d
 * @covers packages/@mori-r/src/internal/engine.ts#splitter f3735fc42bccd88e
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.pump 0c740cbb4ea004fd
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.settle 542b60eb369b3a9d
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.handleLine 73461be33402e10c
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.listen 4ac7cb9be2be4a30
 * @bounds Two requests, each of which prints at most once to each stream.
 * @omits How writes split into chunks, which the property in `Output.test.ts` covers.
 * @omits A worker that exits, whose streams end and count as marked.
 * @mutation ignoresMarks consoleIsWhole The engine settles an answer as it arrives.
 * @mutation marksOneStream consoleIsWhole The engine waits for the mark on stdout alone.
 * @mutation skipsMark deadlock The worker writes no mark behind a request that printed nothing.
 * @mutation sendsAhead outputStaysWithItsCell The engine sends the next request before it settled the last.
 * @finding background outputStaysWithItsCell A command a cell left running writes to the same pipe as the worker, so nothing tells its text from the text of the cell that runs by then.
 *
 * @module
 */

const variant = "none" as
  | "none"
  | "ignoresMarks"
  | "marksOneStream"
  | "skipsMark"
  | "sendsAhead"
  | "background";

type Stream = "stdout" | "stderr";
interface Item {
  readonly kind: "text" | "mark";
  readonly id: number;
}

interface Pipes {
  readonly stdout: ReadonlyArray<Item>;
  readonly stderr: ReadonlyArray<Item>;
}

const requests = 2;

let sent = 0;
/** The request the worker evaluates, or 0. */
let working = 0;
let pipes: Pipes = { stdout: [], stderr: [] };
/** Texts the worker wrote for the request it evaluates or evaluated last. */
let printed = { stdout: false, stderr: false };

/** The request in flight in the engine, or 0. */
let inflight = 0;
let answer = 0;
let marks = { stdout: 0, stderr: 0 };
/** Texts the engine read for the request in flight. */
let read = { stdout: false, stderr: false };
let misplaced = false;
let torn = false;

const write = (stream: Stream, item: Item): Pipes =>
  stream === "stdout"
    ? { stdout: [...pipes.stdout, item], stderr: pipes.stderr }
    : { stdout: pipes.stdout, stderr: [...pipes.stderr, item] };

/** `pump` */
export const send = () => {
  if (sent === requests || working !== 0) {
    return;
  }
  if (inflight !== 0 && (variant !== "sendsAhead" || answer === 0)) {
    return;
  }
  if (inflight !== 0) {
    answer = 0;
  }
  sent += 1;
  inflight = sent;
  working = sent;
  printed = { stdout: false, stderr: false };
  read = { stdout: false, stderr: false };
};

/** The worker prints, or a command that an earlier cell left running does. */
export const print = (stream: Stream) => {
  if (working === 0 || printed[stream]) {
    return;
  }
  const id = variant === "background" ? 1 : working;

  pipes = write(stream, { kind: "text", id });
  printed = { ...printed, [stream]: true };
};

/**
 * `.mori_reply`
 *
 * @fair
 */
export const reply = () => {
  if (working === 0 || answer !== 0) {
    return;
  }
  const mark: Item = { kind: "mark", id: working };
  const silent = variant === "skipsMark" && !printed.stdout;

  pipes = {
    stdout: silent ? pipes.stdout : [...pipes.stdout, mark],
    stderr: [...pipes.stderr, mark],
  };
  answer = working;
  working = 0;
};

/**
 * `listen`
 *
 * @fair
 */
export const reads = (stream: Stream) => {
  const item = pipes[stream][0];

  if (item === undefined) {
    return;
  }
  pipes =
    stream === "stdout"
      ? { stdout: pipes.stdout.slice(1), stderr: pipes.stderr }
      : { stdout: pipes.stdout, stderr: pipes.stderr.slice(1) };
  if (item.kind === "mark") {
    marks = { ...marks, [stream]: item.id };
  } else if (inflight !== 0) {
    if (item.id !== inflight) {
      misplaced = true;
    }
    read = { ...read, [stream]: true };
  }
};

/**
 * `settle`
 *
 * @fair
 */
export const settle = () => {
  if (answer === 0) {
    return;
  }
  if (variant !== "ignoresMarks") {
    if (marks.stdout < answer) {
      return;
    }
    if (variant !== "marksOneStream" && marks.stderr < answer) {
      return;
    }
  }
  if (printed.stdout !== read.stdout || printed.stderr !== read.stderr) {
    torn = true;
  }
  answer = 0;
  inflight = 0;
};

export const stops = () => {
  if (sent === requests && inflight === 0) {
    process.exit();
  }
};

// Rules

/** Text shows in the console of the cell that printed it. */
export const outputStaysWithItsCell = () => !misplaced;

/** A cell's console holds all it printed once the cell completed. */
export const consoleIsWhole = () => !torn;
