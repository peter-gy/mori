/**
 * How a wait for a run ends: `NotebookSession.settled`.
 *
 * A client asks the host for a run and waits for it to complete on the session's
 * stream. The reply travels beside the stream, so it can overtake the run's events or
 * come long after them. The run completes and later leaves the host, or is lost with
 * the process that had it, and the stream drops, resumes or starts over meanwhile. When
 * nothing on the stream explains a missing run, the session asks the host for it. The
 * decision that the run is lost is the shipped code.
 *
 * @covers packages/@mori-clients/src/internal/lost.ts e2d39b4e98005a44
 * @covers packages/@mori-clients/src/Session.ts#NotebookSession.constructor 8a07fae9ed45c012
 * @covers packages/@mori-clients/src/Session.ts#NotebookSession.settled 4ae8e8c7e1f1eabb
 * @covers packages/@mori-clients/src/Session.ts#NotebookSession.dropped 8c72026d11613096
 * @covers packages/@mori-clients/src/Session.ts#NotebookSession.#ask 0d6b5e004452aa4a
 * @bounds one run, one restart, one dropped connection
 * @omits The caller's timeout, which ends a wait for a run that never completes.
 * @omits How soon a wait ends. A removal the stream showed ends it at once, which Session.test.ts checks, and without it the question would a second later.
 * @omits The rest of the notebook, which `SessionStream` covers.
 * @mutation trustsAnyReady lostRunsAreGone A resync that predates the run would count as proof that it is gone.
 * @mutation waitsForTheRunOnly waitEnds A wait for a run the host dropped would go on.
 * @mutation asksNobody waitEnds A run that came and went before the client followed its host would be waited for.
 * @mutation asksTooSoon waitEnds The host would be asked before the stream is complete, and the run could leave between its answer and the snapshot.
 * @module
 */
import * as Lost from "../src/internal/lost.ts";

const variant = "none" as
  | "none"
  | "trustsAnyReady"
  | "waitsForTheRunOnly"
  | "asksNobody"
  | "asksTooSoon";

type Run = "none" | "queued" | "completed";
type Frame = "queued" | "completed" | "removed" | "reset" | "ready";

// The host's process and the run it holds.
let restarted = false;
let run: Run = "none";
let released = false;

// The connection, and the frames on their way.
let link: "closed" | "asked" | "open" = "closed";
let wire: ReadonlyArray<Frame> = [];
let drops = 0;

// The client: whether the process it holds a cursor of is the restarted one, the run
// shown before a reset and since, and what the stream told.
let followed: boolean | null = null;
let shown: Run = "none";
let held: Run = "none";
let resyncing = false;
let ledger = Lost.empty;

// The reply, then the wait with the number of connections requested when it began.
let wait: "idle" | "replied" | "unanswered" | "waiting" | "completed" | "lost" = "idle";
let asked = 0;
// What the host said of the run on a stream of that run alone.
let question: "unasked" | "kept" | "gone" | "answered" = "unasked";

const send = (frame: Frame) => {
  if (link === "open") {
    wire = [...wire, frame];
  }
};

/** The host accepts the run, publishes it, and answers. */
export const accept = () => {
  if (wait !== "idle") {
    return;
  }
  run = "queued";
  wait = "replied";
  send("queued");
};

/** @fair The host works on what it accepted. */
export const complete = () => {
  if (run !== "queued") {
    return;
  }
  run = "completed";
  send("completed");
};

/** A later run of the cell takes the completed one's place, however soon. */
export const release = () => {
  if (run !== "completed") {
    return;
  }
  run = "none";
  released = true;
  send("removed");
};

const disconnect = () => {
  link = "closed";
  wire = [];
};

export const drop = () => {
  if (drops === 1 || link === "closed") {
    return;
  }
  drops = 1;
  disconnect();
};

/** The process exits, with its run and any reply it had not finished sending. */
export const restart = () => {
  if (restarted) {
    return;
  }
  restarted = true;
  run = "none";
  released = false;
  wait = wait === "replied" ? "unanswered" : wait;
  disconnect();
};

/** @fair The client asks again for as long as the session is open. */
export const connect = () => {
  if (link !== "closed") {
    return;
  }
  link = "asked";
  ledger = Lost.request(ledger);
};

/**
 * The host sends what the client missed, or, for the cursor of another process,
 * `reset` and a snapshot.
 *
 * @fair The host answers a request that reaches it.
 */
export const open = () => {
  if (link !== "asked") {
    return;
  }
  link = "open";
  const resumes = followed === restarted;
  const records: ReadonlyArray<Frame> =
    run !== "none" ? [run] : resumes && released ? ["removed"] : [];
  wire = resumes ? [...records, "ready"] : ["reset", ...records, "ready"];
};

/** waitFor(): looks at the state when the wait begins and after every event. */
const judge = () => {
  if (wait !== "waiting") {
    return;
  }
  const visible = resyncing ? held : shown;
  if (visible === "completed") {
    wait = "completed";
  } else if (
    variant !== "waitsForTheRunOnly" &&
    visible === "none" &&
    Lost.lost(ledger, "r1", asked)
  ) {
    wait = "lost";
  }
};

/** @fair The caller awaits its request. */
export const receive = () => {
  if (wait !== "replied") {
    return;
  }
  wait = "waiting";
  asked = variant === "trustsAnyReady" ? ledger.requested - 1 : ledger.requested;
  judge();
};

/** @fair A connection that holds delivers what was sent. */
export const deliver = () => {
  const frame = wire[0];
  if (frame === undefined) {
    return;
  }
  wire = wire.slice(1);
  switch (frame) {
    case "queued":
    case "completed":
      shown = frame;
      break;
    case "removed":
      shown = "none";
      ledger = Lost.drop(ledger, ["r1"]);
      break;
    case "reset":
      held = resyncing ? held : shown;
      resyncing = true;
      shown = "none";
      break;
    case "ready": {
      const before = resyncing ? held : shown;
      resyncing = false;
      followed = restarted;
      ledger = Lost.complete(
        ledger,
        before === "none" ? [] : ["r1"],
        shown === "none" ? [] : ["r1"],
      );
      break;
    }
  }
  judge();
};

/**
 * #ask(): the host's answer, as of when it opens the stream of the run.
 *
 * @fair The session asks once it heard nothing for a second.
 */
export const ask = () => {
  const live = link === "open" && ledger.complete === ledger.requested && !resyncing;
  if (
    wait !== "waiting" ||
    question !== "unasked" ||
    (!live && variant !== "asksTooSoon") ||
    variant === "asksNobody"
  ) {
    return;
  }
  question = run === "none" ? "gone" : "kept";
};

/** @fair The answer arrives, on a connection the stream makes again when it breaks. */
export const hear = () => {
  if (question !== "kept" && question !== "gone") {
    return;
  }
  if (question === "gone") {
    ledger = Lost.drop(ledger, ["r1"]);
  }
  question = "answered";
  judge();
};

// Rules

/** A run is called lost only when the host does not keep it. */
export const lostRunsAreGone = () => wait !== "lost" || run === "none";

const ended = () => wait === "completed" || wait === "lost";
const over = () => ended() || wait === "unanswered";

/**
 * Every wait ends, whatever became of the run and the host.
 *
 * @leadsTo ended
 */
export const waitEnds = () => wait === "waiting";

export const stops = () => {
  const heard = question === "answered" || variant === "asksNobody";
  if (over() || (link === "open" && wire.length === 0 && wait === "waiting" && heard)) {
    process.exit();
  }
};
