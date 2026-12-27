import { expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import type * as Cells from "../src/Cells.ts";
import * as Ids from "../src/Ids.ts";
import * as Worker from "../src/Worker.ts";
import { until } from "./Served.ts";

const cell: Cells.Cell = { defs: [], reads: [], error: null, form: null };

/** A worker whose module runs `source` for each run, with the console memory at hand. */
const module = (source: string, other = "") =>
  new URL(
    "data:text/javascript," +
      encodeURIComponent(`
        import { parentPort, workerData } from "node:worker_threads";
        import * as Console from ${JSON.stringify(new URL("../src/Console.ts", import.meta.url).href)};
        const post = (message) => parentPort.postMessage(message);
        const write = Console.writer(workerData.console, () => post({ kind: "console" }));
        parentPort.on("message", (request) => {
          ${other}
          if (request.kind !== "run") return;
          const print = (text) =>
            write({ executionId: request.executionId, budget: new Console.Budget() }, "stdout", text);
          const done = () =>
            post({ kind: "done", executionId: request.executionId, updated: [], result: { status: "succeeded", output: null, variables: [] } });
          ${source}
        });
        post({ kind: "ready" });
      `),
  );

/**
 * What a runtime was told, with neighboring console entries joined, since a pause of the
 * worker may split its text into more of them.
 */
const joined = (told: ReadonlyArray<string>) =>
  told
    .join("|")
    .replaceAll(/(stdout [^|]*)(?:\|stdout ([^|]*))+/g, (entries) =>
      entries.replaceAll("|stdout ", ""),
    );

/** Runs one execution in a worker of `source`, with everything its runtime was told. */
const run = Effect.fnUntraced(function* (
  source: string,
  grace?: number,
  other?: string,
) {
  const told: Array<string> = [];
  const session = yield* Worker.session({
    url: module(source, other),
    grace,
    context: {
      cells: new Map(),
      show: () => undefined,
      console: (_id, stream, text) => {
        told.push(`${stream} ${text}`);
      },
      reset: (reason) => {
        told.push(`reset ${reason}`);
      },
      exit: (reason) => {
        told.push(`exit ${reason}`);
      },
    },
    compile: () => ({ source: "" }),
  });
  const ended = yield* Effect.forkChild(
    session
      .run({
        executionId: Ids.execution(),
        id: "a",
        token: 1,
        code: "",
        cell,
        label: "a",
        inputs: [],
        outputs: [],
        track: [],
        live: new Map(),
      })
      .pipe(Effect.tap(() => Effect.sync(() => told.push("done")))),
  );

  return { told, session, ended };
});

it.live("reports what an execution printed before its end", () =>
  Effect.gen(function* () {
    const { told } = yield* run(`print("a"); print("b"); done();`);

    yield* Effect.promise(() => until(() => told.includes("done")));
    expect(joined(told)).toBe("stdout ab|done");
  }).pipe(Effect.scoped),
);

it.live("delivers the text of a worker it terminates, and nothing afterwards", () =>
  Effect.gen(function* () {
    const { told, session } = yield* run(
      `print("a"); print("b"); for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);`,
    );

    // The worker blocks at once, so only the host's own clock delivers the text.
    yield* Effect.promise(() => until(() => joined(told) === "stdout ab"));
    yield* session.stops?.all ?? Effect.void;
    yield* Effect.promise(() => until(() => told.includes("done")));
    yield* Effect.sleep(100);
    expect(joined(told)).toMatch(/^stdout ab\|reset A cell did not stop[^|]*\|done$/);
  }).pipe(Effect.scoped),
);

it.live("ends a worker that ignores an interrupt however often it is asked", () =>
  Effect.gen(function* () {
    const { told, session } = yield* run(
      `for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);`,
    );

    // Someone who sees nothing happen asks again, sooner than the worker's time is up.
    yield* Effect.forkChild(
      Effect.forever(
        Effect.andThen(session.stops?.all ?? Effect.void, Effect.sleep(200)),
      ),
    );
    yield* Effect.promise(() => until(() => told.includes("done")));
    expect(told).toEqual([expect.stringMatching(/^reset A cell/), "done"]);
  }).pipe(Effect.scoped),
);

/** What a worker does that begins every read and answers it `time` ms later, or never. */
const slowly = (time: number | null) =>
  `if (request.kind === "read") {
     const cell = new Int32Array(new SharedArrayBuffer(4));
     ${time === null ? "for (;;) Atomics.wait(cell, 0, 0, 50);" : `Atomics.wait(cell, 0, 0, ${time});`}
     post({ kind: "sample", id: request.id, result: { encoding: "json", chunks: [new TextEncoder().encode("1")], capturedAt: "2026-01-01T00:00:00Z" } });
   }`;
const revision = () => ({ execution_id: Ids.execution(), update: 0 });
/** An execution that nothing asks to stop. */
const next = (): Cells.Execution<Cells.Cell> => ({
  executionId: Ids.execution(),
  id: "b",
  token: 2,
  code: "",
  cell,
  label: "b",
  inputs: [],
  outputs: [],
  track: [],
  live: new Map(),
});

it.live(
  "goes on with a read whose caller left, for whoever else needs the worker",
  () =>
    Effect.gen(function* () {
      const { session, told, ended } = yield* run(`done();`, 50, slowly(400));

      yield* Fiber.join(ended);
      // Somebody waits for the first value, and a client leaves the one behind it.
      const waits = yield* Effect.forkChild(session.read("x", revision(), undefined));
      const left = yield* Effect.forkChild(session.read("y", revision(), undefined));

      yield* Effect.sleep(20);
      yield* Fiber.interrupt(left);
      expect(yield* Fiber.join(waits)).toMatchObject({ encoding: "json" });
      // Nobody needs the worker now, so the read that nobody waits for may take its time.
      yield* Effect.sleep(600);
      expect(told).toEqual(["done"]);
      expect(yield* session.run(next())).toMatchObject({
        result: { status: "succeeded" },
      });
    }).pipe(Effect.scoped),
);

it.live("says that a read held the worker which an execution waited for", () =>
  Effect.gen(function* () {
    const { session, told, ended } = yield* run(`done();`, 50, slowly(null));

    yield* Fiber.join(ended);
    const left = yield* Effect.forkChild(session.read("x", revision(), undefined));

    yield* Effect.sleep(20);
    yield* Fiber.interrupt(left);
    yield* Effect.sleep(300);
    expect(told).toEqual(["done"]);

    // The worker saved nothing, so the runtime goes with it.
    expect(yield* session.run(next())).toMatchObject({
      result: { status: "cancelled" },
    });
    expect(told).toEqual(["done", expect.stringMatching(/^reset Reading a value/)]);
  }).pipe(Effect.scoped),
);

it.live("leaves a worker alone when another run is cancelled", () =>
  Effect.gen(function* () {
    // Longer than a worker that ignores its own cancellation gets.
    const { told, session } = yield* run(
      `print("a"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); done();`,
    );

    yield* Effect.promise(() => until(() => told.length > 0));
    yield* session.stops?.run(2) ?? Effect.void;
    yield* Effect.promise(() => until(() => told.includes("done")));
    expect(joined(told)).toBe("stdout a|done");
  }).pipe(Effect.scoped),
);

it.live.each([
  ["a message outside the protocol", `print("a"); post({ kind: "done" });`],
  [
    "console memory no writer wrote",
    `const memory = new Int32Array(workerData.console); memory[3] = -1; memory[0] = 64; post({ kind: "console" });`,
  ],
])("ends a worker that sends %s", ([, source]) =>
  Effect.gen(function* () {
    const { told } = yield* run(source ?? "");

    yield* Effect.promise(() =>
      until(() => told.some((text) => text.startsWith("exit"))),
    );
    expect(told.find((text) => text.startsWith("exit"))).toMatch(/^exit The worker/);
    expect(told).toContain("done");
  }).pipe(Effect.scoped),
);

/**
 * A worker that copies a counter in two halves, and is asked to end while it is in the
 * middle of a copy. It goes on for a moment, as one does that no one can reach. One that
 * takes over says what it found, and then answers.
 */
const saving = new URL(
  "data:text/javascript," +
    encodeURIComponent(`
      import { parentPort, workerData } from "node:worker_threads";
      import * as Messages from ${JSON.stringify(new URL("../src/WorkerMessages.ts", import.meta.url).href)};
      import * as Console from ${JSON.stringify(new URL("../src/Console.ts", import.meta.url).href)};
      const post = (message) => parentPort.postMessage(message);
      const write = Console.writer(workerData.console, () => post({ kind: "console" }));
      const say = (request, text) => write({ executionId: request.executionId, budget: new Console.Budget() }, "stdout", text);
      const copy = new Int32Array(workerData.saved?.state ?? new SharedArrayBuffer(8));
      const lock = new Int32Array(new SharedArrayBuffer(4));
      const signals = new Int32Array(workerData.signals);
      const values = [];
      const pause = (time) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, time);
      parentPort.on("message", (request) => {
        if (request.kind === "assign") values.push(request.text);
        if (request.kind !== "run") return;
        if (workerData.saved !== null) {
          say(request, (copy[0] === copy[1] && copy[0] > 0 ? "whole" : "torn " + copy.join()) + " " + values.join());
          post({ kind: "done", executionId: request.executionId, updated: [], result: { status: "cancelled" } });
          return;
        }
        post({ kind: "saved", state: copy.buffer, lock: lock.buffer, seen: 0 });
        const change = (turn, middle) => Messages.save(lock, () => { copy[0] = turn; middle(); copy[1] = turn; });
        change(1, () => {});
        change(2, () => {
          say(request, "half ");
          while (Atomics.load(signals, 0) === request.epoch) pause(1);
          // The supervisor loses patience after 5 ms, and finds the lock taken.
          pause(40);
        });
        for (let turn = 3; ; turn++) change(turn, () => {});
      });
      post({ kind: "ready" });
    `),
);

it.live("continues from the whole copy that a worker saved", () =>
  Effect.gen(function* () {
    const told: Array<string> = [];
    const execution = (): Cells.Execution<Cells.Cell> => ({
      executionId: Ids.execution(),
      id: "a",
      token: 1,
      code: "",
      cell,
      label: "a",
      inputs: [],
      outputs: [],
      track: [],
      live: new Map(),
    });
    const session = yield* Worker.session({
      url: saving,
      grace: 5,
      context: {
        cells: new Map(),
        show: () => undefined,
        console: (_id, _stream, text) => {
          told.push(text);
        },
        reset: () => {
          told.push("reset");
        },
        exit: (reason) => {
          told.push(`exit ${reason}`);
        },
      },
      compile: () => ({ source: "" }),
    });
    const endless = yield* Effect.forkChild(session.run(execution()));

    yield* Effect.promise(() => until(() => told.length > 0));
    yield* session.stops?.all ?? Effect.void;
    yield* session.assign({ name: "x", text: "kept", cell });
    expect(yield* Fiber.join(endless)).toMatchObject({
      result: { status: "cancelled" },
    });
    yield* session.run(execution());
    expect(told.join("")).toBe("half whole kept");
  }).pipe(Effect.scoped),
);

it.live.each([
  ["runs a cell", false],
  ["interrupts the worker and then runs a cell", true],
])(
  "evaluates the cell of somebody who %s, though the read before cost a worker",
  ([, interrupts]) =>
    Effect.gen(function* () {
      // The first worker saves and never answers a read. Any later one evaluates.
      const { session, told, ended } = yield* run(
        `done();`,
        50,
        `if (request.kind === "read") post({ kind: "saved", state: 1, lock: new SharedArrayBuffer(4), seen: 0 });
       ${slowly(null)}`,
      );

      yield* Fiber.join(ended);
      const stuck = yield* Effect.forkChild(session.read("x", revision(), undefined));

      yield* Effect.sleep(20);
      yield* Fiber.interrupt(stuck);
      if (interrupts === true) {
        yield* session.stops?.all ?? Effect.void;
        // The worker goes after 50 ms, and the next one takes a moment to start.
        yield* Effect.sleep(55);
      }
      expect(yield* session.run(next())).toMatchObject({
        result: { status: "succeeded" },
      });
      expect(told).toEqual(["done"]);
    }).pipe(Effect.scoped),
);
