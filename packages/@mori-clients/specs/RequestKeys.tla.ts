/**
 * What becomes of a request whose answer is lost: which key it goes out under when a
 * caller sends it again, and what each answer means.
 *
 * A person runs a cell and interrupts it, over a network that loses requests, loses
 * answers, and has a gateway that refuses requests by itself. The host does the work
 * of a key once and answers a repeat with the run it made, until it forgets the key.
 * Each call tries twice. The keys are the shipped code, and the tries are those of
 * `make` in `Mutations.ts`.
 *
 * @covers packages/@mori-clients/src/internal/keys.ts fc44e76ed17c92ab
 * @covers packages/@mori-clients/src/Mutations.ts#make 80f19450cd261a52
 * @covers packages/@mori-clients/src/Mutations.ts#evades c337ce8355d82f5c
 * @covers packages/@mori-clients/src/Mutations.ts#unheard 150aa2b44093189d
 * @covers packages/@mori-clients/src/Mutations.ts#intents 742631d8a6383e7b
 * @covers packages/@mori-core/src/Idempotency.ts#make c59249db13743dd0
 * @bounds three calls, one of them an interrupt, two tries each, two faults of the network, and four with `--full`
 * @omits A host that restarts and forgets every key at once. Its runs end with it.
 * @omits A lost interrupt, which only leaves the person to ask again.
 * @omits The other kinds of request, which differ in the subjects `intents` gives them. Mutations.test.ts sends each.
 * @mutation dropsKeys workHappensOnce A request sent again would never go out under the key of the first.
 * @mutation keepsEndedKeys answersNameLiveWork A run asked for after an interrupt would be answered with the run the interrupt ended.
 * @mutation sharesKeys twoCallsAreTwoRuns Two calls at once would take the same key, and one would do nothing.
 * @mutation trustsAnyRefusal refusedMeansNotDone A gateway's refusal would be taken for the host's answer to a try that was lost.
 * @mutation triesForever workHappensOnce A try after the host forgot the key would do the work again.
 * @module
 */
import * as Keys from "../src/internal/keys.ts";

const variant = "none" as
  | "none"
  | "dropsKeys"
  | "keepsEndedKeys"
  | "sharesKeys"
  | "trustsAnyRefusal"
  | "triesForever";

const tier = "quick" as "quick" | "full";
const limit = tier === "full" ? 4 : 2;

type What = "run" | "interrupt";

interface Call {
  readonly what: What;
  readonly entry: Keys.Entry<What>;
  readonly state: "trying" | "accepted" | "refused" | "unknown";
  readonly tries: number;
  /** Whether an earlier try may have reached the host. */
  readonly doubtful: boolean;
  /** The run it was answered with, by its place in `runs`. */
  readonly run: number | null;
  /** Which piece of work the caller means: calls that repeat an unknown one share it. */
  readonly work: number;
  /** Whether an interrupt had been accepted when the caller asked. */
  readonly afterInterrupt: boolean;
}

/** A run the host made: under which key, for which work, and whether it was ended. */
interface Run {
  readonly key: string;
  readonly work: number;
  readonly ended: boolean;
}

// The host.
let runs: ReadonlyArray<Run> = [];
let forgot = false;

// The client.
let keys: Keys.Keys<What> = { kept: [], sending: [] };
let calls: ReadonlyArray<Call> = [];
let interrupted = false;
// The work whose outcome no call knows yet, which the next identical call repeats.
let open: ReadonlyArray<number> = [];
let faults = 0;

const intentOf = (what: What): Keys.Intent =>
  what === "run"
    ? { subject: "runs", ends: [], anew: false }
    : { subject: null, ends: variant === "keepsEndedKeys" ? [] : ["runs"], anew: true };

const same = (a: What, b: What) => a === b;

/** A caller asks. One interrupt is enough to end what came before it. */
export const ask = (what: What) => {
  if (calls.length === 3 || (what === "interrupt" && calls.some(isInterrupt))) {
    return;
  }
  const index = calls.length;
  const before = keys;
  const claimed = Keys.claim(
    keys,
    {
      request: what,
      key: "k" + String(index),
      intent: intentOf(what),
      notebook: "n1",
      since: forgot ? 1 : 0,
      until: 1,
    },
    same,
  );
  keys =
    variant === "sharesKeys"
      ? { kept: before.kept, sending: claimed.keys.sending }
      : claimed.keys;
  // With several in doubt, a repeat stands for the one whose key it goes out under.
  const inherited = calls.find(({ entry }) => entry.key === claimed.entry.key)?.work;
  const work = what === "interrupt" || forgot ? index : (inherited ?? open[0] ?? index);
  calls = [
    ...calls,
    {
      what,
      entry: claimed.entry,
      state: "trying",
      tries: 0,
      doubtful: claimed.entry.key !== "k" + String(index),
      run: null,
      work,
      afterInterrupt: interrupted,
    },
  ];
  open = open.filter((other) => other !== work);
};

const isInterrupt = (call: Call) => call.what === "interrupt";

const update = (index: number, next: Call) => {
  calls = calls.map((call, at) => (at === index ? next : call));
};

/** The host handles a try, and answers with the run a run's key made. */
const handle = (call: Call): number | null => {
  if (call.what === "interrupt") {
    runs = runs.map((run) => ({ ...run, ended: true }));
    return null;
  }
  const made =
    forgot && call.entry.since === 0
      ? -1
      : runs.findIndex((run) => run.key === call.entry.key);
  if (made >= 0) {
    return made;
  }
  runs = [...runs, { key: call.entry.key, work: call.work, ended: false }];
  return runs.length - 1;
};

/** A call ends without an answer, and the caller may send the request again. */
const giveUp = (index: number, call: Call) => {
  keys =
    variant === "dropsKeys"
      ? Keys.settle(keys, call.entry, false)
      : Keys.doubt(keys, call.entry);
  update(index, { ...call, state: "unknown" });
  if (call.what === "run" && !(interrupted && !call.afterInterrupt)) {
    open = [...open, call.work];
  }
};

/**
 * One try of a call: the host answers it, the network loses it on the way there or
 * back, or a gateway refuses it.
 */
export const attempt = (
  index: 0 | 1 | 2,
  fate: "answered" | "lost" | "unanswered" | "refused",
) => {
  const call = calls[index];
  if (
    call === undefined ||
    call.state !== "trying" ||
    (fate !== "answered" && (faults === limit || isInterrupt(call)))
  ) {
    return;
  }
  faults = fate === "answered" ? faults : faults + 1;
  if (variant !== "triesForever" && forgot && call.entry.since === 0) {
    giveUp(index, call);
    return;
  }
  if (fate === "refused" && (!call.doubtful || variant === "trustsAnyRefusal")) {
    keys = Keys.settle(keys, call.entry, false);
    update(index, { ...call, state: "refused" });
    return;
  }
  if (fate === "answered") {
    const run = handle(call);
    keys = Keys.settle(keys, call.entry, true);
    update(index, { ...call, state: "accepted", run });
    if (call.what === "interrupt") {
      interrupted = true;
      open = [];
    }
    return;
  }
  if (fate === "unanswered") {
    handle(call);
  }
  const tried = { ...call, tries: call.tries + 1, doubtful: true };
  if (tried.tries === 2) {
    giveUp(index, tried);
  } else {
    update(index, tried);
  }
};

/**
 * Enough time passes for the host to forget its keys, as while a laptop sleeps. It
 * matters once a request is in doubt, since no other is sent twice.
 */
export const sleep = () => {
  if (forgot || runs.length === 0 || faults === 0) {
    return;
  }
  forgot = true;
};

// Rules

/** However often a caller sends a request whose outcome is unknown, its work happens once. */
export const workHappensOnce = () =>
  runs.every((run, index) =>
    runs.every((other, at) => at === index || other.work !== run.work),
  );

/** A run asked for after an interrupt is never one that the interrupt ended. */
export const answersNameLiveWork = () =>
  calls.every((call) => {
    const run = call.run === null ? undefined : runs[call.run];
    return !call.afterInterrupt || run === undefined || !run.ended;
  });

/** Two calls the caller made at once, or after one was answered, name two runs. */
export const twoCallsAreTwoRuns = () =>
  calls.every((call, index) =>
    calls.every(
      (other, at) =>
        at === index ||
        call.run === null ||
        other.run === null ||
        call.run !== other.run,
    ),
  );

/** A request reported as refused was not done, by any of its tries. */
export const refusedMeansNotDone = () =>
  calls.every(
    (call) => call.state !== "refused" || !runs.some((run) => run.work === call.work),
  );

export const stops = () => {
  if (calls.every((call) => call.state !== "trying")) {
    process.exit();
  }
};
