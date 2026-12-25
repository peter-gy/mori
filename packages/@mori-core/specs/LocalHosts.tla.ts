/**
 * Who receives a host's token in @mori/core's LocalHosts: requests to a host that
 * publishes its record, stops or crashes, while another program takes over its address,
 * claims it with a record of its own, or gets its process id. `Discovery.tla.ts` models how
 * the record is kept.
 *
 * Every request of every session goes through the same steps, whether it reads, changes
 * something, or connects a stream again. It lists the records, and when the start time of
 * a process that claims its address was not checked within a second, it waits for `ps` and
 * lists them again. The verdict is the shipped `judge` of `internal/standing.ts`, and
 * falls in one step with the listing it is based on. Then the request connects. The host
 * can change between any two steps.
 *
 * A look lists every host, as an agent does every two seconds to close the streams of
 * hosts that are gone. It waits for one `ps` about all the processes whose check is due,
 * so the check of a host that was not due can grow old while the look waits for others.
 *
 * @covers packages/@mori-core/src/internal/standing.ts d7bcd2578b3e59d3
 * @covers packages/@mori-core/src/internal/processes.ts 5e0fb4a54c727011
 * @covers packages/@mori-core/src/LocalHosts.ts#make.listing 608486850f5c5c1b
 * @covers packages/@mori-core/src/LocalHosts.ts#make.stateOf 9c9e3c6ad938097b
 * @covers packages/@mori-core/src/LocalHosts.ts#make.check 7a71e4c2ed2af875
 * @covers packages/@mori-core/src/LocalHosts.ts#make.standing 6346026eecf23b48
 * @covers packages/@mori-core/src/LocalHosts.ts#make.reach e6b0f23dd25c208a
 * @covers packages/@mori-core/src/LocalHosts.ts#make.list 7706810220daa605
 * @bounds two requests, one look, one host that starts and ends once, one rival that claims its
 *   address and stays, one process that gets the host's id
 * @omits the bound on how often a request checks again, since a request past it is refused
 * @omits a check that fails for a process that claims the address, which refuses the request
 * @omits a look that lists a host whose process id another process has since, which costs
 *   nothing, since each request to that host is judged on its own
 * @omits a host someone named by its URL and token, or that this program started, whose
 *   address no record vouches for
 * @mutation ignoresRecord goneHostGetsNothing a host whose record is gone is gone
 * @mutation ignoresProcess goneHostGetsNothing a host whose process ended is gone
 * @mutation listsOnce goneHostGetsNothing a request lists the records again after a check
 * @mutation keepsCheck reusedIdIsNoticed a check of a start time holds for a second
 * @mutation ignoresRivals rivalsGetNothing another running host that claims the address
 *   contests it
 * @mutation asksForAll runningHostIsReached only records that claim the address take part
 * @mutation checksBeside oneCheckAtATime a request joins the check of a process under way
 * @mutation forgetsMeanwhile runningHostIsListed a check that runs out while a look
 *   waits for others does not rule its process out
 * @mutation listsEnded endedHostIsNotListed a look leaves out a process that ended while it
 *   waited
 * @finding stopsMeanwhile goneHostGetsNothing a host that stops after the verdict and
 *   before the connection can lose its token to the next program at its address. A host
 *   cannot prove itself before a request carries the token
 * @finding reusedSoon reusedIdIsNoticed a host that crashes within a second of a check can
 *   lose its token when another process gets its id and its port in that second. Checking
 *   the start time runs `ps`, which costs more than most requests
 * @module
 */
import * as Standing from "../src/internal/standing.ts";

const variant = "none" as
  | "none"
  | "ignoresRecord"
  | "ignoresProcess"
  | "listsOnce"
  | "keepsCheck"
  | "ignoresRivals"
  | "asksForAll"
  | "checksBeside"
  | "forgetsMeanwhile"
  | "listsEnded"
  | "stopsMeanwhile"
  | "reusedSoon";

type Request = "q1" | "q2";
type Step = "idle" | "asked" | "checking" | "vouched" | "sent" | "refused";

const requests: ReadonlyArray<Request> = ["q1", "q2"];

// The host's record and process, the rival's record, and who has the host's process id.
let started = false;
let recorded = false;
let running = false;
let claimed = false;
let reused = false;
// The last check of the start time behind the host's process id: what it said, and whether
// that is under a second old. And how many checks run now.
let checked: "never" | "runs" | "gone" = "never";
let recent = false;
let checks = 0;

const step = { q1: "idle" as Step, q2: "idle" as Step };
/** Whether the host stood, with no rival, at every moment since the request arrived. */
const stood = { q1: false, q2: false };
/** Whether the record stood when the request last listed them before a check. */
const saw = { q1: false, q2: false };

// The look: whether it waits for the host's own check, whether the host was among the
// records it began with, and whether the host stood at every moment since then.
let look: "idle" | "waiting" | "done" = "idle";
let lookAsks = false;
let lookHolds = false;
let lookStood = false;
let leftOut = false;
let listedEnded = false;

// What happened to the token, for the rules.
let sentWhenGone = false;
let sentWithRival = false;
let sentToReused = false;
let missed = false;

/** The host stopped standing, or an address two hosts claim. */
const unsettle = () => {
  stood.q1 = false;
  stood.q2 = false;
};

// Discovery.publish(): the record appears whole once the host serves.
export const publish = () => {
  if (started) {
    return;
  }
  started = true;
  running = true;
  recorded = true;
};

// A host that stops removes its record before it closes its port.
export const withdraw = () => {
  if (!recorded || !running) {
    return;
  }
  recorded = false;
  lookStood = false;
  unsettle();
};

// The process ends, and a crash leaves the record.
export const end = () => {
  if (!running) {
    return;
  }
  running = false;
  lookStood = false;
  unsettle();
};

export const reuse = () => {
  if (!started || running || reused) {
    return;
  }
  reused = true;
};

export const claim = () => {
  if (claimed || !started) {
    return;
  }
  claimed = true;
  unsettle();
};

// A second passes since the last check.
export const age = () => {
  if (!recent) {
    return;
  }
  recent = false;
};

export const ask = (request: Request) => {
  if (step[request] !== "idle") {
    return;
  }
  stood[request] = recorded && running && !claimed;
  saw[request] = recorded;
  step[request] = "asked";
};

/** stateOf(): what a request knows of the host's process without waiting. */
const processNow = (): Standing.Claim["process"] => {
  if (!running && !reused) {
    return "gone";
  }
  if (checked === "never" || (!recent && variant !== "keepsCheck")) {
    return "unknown";
  }
  return checked;
};

/** The records that take part in a verdict, with what is known of their processes. */
const claims = (request: Request): ReadonlyArray<Standing.Claim> => {
  const listed =
    variant === "ignoresRecord" || (variant === "listsOnce" && saw[request])
      ? started
      : recorded;
  const own: ReadonlyArray<Standing.Claim> = listed
    ? [{ mine: true, process: variant === "ignoresProcess" ? "runs" : processNow() }]
    : [];
  const rival: ReadonlyArray<Standing.Claim> =
    claimed && variant !== "ignoresRivals" ? [{ mine: false, process: "runs" }] : [];
  // A record of another address, about whose process the system does not answer.
  const other: ReadonlyArray<Standing.Claim> =
    variant === "asksForAll" ? [{ mine: false, process: "unknown" }] : [];

  return [...own, ...rival, ...other];
};

// check(): the request waits for `ps`, or for the check under way.
export const check = (request: Request) => {
  if (step[request] !== "asked" || Standing.judge(claims(request)) !== "unknown") {
    return;
  }
  // Another check says nothing new about a process that was just checked.
  if (recent) {
    missed = missed || stood[request];
    step[request] = "refused";
    return;
  }
  saw[request] = recorded;
  step[request] = "checking";
  if (checks === 0 || variant === "checksBeside") {
    checks += 1;
  }
};

export const answered = () => {
  if (checks === 0) {
    return;
  }
  checks = 0;
  checked = running ? "runs" : "gone";
  recent = true;
  lookAsks = false;
  for (const request of requests) {
    if (step[request] === "checking") {
      step[request] = "asked";
    }
  }
};

// list(): lists the records, and asks `ps` about every process whose check is due. That can
// be another host's alone.
export const looks = () => {
  if (look !== "idle") {
    return;
  }
  const known = recorded ? processNow() : "gone";
  look = "waiting";
  lookStood = recorded && running;
  lookHolds = known !== "gone";
  lookAsks = known === "unknown";
  if (lookAsks && (checks === 0 || variant === "checksBeside")) {
    checks += 1;
  }
};

// list(): `ps` has answered, however long it took.
export const lists = () => {
  if (look !== "waiting" || lookAsks) {
    return;
  }
  const now = processNow();
  const isListed =
    lookHolds &&
    (variant === "listsEnded" ||
      (variant === "forgetsMeanwhile" ? now === "runs" : now !== "gone"));
  leftOut = lookStood && !isListed;
  listedEnded = isListed && !running && !reused;
  look = "done";
  lookStood = false;
  lookHolds = false;
};

// standing(): lists the records and judges them in one step.
export const decide = (request: Request) => {
  if (step[request] !== "asked") {
    return;
  }
  const verdict = Standing.judge(claims(request));

  if (verdict === "unknown") {
    return;
  }
  if (verdict !== "stands") {
    missed = missed || stood[request];
    saw[request] = false;
    step[request] = "refused";
    return;
  }
  step[request] = "vouched";
  saw[request] = false;
  if (!recorded || (!running && !reused)) {
    sentWhenGone = true;
  } else if (!running && (!recent || variant === "reusedSoon")) {
    sentToReused = true;
  }
  if (claimed) {
    sentWithRival = true;
  }
};

export const connect = (request: Request) => {
  if (step[request] !== "vouched") {
    return;
  }
  step[request] = "sent";
  if (!recorded && variant === "stopsMeanwhile") {
    sentWhenGone = true;
  }
};

// Rules

/** From the moment a host's record or process is gone, no request is given its token. */
export const goneHostGetsNothing = () => !sentWhenGone;

/** No request trusts a check so old that another process may have the host's id since. */
export const reusedIdIsNoticed = () => !sentToReused;

/** While two running hosts claim an address, neither receives a token. */
export const rivalsGetNothing = () => !sentWithRival;

/** A host that stood since the request arrived is reached, whatever other records say. */
export const runningHostIsReached = () => !missed;

/** A host that stood since a look began is listed, however long the look waited. */
export const runningHostIsListed = () => !leftOut;

/** A look lists no host whose process has ended by the time it answers. */
export const endedHostIsNotListed = () => !listedEnded;

/** One check of a process runs at a time, however many requests wait for it. */
export const oneCheckAtATime = () => checks <= 1;

export const stops = () => {
  if (
    requests.every((request) => step[request] === "sent" || step[request] === "refused")
  ) {
    process.exit();
  }
};
