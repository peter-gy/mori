import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import { TestQuery } from "effect/ui/testing";
import * as Gateway from "../src/Gateway.ts";
import * as Host from "../src/Host.ts";

const catalog =
  'event: host\ndata: {"host":{"operations":[]}}\n\nid: c-0\nevent: ready\ndata: {}\n\n';

const wait = (ms: number, signal: AbortSignal | null | undefined) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);

    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

/**
 * A gateway whose `healthy-*` hosts answer their catalog at once and whose `slow-*`
 * hosts answer 503 after `delay` ms.
 */
const gateway = (delay: () => number) => {
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : "href" in input ? input.href : input.url,
    );
    const host = /^\/api\/hosts\/([^/]+)\//.exec(url.pathname)?.[1] ?? "";

    if (host.startsWith("slow")) {
      await wait(delay(), init?.signal);

      return Response.json({ code: "host-unreachable" }, { status: 503 });
    }

    return new Response(catalog, { headers: { "content-type": "text/event-stream" } });
  };

  return Host.Notebooks.layer.pipe(
    Layer.provide(Gateway.layer({ origin: "http://127.0.0.1:2780", fetch })),
    Layer.merge(TestQuery.layer()),
  );
};

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const started = Date.now();
    const result = yield* Effect.result(effect);

    return { result, ms: Date.now() - started };
  });

describe("Host.Notebooks", () => {
  it.live("fails a catalog read as soon as the host refuses the stream", () =>
    Effect.gen(function* () {
      const read = yield* Host.Notebooks;
      const { result, ms } = yield* timed(read({ host: "slow-1" }));

      assert.strictEqual(result._tag, "Failure");
      assert.isBelow(ms, 1000);
    }).pipe(Effect.provide(gateway(() => 20))),
  );

  it.live("reads answering hosts while failing hosts retry", () => {
    let delay = 20;

    return Effect.gen(function* () {
      const read = yield* Host.Notebooks;
      const slow = ["slow-1", "slow-2", "slow-3", "slow-4"];

      yield* Effect.forEach(slow, (host) => Effect.result(read({ host })), {
        concurrency: "unbounded",
      });
      delay = 1500;

      const retries = yield* Effect.forkChild(
        Effect.forEach(slow, (host) => Effect.result(read({ host })), {
          concurrency: "unbounded",
        }),
      );

      yield* Effect.sleep("50 millis");
      const healthy = yield* timed(
        Effect.forEach(["healthy-1", "healthy-2"], (host) => read({ host }), {
          concurrency: "unbounded",
        }),
      );

      assert.strictEqual(healthy.result._tag, "Success");
      assert.isBelow(healthy.ms, 500);
      yield* Fiber.interrupt(retries);
    }).pipe(Effect.provide(gateway(() => delay)));
  });
});
