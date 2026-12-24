import { assert, describe, it } from "@effect/vitest";
import type { Clock } from "effect";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { Client } from "../src/Client.ts";
import * as Session from "../src/Session.ts";
import { clientOf, documentOf, flush, frame, pass, run } from "./streams.ts";

type Answer = (init: RequestInit | undefined) => Response | Promise<Response>;

const lost: Answer = () => Promise.reject(new TypeError("fetch failed"));
const accepted: Answer = () => Response.json(run("r1"), { status: 202 });
const problem =
  (status: number, type: string): Answer =>
  () =>
    Response.json(
      { type, title: "Refused", status },
      { status, headers: { "content-type": "application/problem+json" } },
    );
/** Never answers, until the client gives up on the request. */
const silent: Answer = (init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  });
/** Accepts the request and loses the connection within the answer. */
const brokenOff: Answer = () =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"id":'));
        controller.error(new TypeError("network error"));
      },
    }),
    { status: 202, headers: { "content-type": "application/json" } },
  );

/** Accepts an edit, with the headers of the answer. */
const edited =
  (headers: Record<string, string> = {}): Answer =>
  () =>
    Response.json(
      {
        document: {
          notebook_id: "n1",
          order: [],
          app_config: {},
          etag: "doc",
          saved_etag: null,
          order_etag: "order",
          app_config_etag: "config",
          version: 2,
        },
        cells: {},
      },
      { headers },
    );
/** Answers what an earlier request changed, which the host has since changed back. */
const superseded = edited({ "mori-replay": "superseded" });

/** A client whose requests get `answers` in order, and the last one after those. */
const scripted = (...answers: readonly [Answer, ...Array<Answer>]) =>
  Effect.gen(function* () {
    const keys: Array<string | null> = [];
    const client = yield* clientOf((_input, init) => {
      const answer = answers[Math.min(keys.length, answers.length - 1)] ?? answers[0];
      keys.push(new Headers(init?.headers).get("idempotency-key"));
      return Promise.resolve().then(() => answer(init));
    });
    return { client, keys };
  });

const runs = (client: Client, cell: string, signal?: AbortSignal) =>
  Effect.exit(
    Effect.tryPromise(() =>
      client.notebook("n1").run({ cells: [{ id: cell }], signal }),
    ),
  );

type Notebook = ReturnType<Client["notebook"]>;

/** Sends one request of the notebook, whatever comes of it. */
const sends = (client: Client, request: (notebook: Notebook) => Promise<object>) =>
  Effect.exit(Effect.tryPromise(() => request(client.notebook("n1"))));

const runtime = {
  id: "rt1",
  notebook_id: "n1",
  marimo_version: null,
  created_at: "2026-12-23T12:00:00Z",
  state: { status: "ready", started_at: "2026-12-23T12:00:00Z" },
};

/** Settles `effect` while the test clock runs. */
const during = <A>(seconds: number, effect: Effect.Effect<A>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    yield* flush;
    yield* pass(seconds);
    return yield* Fiber.join(fiber);
  });

const accepts: Answer = () => new Response("{}", { status: 200 });
const rename = (name: string) => (notebook: Notebook) => notebook.update({ name });
const runA = (notebook: Notebook) => notebook.run({ cells: [{ id: "a" }] });

const unavailable: Answer = () =>
  Response.json({ code: "host-unavailable", error: "Gone" }, { status: 404 });

describe("mutations", () => {
  it.effect.each([
    ["a lost answer", lost],
    ["an answer that broke off", brokenOff],
    ["a gateway that lost the host", () => new Response("{}", { status: 502 })],
    ["a host that failed", problem(500, "urn:marimo:problem:internal")],
  ] as const)("sends a request again with its key after %s", ([, first]) =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(first, accepted);
      const exit = yield* during(2, runs(client, "a"));

      assert.strictEqual(exit._tag, "Success");
      assert.deepStrictEqual(keys, ["me-1", "me-1"]);
    }),
  );

  it.effect("sends a request again when the host stays silent for 20 seconds", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(silent, accepted);
      const fiber = yield* Effect.forkChild(runs(client, "a"));
      yield* flush;
      yield* pass(19, 1);
      assert.strictEqual(keys.length, 1);
      yield* pass(3, 1);
      assert.strictEqual((yield* Fiber.join(fiber))._tag, "Success");
      assert.deepStrictEqual(keys, ["me-1", "me-1"]);
    }),
  );

  it.effect("gives an upload the time its size needs", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(silent);
      const controller = new AbortController();
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          Effect.tryPromise(() =>
            client.importFile("p1", "orders.csv", new Uint8Array(4 * 1024 * 1024), {
              signal: controller.signal,
            }),
          ),
        ),
      );
      yield* flush;
      yield* pass(30, 1);
      assert.strictEqual(keys.length, 1);
      yield* pass(10, 1);
      assert.deepStrictEqual(keys, ["me-1", "me-1"]);
      controller.abort();
      yield* Fiber.join(fiber);
    }),
  );

  it.effect("gives up after a minute of silence", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(silent);
      const exit = yield* during(61, runs(client, "a"));

      assert.strictEqual(exit._tag, "Failure");
      assert.isAtMost(keys.length, 4);
    }),
  );

  it.effect("keeps the key of an uncertain request for the same request only", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(
        lost,
        lost,
        lost,
        lost,
        accepted,
        accepted,
        accepted,
      );
      assert.strictEqual((yield* during(8, runs(client, "a")))._tag, "Failure");
      yield* runs(client, "b");
      yield* runs(client, "a");
      // The answer retired the key, so running the cell again is new work.
      yield* runs(client, "a");

      assert.strictEqual(new Set(keys.slice(0, 4)).size, 1);
      const [first] = keys;
      assert.notStrictEqual(keys[4], first);
      assert.strictEqual(keys[5], first);
      assert.notStrictEqual(keys[6], first);
    }),
  );

  it.effect.each([
    ["interrupt", (notebook: Notebook) => notebook.interrupt()],
    ["stop", (notebook: Notebook) => notebook.stop()],
    ["restart", (notebook: Notebook) => notebook.restart()],
    ["cancel", (notebook: Notebook) => notebook.cancel({ runId: "r1" })],
  ] as const)("asks for each %s anew, whatever became of the last one", ([, request]) =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(lost, lost, lost, lost, () =>
        Response.json(runtime, { status: 202 }),
      );
      yield* during(8, sends(client, request));
      yield* sends(client, request);

      // The tries of one call share its key, and the next call has its own.
      assert.deepStrictEqual(keys, ["me-1", "me-1", "me-1", "me-1", "me-2"]);
    }),
  );

  it.effect.each([
    [
      "run",
      (notebook: Notebook) => notebook.run({ cells: [{ id: "a" }] }),
      { kind: "cells", cell_ids: ["a"] },
    ],
    [
      "scratch execution",
      (notebook: Notebook) => notebook.execute({ code: "1" }),
      { kind: "code", code: "1" },
    ],
    [
      "change",
      (notebook: Notebook) => notebook.edit([]),
      { kind: "cells", cell_ids: ["a"] },
    ],
  ] as const)(
    "takes a %s for a new one once the stream showed a record of the last",
    ([, request, origin]) =>
      Effect.gen(function* () {
        const keys: Array<string | null> = [];
        let events: ReadableStreamDefaultController<Uint8Array> | undefined;
        const send = (text: string) => events?.enqueue(new TextEncoder().encode(text));
        const client = yield* clientOf((_input, init) => {
          const key = new Headers(init?.headers).get("idempotency-key");
          if (key === null) {
            const body = new ReadableStream<Uint8Array>({
              start: (controller) => {
                events = controller;
              },
            });
            return Promise.resolve(
              new Response(body, { headers: { "content-type": "text/event-stream" } }),
            );
          }
          keys.push(key);
          return keys.length <= 4
            ? Promise.reject(new TypeError("fetch failed"))
            : Promise.resolve(Response.json(run("r2"), { status: 202 }));
        });
        const session = new Session.NotebookSession(client.notebook("n1"));
        yield* flush;
        send([...documentOf("a"), frame("ready", {}, "1")].join(""));
        // The host took the request, and its run arrives while the client still tries.
        const fiber = yield* Effect.forkChild(sends(client, request));
        yield* flush;
        send(frame("run", { request_id: "me-1", run: run("r1", origin) }, "2"));
        yield* pass(8);
        yield* Fiber.join(fiber);
        yield* sends(client, request);
        session.close();

        assert.deepStrictEqual(keys, ["me-1", "me-1", "me-1", "me-1", "me-2"]);
      }),
  );

  it.effect.each([
    ["accepts another change", accepted, "n1", "me-3"],
    [
      "refuses another change",
      problem(412, "urn:marimo:problem:conflict"),
      "n1",
      "me-1",
    ],
    ["accepts a change of another notebook", accepted, "n2", "me-1"],
  ] as const)("knows a run sent again after the host %s", ([, answer, notebook, key]) =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(
        lost,
        lost,
        lost,
        lost,
        answer,
        accepted,
      );
      yield* during(8, runs(client, "a"));
      yield* Effect.exit(Effect.tryPromise(() => client.notebook(notebook).edit([])));
      yield* runs(client, "a");

      assert.deepStrictEqual(keys.slice(4), ["me-2", key]);
    }),
  );

  it.effect.each([
    ["a rename once another was accepted", rename("B"), rename("A"), "me-3"],
    [
      "breakpoints once others were accepted",
      (notebook: Notebook) => notebook.replaceBreakpoints({ a: [3] }),
      (notebook: Notebook) => notebook.replaceBreakpoints({}),
      "me-3",
    ],
    [
      "a run once an interrupt ended the runs",
      runA,
      (notebook: Notebook) => notebook.interrupt(),
      "me-3",
    ],
    [
      "a run once a restart ended the runs",
      runA,
      (notebook: Notebook) => notebook.restart(),
      "me-3",
    ],
    [
      "a start once a stop ended the runtime",
      (notebook: Notebook) => notebook.start(),
      (notebook: Notebook) => notebook.stop(),
      "me-3",
    ],
    [
      "a run after another one was cancelled",
      runA,
      (notebook: Notebook) => notebook.cancel({ runId: "r0" }),
      "me-1",
    ],
    ["a run after a rename", runA, rename("A"), "me-1"],
    [
      "an event after an edit",
      (notebook: Notebook) => notebook.emit({ type: "x.y", data: 1 }),
      (notebook: Notebook) => notebook.edit([]),
      "me-1",
    ],
    [
      "an answer to an input after an edit",
      (notebook: Notebook) => notebook.input("i1", { value: "Ada" }),
      (notebook: Notebook) => notebook.edit([]),
      "me-1",
    ],
  ] as const)("knows %s", ([, request, between, key]) =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(lost, lost, lost, lost, accepts);
      yield* during(8, sends(client, request));
      yield* sends(client, between);
      yield* sends(client, request);

      assert.deepStrictEqual(keys.slice(4), ["me-2", key]);
    }),
  );

  it.effect("gives the key of an uncertain request to one of two that follow", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(lost, lost, lost, lost, accepted);
      yield* during(8, runs(client, "a"));
      yield* Effect.all([runs(client, "a"), runs(client, "a")], {
        concurrency: "unbounded",
      });

      assert.deepStrictEqual(keys.slice(4), ["me-1", "me-3"]);
    }),
  );

  it.effect.each([
    ["a gateway that lost the host", unavailable],
    [
      "a host that knows another token",
      problem(401, "urn:marimo:problem:unauthorized"),
    ],
    ["a proxy with too much to do", problem(429, "about:blank")],
  ] as const)("does not take %s for the answer to a lost request", ([, answer]) =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(lost, answer, answer, answer, accepted);
      const exit = yield* during(8, runs(client, "a"));
      assert.strictEqual(exit._tag, "Failure");
      yield* runs(client, "a");

      assert.deepStrictEqual(
        keys,
        Array.from({ length: 5 }, () => "me-1"),
      );
    }),
  );

  it.effect("takes a refusal of a request that was never in doubt", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(problem(429, "about:blank"));
      const reply = yield* Effect.promise(() => client.notebook("n1").interrupt());

      assert.include(reply, { ok: false, status: 429 });
      assert.strictEqual(keys.length, 1);
    }),
  );

  it.effect("keeps an upload's key only while its retries fit the host's memory", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(lost);
      const upload = Effect.exit(
        Effect.tryPromise(() =>
          client.importFile("p1", "orders.csv", new Uint8Array(16 * 1024 * 1024)),
        ),
      );
      yield* during(8, upload);
      yield* TestClock.adjust("2 minutes");
      yield* during(8, upload);

      // Another three minutes of tries would outlast the 300 seconds a host remembers.
      assert.deepStrictEqual([keys[0], keys[4]], ["me-1", "me-2"]);
    }),
  );

  it.effect("stops trying once the host may have forgotten the request", () =>
    Effect.gen(function* () {
      let asleep = 0;
      const keys: Array<string | null> = [];
      const inner = yield* TestClock.testClockWith((clock) =>
        Effect.succeed<Clock.Clock>(clock),
      );
      // A laptop that sleeps between two tries, whose timers stand still meanwhile.
      const clock: Clock.Clock = {
        sleep: (duration) => inner.sleep(duration),
        currentTimeMillisUnsafe: () => inner.currentTimeMillisUnsafe() + asleep,
        currentTimeMillis: Effect.map(inner.currentTimeMillis, (now) => now + asleep),
        currentTimeNanosUnsafe: () => inner.currentTimeNanosUnsafe(),
        currentTimeNanos: inner.currentTimeNanos,
        monotonicTimeNanosUnsafe: () => inner.monotonicTimeNanosUnsafe(),
        monotonicTimeNanos: inner.monotonicTimeNanos,
      };
      const client = new Client("http://127.0.0.1:2718/api/marimo/v1", {
        sessionId: "me",
        clock,
        fetch: (_input, init) => {
          keys.push(new Headers(init?.headers).get("idempotency-key"));
          asleep = 600_000;
          return Promise.reject(new TypeError("fetch failed"));
        },
      });
      const exit = yield* during(8, runs(client, "a"));

      assert.strictEqual(exit._tag, "Failure");
      assert.deepStrictEqual(keys, ["me-1"]);
    }),
  );

  it.effect.each<[string, (notebook: Notebook, key: string) => Promise<object>]>([
    ["edit", (notebook, key) => notebook.edit([], { key })],
    ["run", (notebook, key) => notebook.run({ cells: [{ id: "a" }], key })],
    ["save", (notebook, key) => notebook.save({ key })],
    [
      "configuration",
      (notebook, key) => notebook.configure({ base_etag: "config", set: {} }, { key }),
    ],
  ])("send the caller's key with every try of one %s", ([, request]) =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(lost);
      yield* during(
        8,
        sends(client, (notebook) => request(notebook, "kept")),
      );
      assert.deepStrictEqual(keys, ["kept", "kept", "kept", "kept"]);
    }),
  );

  it.effect(
    "asks anew once the host says that the change it kept a key for is gone",
    () =>
      Effect.gen(function* () {
        const { client, keys } = yield* scripted(
          lost,
          superseded,
          lost,
          lost,
          lost,
          superseded,
          edited(),
        );
        const edit = sends(client, (notebook) => notebook.edit([]));

        // A retry of one request brings its own answer, whatever happened since.
        assert.strictEqual((yield* during(2, edit))._tag, "Success");
        assert.deepStrictEqual(keys, ["me-1", "me-1"]);

        const aborted = new AbortController();
        const gaveUp = yield* Effect.forkChild(
          sends(client, (notebook) => notebook.edit([], { signal: aborted.signal })),
        );
        yield* flush;
        aborted.abort();
        assert.strictEqual((yield* Fiber.join(gaveUp))._tag, "Failure");
        const [, , key] = keys;
        const sent = keys.length;

        assert.strictEqual((yield* during(8, edit))._tag, "Success");
        assert.deepStrictEqual(new Set(keys.slice(2, -1)), new Set([key]));
        assert.notStrictEqual(keys.at(-1), key);
        assert.isAbove(keys.length, sent);
      }),
  );

  it.effect("keeps the key of a request its caller aborted", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(silent, accepted);
      const controller = new AbortController();
      const fiber = yield* Effect.forkChild(runs(client, "a", controller.signal));
      yield* flush;
      controller.abort();
      yield* Fiber.join(fiber);
      yield* runs(client, "a");

      assert.deepStrictEqual(keys, ["me-1", "me-1"]);
    }),
  );

  it.effect("starts over once the retry window has passed", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(lost, lost, lost, lost, accepted);
      yield* during(8, runs(client, "a"));
      yield* TestClock.adjust("4 minutes");
      yield* runs(client, "a");

      assert.notStrictEqual(keys[4], keys[0]);
    }),
  );

  it.effect.each([
    ["marimo", "urn:marimo:problem:conflict"],
    ["Mori", "urn:mori:problem:stale-binding"],
    ["a newer host", "urn:marimo:problem:quota-exceeded"],
  ] as const)("retires the key at a 4xx problem of %s", ([, type]) =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(problem(409, type));
      yield* runs(client, "a");
      yield* runs(client, "a");

      assert.deepStrictEqual(keys, ["me-1", "me-2"]);
    }),
  );

  it.effect("gives two requests in flight at once a key each", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(accepted);
      yield* Effect.all([runs(client, "a"), runs(client, "a")], {
        concurrency: "unbounded",
      });

      assert.deepStrictEqual(keys, ["me-1", "me-2"]);
    }),
  );

  it.effect("asks once for an operation the host does not offer", () =>
    Effect.gen(function* () {
      const { client, keys } = yield* scripted(
        problem(501, "urn:marimo:problem:unsupported-operation"),
      );
      yield* runs(client, "a");
      yield* runs(client, "a");

      // Each answer settled its request, so the second one is new work.
      assert.deepStrictEqual(keys, ["me-1", "me-2"]);
    }),
  );
});
