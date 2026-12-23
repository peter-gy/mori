import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { Client } from "../src/Client.ts";
import { clientOf, flush, pass, run } from "./streams.ts";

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

/** Settles `effect` while the test clock runs. */
const during = <A>(seconds: number, effect: Effect.Effect<A>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    yield* flush;
    yield* pass(seconds);
    return yield* Fiber.join(fiber);
  });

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
