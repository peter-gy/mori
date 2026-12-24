/**
 * The gateway's scans in @mori/gateway's Connections, and the token they decide about: a
 * change and two reads for a host that may stop, whose address another program then takes.
 *
 * The transitions are the shipped ones of `internal/scans.ts`. A scan starts, reads the
 * host's record at some moment, and finishes, and the host can stop between any two of
 * these. A request arrives, waits for the first scan that vouches for it, and is sent or
 * refused by what that scan read.
 *
 * @covers packages/@mori-gateway/src/internal/scans.ts 1374971b7bcab8e3
 * @covers packages/@mori-gateway/src/Connections.ts#look 51e020ee7cc4a14f
 * @covers packages/@mori-gateway/src/Connections.ts#vouching edae6ea819b77ce2
 * @bounds one change, two reads, one local host that stops once, one failed request
 * @omits a scan that fails, which finishes nothing, so the requests it is too old for start the next one
 * @omits managed and manual hosts, which keep their address and need no scan
 * @mutation joinsScan changeAfterStopIsRefused a change takes the scan under way
 * @mutation forgetsDoubt readAfterFailureIsRefused a scan under way when a request failed still vouches for reads
 * @mutation trustsOldScan lateReadIsRefused a read takes the last scan however old it is
 * @mutation startsOwn oneScanAtATime a request that needs the next scan starts it beside the one under way
 * @mutation waitsOnce deadlock a request waits for the scan under way and not for the next one
 * @finding stopsMeanwhile changeAfterStopIsRefused a host that stops after its record was read can lose the token to the next program at its address, because a host cannot prove itself before a request carries the token. The window lasts from the scan to the connection
 * @module
 */
import * as Scans from "../src/internal/scans.ts";

type Request = "change" | "first" | "second";
type Step = "idle" | "waiting" | "sent" | "refused";
/** What had happened to the host: a second or more ago is `long`. */
type Condition = "running" | "stopped" | "failed" | "long";

const variant = "none" as
  | "none"
  | "joinsScan"
  | "forgetsDoubt"
  | "trustsOldScan"
  | "startsOwn"
  | "waitsOnce"
  | "stopsMeanwhile";

const requests: ReadonlyArray<Request> = ["change", "first", "second"];

let scans = Scans.none;
let running = true;

// The scan under way: whether it read the records yet, and what it found.
let looking: "no" | "started" | "found" | "gone" = "no";
let beside = false;
// The last finished scan: whether it named the host, and whether it is under a second old.
let named = false;
let recent = false;

const step = { change: "idle" as Step, first: "idle" as Step, second: "idle" as Step };
const needs = { change: 0, first: 0, second: 0 };
let failed = false;

// Observations for the rules: the host's condition when each request arrived, and what
// carried the token to another program.
let stoppedLongAgo = false;
const arrived = {
  change: "running" as Condition,
  first: "running" as Condition,
  second: "running" as Condition,
};
let leaked: { use: "change" | "read"; when: Condition } | null = null;

export const stop = () => {
  if (!running) {
    return;
  }
  running = false;
};

// A second passes, so the last scan is no longer recent.
export const wait = () => {
  if (looking !== "no" || !recent) {
    return;
  }
  recent = false;
  stoppedLongAgo = !running;
};

const condition = (): Condition => {
  if (running) {
    return "running";
  }
  if (failed) {
    return "failed";
  }
  return stoppedLongAgo ? "long" : "stopped";
};

// resolve(): the request arrives and learns which scan it needs.
export const ask = (request: Request) => {
  if (step[request] !== "idle") {
    return;
  }
  const use = request === "change" ? "write" : "read";
  const fresh = recent || (variant === "trustsOldScan" && scans.finished > 0);
  needs[request] =
    variant === "joinsScan" && use === "write" && looking !== "no"
      ? scans.started
      : Scans.needed(scans, use, fresh);
  arrived[request] = condition();
  step[request] = "waiting";
};

const wanted = () =>
  requests.some(
    (request) => step[request] === "waiting" && scans.finished < needs[request],
  );

// look(): a waiting request that finds no scan under way starts one.
export const start = () => {
  if (!wanted() || (variant === "waitsOnce" && scans.finished > 0)) {
    return;
  }
  if (looking !== "no") {
    beside = beside || variant === "startsOwn";
    return;
  }
  scans = Scans.start(scans);
  looking = "started";
};

// discoverHosts(): the scan reads the record and checks its process.
export const read = () => {
  if (looking !== "started") {
    return;
  }
  looking = running ? "found" : "gone";
};

export const finish = () => {
  if (looking !== "found" && looking !== "gone") {
    return;
  }
  named = looking === "found";
  recent = true;
  looking = "no";
  scans = Scans.finish(scans);
};

// vouching(): a scan new enough finished, so the request is sent or refused.
export const answer = (request: Request) => {
  if (step[request] !== "waiting" || scans.finished < needs[request]) {
    return;
  }
  const when = arrived[request];
  arrived[request] = "running";
  needs[request] = 0;
  step[request] = named ? "sent" : "refused";
  if (named && !running && (when !== "running" || variant === "stopsMeanwhile")) {
    leaked = { use: request === "change" ? "change" : "read", when };
  }
};

// A request that was sent finds the host gone, and the gateway doubts its scans.
export const fail = () => {
  if (failed || running || !requests.some((request) => step[request] === "sent")) {
    return;
  }
  failed = true;
  if (variant === "forgetsDoubt") {
    recent = false;
  } else {
    scans = Scans.doubt(scans);
  }
};

// Rules

/** A change that arrives after its host stopped never carries the token to its address. */
export const changeAfterStopIsRefused = () => leaked?.use !== "change";

/** After a request to the host failed, no read carries the token to its address. */
export const readAfterFailureIsRefused = () =>
  leaked?.use !== "read" || leaked.when !== "failed";

/** A read that arrives a second after the host stopped never carries the token. */
export const lateReadIsRefused = () => leaked?.use !== "read" || leaked.when !== "long";

/** The gateway reads the records once at a time, however many requests wait. */
export const oneScanAtATime = () => !beside;

export const stops = () => {
  if (
    requests.every((request) => step[request] === "sent" || step[request] === "refused")
  ) {
    process.exit();
  }
};
