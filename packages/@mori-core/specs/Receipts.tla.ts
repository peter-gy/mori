/**
 * A change or a creation one client sends until it knows the outcome, while another client
 * takes it back and the host stops.
 *
 * `Idempotency.execute` claims a key and hands the work to a worker in the host's scope in
 * one step, so a caller that leaves takes no work with it. Every request with the key
 * waits for the one reply. A failure frees the key, and a success keeps it until its
 * window ends, which is after the client forgot the key. A request that finds the key
 * claimed learns whether the change still stands.
 *
 * The client sends one change, based on the cell's content, and sends it again with the
 * same key when its answer is lost. Once it gave up, the person behind it may ask for the
 * change anew, which takes the kept key too, and which goes out with a fresh key when the
 * host says that the change is gone. Etags name content, so after the change was taken
 * back, its precondition holds again. A creation has no precondition: the notebook it made
 * is there until another client deletes it, and each piece of work makes another one.
 *
 * @covers packages/@mori-core/src/Idempotency.ts#make.execute 754852f8088c4ef6
 * @covers packages/@mori-core/src/Idempotency.ts#make.worker cc6031510b221bec
 * @covers packages/@mori-core/src/Host.ts#make.standing eb12620d0639f122
 * @covers packages/@mori-core/src/Host.ts#make.mutate 37d32f11a2a87f59
 * @covers packages/@mori-core/src/Host.ts#make.host.create 5afaca06d6d2f351
 * @covers packages/@mori-clients/src/Mutations.ts#make.mutate d31e5c51c27f0f80
 * @covers packages/@mori-core/src/Idempotency.ts#make.sweep d3d506b17c107acf
 * @covers packages/@mori-core/src/Idempotency.ts#make.settle 50760cc3ddee1600
 * @covers packages/@mori-core/src/Http.ts#security d6b4650583532965
 * @bounds one change or creation sent twice and asked for once more, one client that writes the cell once and puts it back twice, one stop
 * @omits a key reused with another body, one comparison of fingerprints that tests/Idempotency.test.ts covers
 * @mutation hidesSuperseded acceptedMeansMade the host marks a replayed answer whose change is gone, and the client asks again
 * @mutation forgetsCreations acceptedMeansMade the host looks whether the notebook a replayed creation made is still listed
 * @mutation leavesWithCaller workIsDoneOncePerKey the work and its receipt outlive a caller that disconnects
 * @mutation expiresEarly workIsDoneOncePerKey the receipt outlives the client's use of the key
 * @mutation keepsFailures refusalsAreFresh a failure frees its key at once
 * @mutation strandsLate nobodyWaitsForAStoppedHost a request that arrives as the host stops is interrupted
 * @mutation strandsWaiting nobodyWaitsForAStoppedHost stopping the host interrupts everyone who waits
 * @module
 */
const variant = "none" as
  | "none"
  | "hidesSuperseded"
  | "forgetsCreations"
  | "leavesWithCaller"
  | "expiresEarly"
  | "keepsFailures"
  | "strandsLate"
  | "strandsWaiting";

/** The first request, its automatic retry, and the person asking for the change anew. */
type Call = "first" | "retry" | "anew";
type Outcome = "unsent" | "waiting" | "lost" | "accepted" | "refused" | "stopped";

const calls: ReadonlyArray<Call> = ["first", "retry", "anew"];

/** What the client asks for. */
let kind: "edit" | "create" = "edit";
// Of a creation, `base` means that no notebook of it is there and `changed` that one is.
// `theirs` is what another client wrote before the change arrived.
let content: "base" | "changed" | "theirs" = "base";
let receipt: "none" | "running" | "done" | "failed" = "none";
let host: "serving" | "stopped" = "serving";
const outcome = new Map<Call, Outcome>([
  ["first", "unsent"],
  ["retry", "unsent"],
  ["anew", "unsent"],
]);
// The call whose request claimed the key. Every other one replays its answer.
let claimer: Call | "none" = "none";
let interfered = false;
let takenBack = 0;
// Whether the client's window for the key ended, after which it never sends it again.
let forgot = false;

// Observations for the rules.
let made = 0;
let acceptedUnmade = false;
let refusedUnread = false;
// The calls that waited while the change stood, and those that waited while the content
// was not the one the change is based on, which is what a refusal says.
const stood = new Set<Call>();
const moved = new Set<Call>();

// Notes what every call that waits could have seen, after each change of the content.
const witness = () => {
  for (const call of calls) {
    if (outcome.get(call) !== "waiting") {
      continue;
    }
    if (content === "changed") {
      stood.add(call);
    }
    if (content !== "base") {
      moved.add(call);
    }
  }
};

const accept = (call: Call) => {
  acceptedUnmade = acceptedUnmade || (call === "anew" && !stood.has(call));
  outcome.set(call, "accepted");
};

const refuse = (call: Call) => {
  refusedUnread = refusedUnread || !moved.has(call);
  outcome.set(call, "refused");
};

const before = (call: Call) =>
  call === "first" || outcome.get(call === "retry" ? "first" : "retry") === "lost";

// The person asks for a new notebook in place of an edit.
export const askForANotebook = () => {
  if (kind === "create" || outcome.get("first") !== "unsent" || content !== "base") {
    return;
  }
  kind = "create";
};

// Mutations.mutate and Idempotency.execute: the key is claimed or found in one step.
export const send = (call: Call) => {
  if (outcome.get(call) !== "unsent" || !before(call) || forgot) {
    return;
  }
  if (host === "stopped") {
    outcome.set(call, variant === "strandsLate" ? "waiting" : "stopped");
    return;
  }
  if (receipt === "none") {
    receipt = "running";
    claimer = call;
  }
  outcome.set(call, "waiting");
  witness();
};

// worker: the notebook checks the precondition and applies the change under its lock. A
// failure frees the key and answers everyone who waits in the same step.
export const work = () => {
  if (receipt !== "running" || host === "stopped") {
    return;
  }
  if (content === "base" || kind === "create") {
    content = "changed";
    made += 1;
    receipt = "done";
    witness();
    return;
  }
  for (const call of calls) {
    if (outcome.get(call) === "waiting") {
      refuse(call);
    }
  }
  receipt = variant === "keepsFailures" ? "failed" : "none";
  claimer = "none";
};

// execute: a caller takes the reply. The person who asks anew reads whether it stands.
export const answer = (call: Call) => {
  if (outcome.get(call) !== "waiting" || receipt === "none" || receipt === "running") {
    return;
  }
  if (receipt === "failed") {
    refuse(call);
    return;
  }
  if (call === "anew" && claimer !== call && content !== "changed") {
    if (
      variant === "hidesSuperseded" ||
      (variant === "forgetsCreations" && kind === "create")
    ) {
      accept(call);
      return;
    }
    if (content !== "base") {
      refuse(call);
      return;
    }
    // The client sends the request once more, with a key of its own.
    content = "changed";
    witness();
  }
  accept(call);
};

// The connection breaks before the answer arrives.
export const lose = (call: Call) => {
  if (outcome.get(call) !== "waiting" || host === "stopped") {
    return;
  }
  outcome.set(call, "lost");

  if (variant === "leavesWithCaller" && claimer === call) {
    receipt = "none";
    claimer = "none";
  }
};

// Another client writes the cell first.
export const interfere = () => {
  if (interfered || content !== "base" || host === "stopped" || kind === "create") {
    return;
  }
  content = "theirs";
  interfered = true;
  witness();
};

// Another client puts the cell back as it was.
export const takeBack = () => {
  if (takenBack === 2 || content === "base" || host === "stopped") {
    return;
  }
  content = "base";
  takenBack += 1;
};

// Mutations.mutate: the client's window ends 240 seconds after the first request.
export const forget = () => {
  if (forgot || outcome.get("first") === "unsent") {
    return;
  }
  forgot = true;
};

// Idempotency.sweep: the host's window ends 300 seconds after the work settled.
export const expire = () => {
  if (receipt !== "done" || (!forgot && variant !== "expiresEarly")) {
    return;
  }
  if (calls.some((call) => outcome.get(call) === "waiting")) {
    return;
  }
  receipt = "none";
  claimer = "none";
};

// The host's scope closes: workers are interrupted, and so is everyone who waits.
export const stop = () => {
  if (host === "stopped") {
    return;
  }
  host = "stopped";

  for (const call of calls) {
    if (outcome.get(call) === "waiting" && variant !== "strandsWaiting") {
      outcome.set(call, "stopped");
    }
  }
  receipt = "none";
};

// Rules

/** A person who asks for a change and is told that it was accepted got the change. */
export const acceptedMeansMade = () => !acceptedUnmade;

/** One key makes its change once, however often its request goes out. */
export const workIsDoneOncePerKey = () => made <= 1;

/** A refusal says how things are now, never how an earlier request found them. */
export const refusalsAreFresh = () => !refusedUnread;

/** Every request of a host that stopped has an answer. */
export const nobodyWaitsForAStoppedHost = () =>
  host !== "stopped" || calls.every((call) => outcome.get(call) !== "waiting");

export const ends = () => {
  if (calls.every((call) => outcome.get(call) !== "waiting")) {
    process.exit();
  }
};
