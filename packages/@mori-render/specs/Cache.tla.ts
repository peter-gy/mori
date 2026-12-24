/**
 * The render cache in @mori/render's Cache: requests for the same picture share one
 * computation, which stops when the last of them leaves, a finished picture is kept in
 * memory and on disk under its key, and both stores stay within their budgets.
 *
 * Each exported action is one indivisible step of `Cache.ts`. A lookup reads memory,
 * then joins the computation in flight for its key, and starts one when both miss. The
 * computation reads the disk, then draws, and lands in a step of its own, which stores
 * the picture, hands on a partial one without storing it, or forgets a failure. The code
 * writes the disk right after that step, before it answers.
 *
 * A request may leave while it waits. The last one to leave takes the computation out of
 * flight and interrupts it, and the computation lands later, once its page closed. A
 * request for the same key may have started another by then.
 *
 * Every mori process on the machine shares the disk, so `keptElsewhere` may put a
 * picture there, and push one out, at any step.
 *
 * @covers packages/@mori-render/src/Cache.ts#make.remember 9dbc1dc4e7e57803
 * @covers packages/@mori-render/src/Cache.ts#make.read bb7100ed281eb751
 * @covers packages/@mori-render/src/Cache.ts#make.write ac338604f7e55a6c
 * @covers packages/@mori-render/src/Cache.ts#make.trim 5e90ebebae7a2ee9
 * @covers packages/@mori-render/src/Cache.ts#make.produce 07dfc6703bafb243
 * @covers packages/@mori-render/src/Cache.ts#make.leave 3a63a1f77f89a04f
 * @covers packages/@mori-render/src/Cache.ts#make.lookup 08a7ad1497a78c43
 * @bounds two requests, one asks twice, two pictures, memory and disk hold one picture,
 *   another process keeps one picture
 * @omits budgets in bytes, which trim as the count does, and disk reads and writes that
 *   fail, which only make a later request draw its picture again
 * @mutation neverJoins drawingIsInFlight a request joins the computation in flight
 * @mutation keepsDrawing drawingIsInFlight the last request to leave interrupts the
 *   computation
 * @mutation drawsForNobody computationHasAWaiter the last request to leave takes the
 *   computation out of flight
 * @mutation stopsForOthers waitingHasAComputation a request that leaves stops nothing
 *   others wait for
 * @mutation clearsFlight waitingHasAComputation an interrupted computation takes only
 *   itself out of flight
 * @mutation keepsPartial partialNeverKept a picture that lacks data is handed on only
 * @mutation skipsDisk keptPictureNeverDrawnAgain a computation reads the disk first
 * @mutation neverTrims storesBounded a kept picture pushes out the oldest
 * @module
 */
const variant = "none" as
  | "none"
  | "neverJoins"
  | "keepsDrawing"
  | "drawsForNobody"
  | "stopsForOthers"
  | "clearsFlight"
  | "keepsPartial"
  | "skipsDisk"
  | "neverTrims";

type Request = "q1" | "q2";
type Key = "k1" | "k2";
type Computation = 1 | 2 | 3;
type Step = "idle" | "waiting" | "done";
type Got = "none" | "whole" | "partial" | "failed";

const requests: ReadonlyArray<Request> = ["q1", "q2"];
const memoryLimit = 1;
const diskLimit = 1;
const askLimit = (request: Request) => (request === "q1" ? 2 : 1);

// Pictures by key in memory and on disk, oldest first.
const memory: Array<string> = [];
const disk: Array<string> = [];

// The computation in flight for each key, the ones that read the disk and missed, and
// the interrupted ones that did not land yet.
const flight = new Map<string, number>();
const drawing = new Set<number>();
const stopping = new Map<number, string>();
let started = 0;

// Each request's step, the key it asked for, what it got, and how often it asked.
const step = new Map<Request, Step>([
  ["q1", "idle"],
  ["q2", "idle"],
]);
const wants = new Map<Request, string>([
  ["q1", "none"],
  ["q2", "none"],
]);
const got = new Map<Request, Got>([
  ["q1", "none"],
  ["q2", "none"],
]);
const asks = new Map<Request, number>([
  ["q1", 0],
  ["q2", 0],
]);

// Observations for the rules.
let computes = 0;
let keptPartial = false;
let drewKept = false;
let elsewhere = false;

const waitsFor = (request: Request, key: string) =>
  step.get(request) === "waiting" && wants.get(request) === key;

const remember = (store: Array<string>, key: string, limit: number) => {
  const at = store.indexOf(key);
  if (at >= 0) {
    store.splice(at, 1);
  }
  store.push(key);
  while (store.length > limit && variant !== "neverTrims") {
    store.shift();
  }
};

// produce(): lands the computation in flight for `key`, stores what may be kept, and
// answers every request that waits for it.
const land = (key: Key, picture: Got, keep: boolean) => {
  drawing.delete(flight.get(key) ?? 0);
  flight.delete(key);
  if (keep) {
    keptPartial = keptPartial || picture === "partial";
    remember(memory, key, memoryLimit);
    remember(disk, key, diskLimit);
  }
  for (const request of requests) {
    if (waitsFor(request, key)) {
      step.set(request, "done");
      wants.set(request, "none");
      got.set(request, picture);
    }
  }
};

// lookup(): memory, then the flight, then a new computation.
export const lookup = (request: Request, key: Key) => {
  if (step.get(request) !== "idle" || (asks.get(request) ?? 0) >= askLimit(request)) {
    return;
  }
  asks.set(request, (asks.get(request) ?? 0) + 1);
  if (memory.includes(key)) {
    remember(memory, key, memoryLimit);
    step.set(request, "done");
    got.set(request, "whole");
    return;
  }
  wants.set(request, key);
  step.set(request, "waiting");
  if (!flight.has(key) || variant === "neverJoins") {
    started += 1;
    flight.set(key, started);
  }
};

// read(): the computation finds its picture on disk.
export const restored = (key: Key) => {
  if (!flight.has(key) || drawing.has(flight.get(key) ?? 0) || !disk.includes(key)) {
    return;
  }
  land(key, "whole", true);
};

// read(): the disk holds no picture, so the computation draws one.
export const missed = (key: Key) => {
  const computation = flight.get(key) ?? 0;
  const isKept = disk.includes(key);
  if (
    computation === 0 ||
    drawing.has(computation) ||
    (isKept && variant !== "skipsDisk")
  ) {
    return;
  }
  drewKept = drewKept || isKept;
  drawing.add(computation);
  computes += 1;
};

// The drawing ends with a whole picture.
export const drew = (key: Key) => {
  if (drawing.has(flight.get(key) ?? 0)) {
    land(key, "whole", true);
  }
};

// The drawing ends with a picture whose relayed queries failed in part.
export const drewPartly = (key: Key) => {
  if (drawing.has(flight.get(key) ?? 0)) {
    land(key, "partial", variant === "keepsPartial");
  }
};

export const failed = (key: Key) => {
  if (drawing.has(flight.get(key) ?? 0)) {
    land(key, "failed", false);
  }
};

// leave(): a request gives up. The last one takes the computation out of flight and
// interrupts it.
export const leave = (request: Request) => {
  if (step.get(request) !== "waiting") {
    return;
  }
  const key = wants.get(request) ?? "none";
  step.set(request, "idle");
  wants.set(request, "none");
  const isShared = requests.some((other) => waitsFor(other, key));
  if ((isShared && variant !== "stopsForOthers") || variant === "drawsForNobody") {
    return;
  }
  const computation = flight.get(key) ?? 0;
  flight.delete(key);
  if (variant !== "keepsDrawing") {
    drawing.delete(computation);
  }
  stopping.set(computation, key);
};

// produce(): an interrupted computation lands. Its key may be in flight again.
export const stopped = (computation: Computation) => {
  const key = stopping.get(computation);
  if (key === undefined) {
    return;
  }
  stopping.delete(computation);
  if (flight.get(key) === computation || variant === "clearsFlight") {
    flight.delete(key);
  }
};

// write() and trim() in another process.
export const keptElsewhere = (key: Key) => {
  if (elsewhere) {
    return;
  }
  elsewhere = true;
  remember(disk, key, diskLimit);
};

// A request that got its answer asks again later.
export const reset = (request: Request) => {
  if (step.get(request) !== "done") {
    return;
  }
  step.set(request, "idle");
  wants.set(request, "none");
  got.set(request, "none");
};

const quiescent = () =>
  flight.size === 0 &&
  stopping.size === 0 &&
  requests.every(
    (request) =>
      step.get(request) !== "waiting" && (asks.get(request) ?? 0) >= askLimit(request),
  );

// Rules

/** A request waits only for a picture being computed, whoever left before. */
export const waitingHasAComputation = () =>
  requests.every(
    (request) =>
      step.get(request) !== "waiting" || flight.has(wants.get(request) ?? "none"),
  );

/** A computation nobody waits for is out of flight and interrupted. */
export const computationHasAWaiter = () =>
  [...flight.keys()].every((key) => requests.some((request) => waitsFor(request, key)));

/** Only computations in flight draw, so requests for one picture share one drawing. */
export const drawingIsInFlight = () =>
  [...drawing].every((computation) => [...flight.values()].includes(computation));

/** A picture that is missing data never answers a later request. */
export const partialNeverKept = () => !keptPartial;

/** A picture on disk is read from there, whichever process drew it. */
export const keptPictureNeverDrawnAgain = () => !drewKept;

/** Memory and disk stay within their budgets. */
export const storesBounded = () =>
  memory.length <= memoryLimit && disk.length <= diskLimit;

/**
 * All state but `computes` and `got`, which only `observe` reads, so states that differ
 * in nothing else count as one.
 *
 * @view
 */
export const view = () => ({
  memory: [...memory],
  disk: [...disk],
  flight: new Map(flight),
  drawing: new Set(drawing),
  stopping: new Map(stopping),
  started,
  step: new Map(step),
  wants: new Map(wants),
  asks: new Map(asks),
  keptPartial,
  drewKept,
  elsewhere,
});

/**
 * The model's observable state, which the property test compares with the real cache.
 * It returns a record, not a boolean, so tla-ts doesn't check it as a rule.
 */
export const observe = () => ({
  computes,
  memory: [...memory],
  disk: [...disk],
  flight: [...flight.keys()].toSorted(),
  got: requests.map((request) => got.get(request) ?? "none"),
});

export const stops = () => {
  if (quiescent()) {
    process.exit();
  }
};
