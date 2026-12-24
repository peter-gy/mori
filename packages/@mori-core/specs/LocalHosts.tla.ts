/**
 * Who receives a host's token in @mori/core's LocalHosts: requests to a host that
 * publishes its record, stops or crashes, while another program takes over its address,
 * claims it with a record of its own, or gets its process id.
 *
 * Every request of every session goes through the same steps, whether it reads, changes
 * something, or connects a stream again. It takes the last scan while that is recent, or
 * waits for the next one, lists the records' files, and asks the shipped `judge` of
 * `internal/standing.ts`. Then it connects. The host can change between any two steps.
 *
 * @covers packages/@mori-core/src/internal/standing.ts 3bc9dca238038a63
 * @covers packages/@mori-core/src/LocalHosts.ts#runs 34cd0699b3d1f15b
 * @covers packages/@mori-core/src/LocalHosts.ts#versionOf bbae37c97a935d94
 * @covers packages/@mori-core/src/LocalHosts.ts#make.listing 218bf94da83f21d1
 * @covers packages/@mori-core/src/LocalHosts.ts#make.look b1bcfcf1240af800
 * @covers packages/@mori-core/src/LocalHosts.ts#make.scan d5f9ed2a80d2f23d
 * @covers packages/@mori-core/src/LocalHosts.ts#make.standing 902e910e65e39978
 * @covers packages/@mori-core/src/LocalHosts.ts#make.reach 3aa2ec354b1d3041
 * @bounds two requests, one host that starts and ends once, one rival record, one process
 *   that gets the host's id
 * @omits the bound on how often a request scans again, since a request past it is refused
 * @omits records that do not scan, which refuse the request
 * @omits a host someone named by its URL and token, or that this program started, whose
 *   address no record vouches for
 * @mutation ignoresRecord goneHostGetsNothing a host whose record is gone is gone
 * @mutation ignoresProcess goneHostGetsNothing a host whose process ended is gone
 * @mutation keepsScan reusedIdIsNoticed a scan's check of the start times holds for a second
 * @mutation ignoresNewRecords rivalsGetNothing a record the scan never saw asks for another
 * @mutation ignoresRivals rivalsGetNothing a claim of another running host is contested
 * @mutation neverLooksAgain runningHostIsReached a host that started since the scan is found
 * @mutation scansBeside oneScanAtATime a request joins the scan under way
 * @finding stopsMeanwhile goneHostGetsNothing a host that stops after the check and before
 *   the connection can lose its token to the next program at its address. A host cannot
 *   prove itself before a request carries the token
 * @finding reusedSoon reusedIdIsNoticed a host that crashes can lose its token when another
 *   process gets its id and its port before the last scan is a second old, or while a
 *   request that took that scan lists the files. Checking the start time runs `ps`, which
 *   costs more than most requests
 * @module
 */
import * as Standing from "../src/internal/standing.ts";

const variant = "none" as
  | "none"
  | "ignoresRecord"
  | "ignoresProcess"
  | "keepsScan"
  | "ignoresNewRecords"
  | "ignoresRivals"
  | "neverLooksAgain"
  | "scansBeside"
  | "stopsMeanwhile"
  | "reusedSoon";

type Request = "q1" | "q2";
type Step = "idle" | "asked" | "waiting" | "looked" | "vouched" | "sent" | "refused";

const requests: ReadonlyArray<Request> = ["q1", "q2"];
const url = "address";
const host: Standing.Claim = { file: "host", url, pid: 1 };
const rival: Standing.Claim = { file: "rival", url, pid: 2 };

// The host's record and process, the rival's record, and who has the host's process id.
let started = false;
let recorded = false;
let running = false;
let claimed = false;
let reused = false;

// The last scan, whether it is under a second old, and the scan under way.
let latest: Standing.Scan<Standing.Claim> = { files: [], claims: [] };
let recent = false;
let scanning: ReadonlyArray<string> | null = null;
/** How many scans run now. */
let scans = 0;

const step = { q1: "idle" as Step, q2: "idle" as Step };
/** Whether the host stood, with no rival, at each moment since the request arrived. */
const stood = { q1: false, q2: false };
/** Whether the scan a request took was over a second old by then. */
const stale = { q1: false, q2: false };

// Observations for the rules.
let leaked: "no" | "gone" | "reused" | "rival" = "no";
let missed = false;

const listed = () => [
  ...(recorded ? [host.file] : []),
  ...(claimed ? [rival.file] : []),
];
const runs = (pid: number) =>
  variant === "ignoresProcess" || (pid === host.pid ? running || reused : claimed);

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
export const unpublish = () => {
  if (!recorded || !running) {
    return;
  }
  recorded = false;
  unsettle();
};

// The process ends, and a crash leaves the record.
export const end = () => {
  if (!running) {
    return;
  }
  running = false;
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

// A second passes since the last scan.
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
  stale[request] = !recent && variant === "keepsScan" && latest.claims.length > 0;
  step[request] = recent || stale[request] ? "asked" : "waiting";
};

// look(): one scan runs at a time, for every request that waits.
export const look = () => {
  if (!requests.some((request) => step[request] === "waiting")) {
    return;
  }
  if (scanning !== null && (variant !== "scansBeside" || scans > 1)) {
    return;
  }
  scans += 1;
  scanning = listed();
};

// The scan checks each file's process and its start time.
export const found = () => {
  if (scanning === null) {
    return;
  }
  const files = scanning;
  latest = {
    files,
    claims: [
      ...(files.includes(host.file) && recorded && running ? [host] : []),
      ...(files.includes(rival.file) ? [rival] : []),
    ],
  };
  scanning = null;
  scans -= 1;
  recent = true;
  for (const request of requests) {
    if (step[request] === "waiting") {
      step[request] = "looked";
    }
  }
};

// standing(): lists the files and judges the host's claim, in one step before it connects.
export const judge = (request: Request) => {
  if (step[request] !== "asked" && step[request] !== "looked") {
    return;
  }
  const now = listed();
  const unseen = now.some((file) => !latest.files.includes(file));
  if (unseen && variant === "neverLooksAgain") {
    missed = missed || stood[request];
    step[request] = "refused";
    return;
  }
  if (unseen && variant !== "ignoresNewRecords") {
    step[request] = "waiting";
    return;
  }
  const mine = latest.claims.find(({ file }) => file === host.file);
  const files =
    variant === "ignoresRecord"
      ? latest.files
      : now.filter((file) => latest.files.includes(file));
  const scan =
    variant === "ignoresRivals" ? { ...latest, claims: mine ? [mine] : [] } : latest;
  if (mine === undefined || Standing.judge(scan, mine, files, runs) !== "stands") {
    missed = missed || stood[request];
    step[request] = "refused";
    return;
  }
  step[request] = "vouched";
  if (claimed) {
    leaked = "rival";
  } else if (!recorded || (!running && !reused)) {
    leaked = "gone";
  } else if (!running && (stale[request] || variant === "reusedSoon")) {
    leaked = "reused";
  }
};

export const connect = (request: Request) => {
  if (step[request] !== "vouched") {
    return;
  }
  step[request] = "sent";
  if (variant === "stopsMeanwhile" && !recorded) {
    leaked = "gone";
  }
};

// Rules

/** From the moment a host's record or process is gone, no request carries its token. */
export const goneHostGetsNothing = () => leaked !== "gone";

/** No request takes a scan so old that another process may have a crashed host's id. */
export const reusedIdIsNoticed = () => leaked !== "reused";

/** While two running hosts claim an address, neither receives a token. */
export const rivalsGetNothing = () => leaked !== "rival";

/** A host that stood since the request arrived is reached, also one that just started. */
export const runningHostIsReached = () => !missed;

/** The records are scanned once at a time, however many requests wait. */
export const oneScanAtATime = () => scans <= 1;

export const stops = () => {
  if (
    requests.every((request) => step[request] === "sent" || step[request] === "refused")
  ) {
    process.exit();
  }
};
