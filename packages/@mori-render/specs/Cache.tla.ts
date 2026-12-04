/**
 * The render cache in @mori/render's Cache: renders of the same picture share one
 * computation, a finished picture is kept in memory and on disk under its key, and
 * both stores stay within their budgets.
 *
 * Each exported action is one indivisible step of `Cache.ts`. A lookup reads memory,
 * then the computation in flight for its key, then the disk, and starts a computation
 * only when all three miss, all in one step under the cache's lock. The computation
 * runs outside the lock and ends in a step of its own, which stores the picture or, on
 * failure, forgets the computation so the next lookup tries again. Keys digest
 * everything a picture depends on, so a stored picture is never stale.
 *
 * @covers packages/@mori-render/src/Cache.ts 0ce1bc9a3b5666b3
 * @bounds two requests, two keys, each request asks twice, memory and disk hold one picture
 * @module
 */
type Request = "q1" | "q2";
type Key = "k1" | "k2";
type Step = "idle" | "waiting" | "done";

const requests: ReadonlyArray<Request> = ["q1", "q2"];
const keys: ReadonlyArray<Key> = ["k1", "k2"];
const memoryLimit = 1;
const diskLimit = 1;
const askLimit = 2;

// The cache: pictures by key in memory and on disk, oldest first, and the
// computations in flight.
const memory: Array<Key> = [];
const disk: Array<Key> = [];
const flight = new Set<Key>();

// Each request's step, the key it waits for, and what it got.
const step = new Map<Request, Step>([
  ["q1", "idle"],
  ["q2", "idle"],
]);
const wants = new Map<Request, Key | "none">([
  ["q1", "none"],
  ["q2", "none"],
]);
const asks = new Map<Request, number>([
  ["q1", 0],
  ["q2", 0],
]);

// Observations for the rules.
const computing = new Map<Key, number>([
  ["k1", 0],
  ["k2", 0],
]);
let computes = 0;

const remember = (store: Array<Key>, key: Key, limit: number) => {
  const at = store.indexOf(key);
  if (at >= 0) {
    store.splice(at, 1);
  }
  store.push(key);
  while (store.length > limit) {
    store.shift();
  }
};

// lookup(): memory, then the flight, then the disk, then a new computation.
export const lookup = (request: Request, key: Key) => {
  if (step.get(request) !== "idle" || (asks.get(request) ?? 0) >= askLimit) {
    return;
  }
  asks.set(request, (asks.get(request) ?? 0) + 1);
  if (memory.includes(key)) {
    remember(memory, key, memoryLimit);
    step.set(request, "done");
    return;
  }
  wants.set(request, key);
  step.set(request, "waiting");
  if (flight.has(key)) {
    return;
  }
  if (disk.includes(key)) {
    remember(disk, key, diskLimit);
    remember(memory, key, memoryLimit);
    for (const waiting of requests) {
      if (step.get(waiting) === "waiting" && wants.get(waiting) === key) {
        step.set(waiting, "done");
      }
    }
    return;
  }
  flight.add(key);
  computing.set(key, (computing.get(key) ?? 0) + 1);
  computes += 1;
};

// The computation ends with a picture: stored, and handed to every request waiting for it.
export const computed = (key: Key) => {
  if (!flight.has(key)) {
    return;
  }
  flight.delete(key);
  computing.set(key, (computing.get(key) ?? 0) - 1);
  remember(memory, key, memoryLimit);
  remember(disk, key, diskLimit);
  for (const request of requests) {
    if (step.get(request) === "waiting" && wants.get(request) === key) {
      step.set(request, "done");
    }
  }
};

// The computation fails: nothing is stored, and the requests waiting for it fail.
export const failed = (key: Key) => {
  if (!flight.has(key)) {
    return;
  }
  flight.delete(key);
  computing.set(key, (computing.get(key) ?? 0) - 1);
  for (const request of requests) {
    if (step.get(request) === "waiting" && wants.get(request) === key) {
      step.set(request, "done");
    }
  }
};

// A request that got its answer asks again later.
export const reset = (request: Request) => {
  if (step.get(request) !== "done") {
    return;
  }
  step.set(request, "idle");
  wants.set(request, "none");
};

/** @terminating */
export const quiescent = () =>
  flight.size === 0 &&
  requests.every(
    (request) =>
      step.get(request) !== "waiting" && (asks.get(request) ?? 0) >= askLimit,
  );

// Rules

/** Requests for one picture share one computation. */
export const oneComputationPerKey = () =>
  keys.every((key) => (computing.get(key) ?? 0) <= 1);

/** A request waits only for a picture being computed. */
export const waitingHasAComputation = () =>
  requests.every((request) => {
    const key = wants.get(request);
    return (
      step.get(request) !== "waiting" ||
      (key !== undefined && key !== "none" && flight.has(key))
    );
  });

/** Memory and disk stay within their budgets. */
export const storesBounded = () =>
  memory.length <= memoryLimit && disk.length <= diskLimit;

/**
 * The model's observable state, which the property test compares with the real cache.
 * It returns a record, not a boolean, so tla-ts doesn't check it as a rule.
 */
export const observe = () => ({
  computes,
  memory: [...memory],
  disk: [...disk],
  flight: [...flight].toSorted(),
  waiting: requests.filter((request) => step.get(request) === "waiting"),
});
