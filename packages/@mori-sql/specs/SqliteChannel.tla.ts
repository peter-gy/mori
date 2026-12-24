/**
 * The channel to a SQLite worker process: calls take turns, and ending the process is
 * the only way to stop a statement that runs in it.
 *
 * Two callers ask for a write each. A caller can go away, an interrupt can kill the
 * process at any moment, and the notebook can close with a call in the queue. The next
 * call starts a process from what the channel last heard of the database, as the session
 * of an in-memory database does.
 *
 * Each exported action is one step of `sqliteChannel.ts` or of the process. An answer
 * waits in the pipe until the channel reads it, also after the process was killed.
 *
 * @covers packages/@mori-sql/src/internal/sqliteChannel.ts#make 81156feab92e71a4
 * @bounds two calls, one interrupt, one process at a time
 * @omits the ids of the calls, a second guard behind the turn. Channels that stop their
 *   process with an abandoned call, whose processes hold nothing.
 * @mutation leavesTurn everyAnswerIsForItsCall an abandoned call keeps its turn until its answer came
 * @mutation sendsToDying onlyStoppedCallsFail a call waits until a killed process has closed
 * @mutation ignoresAbandoned answeredWritesStay the answer of an abandoned call updates the session's state
 * @mutation startsAfterEnd noProcessOutlivesItsNotebook a closed channel starts no process
 * @mutation missesClose deadlock a call fails once its process has closed
 * @module
 */
const variant = "none" as
  | "none"
  | "leavesTurn"
  | "sendsToDying"
  | "ignoresAbandoned"
  | "startsAfterEnd"
  | "missesClose";

type Call = "a" | "b";
type Stage = "unasked" | "queued" | "sent" | "answered" | "failed" | "left";

const stages: Record<Call, Stage> = { a: "unasked", b: "unasked" };
// Which callers went away before their call settled.
const gone: Record<Call, boolean> = { a: false, b: false };

let turn: Call | null = null;
let worker: "none" | "alive" | "dying" = "none";
// The writes the process holds, the call it works on, and the answer in the pipe.
let writes: ReadonlyArray<Call> = [];
let working: Call | null = null;
let pipe: Call | null = null;
// `committed` in SqliteBackend.ts: what a fresh process starts from.
let image: ReadonlyArray<Call> = [];
let ended = false;
let interrupts = 0;

let wrongAnswer = false;
let failedAlone = false;
// The writes whose answer reached the channel.
let heard: ReadonlyArray<Call> = [];
// Whether the call that has the turn was stopped with its process.
let stopped = false;

export const ask = (call: Call) => {
  if (stages[call] === "unasked") {
    stages[call] = "queued";
  }
};

const release = (call: Call, stage: "answered" | "failed") => {
  stages[call] = gone[call] ? "left" : stage;
  turn = null;
  stopped = false;
};

// `turn` hands the channel to one call, and `ready` finds or starts its process.
export const take = (call: Call) => {
  if (stages[call] !== "queued" || turn !== null) {
    return;
  }
  if (worker === "dying" && variant !== "sendsToDying") {
    return;
  }
  if (worker === "none") {
    if (ended && variant !== "startsAfterEnd") {
      turn = call;
      release(call, "failed");
      return;
    }
    worker = "alive";
    writes = [...image];
  }
  turn = call;
  stages[call] = "sent";
  // A killed process drops what it receives.
  if (worker === "alive") {
    working = call;
  }
};

export const work = () => {
  if (worker === "alive" && working !== null && pipe === null) {
    writes = [...writes, working];
    pipe = working;
    working = null;
  }
};

export const receive = () => {
  if (pipe === null) {
    return;
  }
  const answer = pipe;
  pipe = null;
  if (!gone[answer] || variant !== "ignoresAbandoned") {
    image = [...writes];
  }
  heard = [...heard, answer];
  if (turn !== null) {
    wrongAnswer = wrongAnswer || turn !== answer;
    release(turn, "answered");
  }
};

// The caller goes away. A call in the queue never runs, and one that was sent finishes.
export const abandon = (call: Call) => {
  if (gone[call] || (stages[call] !== "queued" && stages[call] !== "sent")) {
    return;
  }
  gone[call] = true;
  if (stages[call] === "queued") {
    stages[call] = "left";
  } else if (variant === "leavesTurn") {
    stages[call] = "left";
    turn = null;
  }
};

const kill = () => {
  if (worker === "alive") {
    worker = "dying";
    working = null;
    stopped = turn !== null;
  }
};

export const interrupt = () => {
  if (turn === null || interrupts === 1 || worker !== "alive") {
    return;
  }
  interrupts += 1;
  kill();
};

// The process has closed, and everything it wrote to the pipe was read before.
export const close = () => {
  if (worker !== "dying" || pipe !== null) {
    return;
  }
  worker = "none";
  writes = [];
  if (turn !== null && variant !== "missesClose") {
    failedAlone = failedAlone || !stopped;
    release(turn, "failed");
  }
};

export const end = () => {
  if (!ended) {
    ended = true;
    kill();
  }
};

export const everyAnswerIsForItsCall = () => !wrongAnswer;

export const onlyStoppedCallsFail = () => !failedAlone;

// What a caller could have learned about is there for the next one.
export const answeredWritesStay = () =>
  worker !== "alive" || heard.every((call) => writes.includes(call));

export const noProcessOutlivesItsNotebook = () => !ended || worker !== "alive";

const settled = () =>
  stages.a !== "queued" &&
  stages.a !== "sent" &&
  stages.b !== "queued" &&
  stages.b !== "sent";

// Nothing is left to do once every call settled. Each step happens a bounded number of
// times, so a check without a deadlock shows that every call does settle.
export const finish = () => {
  if (settled() && worker !== "dying") {
    process.exit();
  }
};
