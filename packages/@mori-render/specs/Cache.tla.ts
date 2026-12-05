/**
 * The render cache in @mori/render's Cache, keyed as Render keys it: renders of the
 * same picture share one computation, a finished picture is kept in memory and on disk
 * under its key, both stores stay within their budgets, and a frame's picture follows
 * its layout.
 *
 * Each exported action is one indivisible step of `Cache.ts`. A lookup reads memory,
 * then the computation in flight for its key, then the disk, and starts a computation
 * only when all three miss, all in one step under the cache's lock. The computation
 * runs outside the lock and ends in a step of its own, which stores the picture or, on
 * failure, forgets the computation so the next lookup tries again.
 *
 * Requests render a cell or a frame that shows the cell in a tile, and a canvas patch
 * widens the tile once. A lookup keys its picture with the shipped `Key.dependencies`,
 * as `Render.render` does, so the rules hold that code to answering a frame with a
 * picture drawn at the tile's width when the lookup asked.
 *
 * @covers packages/@mori-render/src/Cache.ts 0ce1bc9a3b5666b3
 * @covers packages/@mori-render/src/Key.ts efbba708ed5780b4
 * @bounds two requests, each asks twice, a cell and a frame, one patch, memory and disk hold one picture
 * @module
 */
import * as Key from "../src/Key.ts";

type Request = "q1" | "q2";
type Target = "cell" | "frame";
type Width = 400 | 940;
type Step = "idle" | "waiting" | "done";

const requests: ReadonlyArray<Request> = ["q1", "q2"];
const memoryLimit = 1;
const diskLimit = 1;
const askLimit = 2;

// The notebook: how wide the frame's tile is, which one canvas patch changes.
let width: Width = 400;
let patched = false;

/**
 * The key Render gives `target`'s picture while the tile is `at` wide. It returns a
 * string, so tla-ts doesn't check it as a rule, and the property test keys the real
 * cache with it.
 */
export const keyOf = (target: Target, at: Width) =>
  JSON.stringify(
    Key.dependencies({
      target: { host: "h", notebook: "n" },
      canvas: {
        version: 1,
        arrangement: "down",
        positions: {},
        frames: [
          {
            id: "glance",
            title: "At a glance",
            layout: { row: [{ cell: "a", width: at }] },
          },
        ],
      },
      request: target === "frame" ? { frame: "glance" } : { cell: "a" },
      cells: [],
    }),
  );

// Every key, computed once, since the notebook has two targets and two widths.
const keys = new Map<string, string>([
  ["cell 400", keyOf("cell", 400)],
  ["cell 940", keyOf("cell", 940)],
  ["frame 400", keyOf("frame", 400)],
  ["frame 940", keyOf("frame", 940)],
]);
const keyFor = (target: Target, at: Width) => keys.get(`${target} ${at}`) ?? "none";

// The cache: pictures by key in memory and on disk, oldest first, the computations in
// flight, and the tile width each picture was drawn at.
const memory: Array<string> = [];
const disk: Array<string> = [];
const flight = new Set<string>();
const drawn = new Map<string, Width>();

// Each request's step, what it renders, the key it waits for, the width it asked at,
// and the width of the picture it got.
const step = new Map<Request, Step>([
  ["q1", "idle"],
  ["q2", "idle"],
]);
const rendering = new Map<Request, Target>([
  ["q1", "cell"],
  ["q2", "cell"],
]);
const wants = new Map<Request, string>([
  ["q1", "none"],
  ["q2", "none"],
]);
const asked = new Map<Request, Width>([
  ["q1", 400],
  ["q2", 400],
]);
const got = new Map<Request, Width | "failed" | "none">([
  ["q1", "none"],
  ["q2", "none"],
]);
const asks = new Map<Request, number>([
  ["q1", 0],
  ["q2", 0],
]);

// Observations for the rules.
const computing = new Map<string, number>();
let computes = 0;

const remember = (store: Array<string>, key: string, limit: number) => {
  const at = store.indexOf(key);
  if (at >= 0) {
    store.splice(at, 1);
  }
  store.push(key);
  while (store.length > limit) {
    store.shift();
  }
};

/** Hands the picture kept under `key`, or its failure, to every request waiting for it. */
const answer = (key: string, picture: Width | "failed") => {
  for (const request of requests) {
    if (step.get(request) === "waiting" && wants.get(request) === key) {
      step.set(request, "done");
      got.set(request, picture);
    }
  }
};

// lookup(): memory, then the flight, then the disk, then a new computation.
export const lookup = (request: Request, target: Target) => {
  if (step.get(request) !== "idle" || (asks.get(request) ?? 0) >= askLimit) {
    return;
  }
  asks.set(request, (asks.get(request) ?? 0) + 1);
  rendering.set(request, target);
  asked.set(request, width);
  const key = keyFor(target, width);
  if (memory.includes(key)) {
    remember(memory, key, memoryLimit);
    step.set(request, "done");
    got.set(request, drawn.get(key) ?? "failed");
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
    answer(key, drawn.get(key) ?? "failed");
    return;
  }
  flight.add(key);
  drawn.set(key, width);
  computing.set(key, (computing.get(key) ?? 0) + 1);
  computes += 1;
};

// A canvas patch widens the frame's tile.
export const configure = () => {
  if (patched) {
    return;
  }
  patched = true;
  width = 940;
};

// The computation ends with a picture: stored, and handed to every request waiting for it.
export const computed = (target: Target, at: Width) => {
  const key = keyFor(target, at);
  if (!flight.has(key)) {
    return;
  }
  flight.delete(key);
  computing.set(key, (computing.get(key) ?? 0) - 1);
  remember(memory, key, memoryLimit);
  remember(disk, key, diskLimit);
  answer(key, drawn.get(key) ?? "failed");
};

// The computation fails: nothing is stored, and the requests waiting for it fail.
export const failed = (target: Target, at: Width) => {
  const key = keyFor(target, at);
  if (!flight.has(key)) {
    return;
  }
  flight.delete(key);
  computing.set(key, (computing.get(key) ?? 0) - 1);
  answer(key, "failed");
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
  [...computing.values()].every((count) => count <= 1);

/** A request waits only for a picture being computed. */
export const waitingHasAComputation = () =>
  requests.every(
    (request) =>
      step.get(request) !== "waiting" || flight.has(wants.get(request) ?? "none"),
  );

/** Memory and disk stay within their budgets. */
export const storesBounded = () =>
  memory.length <= memoryLimit && disk.length <= diskLimit;

/** A frame's picture shows its tile at the width it had when the request asked. */
export const frameFollowsItsLayout = () =>
  requests.every((request) => {
    const answered = got.get(request);
    return (
      rendering.get(request) !== "frame" ||
      answered === "none" ||
      answered === "failed" ||
      answered === asked.get(request)
    );
  });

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
  got: requests.map((request) => got.get(request) ?? "none"),
});
