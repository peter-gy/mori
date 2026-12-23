/** What the Canvas view learns of a canvas file from the gateway's answers. */
import { assert, describe, it } from "@effect/vitest";
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Fiber, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { TestQuery } from "effect/ui/testing";
import * as Gateway from "../src/Gateway.ts";
import * as Layout from "../src/Layout.ts";

const target = { host: "python", notebook: "n1" };
const layout = (etag: string, readOnly: string | null = null): Layout.Layout => ({
  canvas: { ...Canvas.empty, arrangement: "across" },
  etag,
  readOnly,
});
const refusal = (status: number, code: string) =>
  Response.json({ code, error: `Because ${code}` }, { status });

/** A gateway that answers with each of `answers` in turn, and then with the last again. */
const answering = (answers: ReadonlyArray<() => Response>) => {
  let asked = 0;
  const gateway = Gateway.layer({
    origin: "http://localhost",
    identity: "tab",
    fetch: async () => {
      const answer = answers[Math.min(asked, answers.length - 1)];
      asked += 1;
      if (answer === undefined) {
        throw new Error("Expected an answer");
      }
      return answer();
    },
  });
  return {
    asked: () => asked,
    layer: Layout.Live.layer.pipe(
      Layer.provide(gateway),
      Layer.merge(TestQuery.layer()),
    ),
  };
};

describe("Layout.Live", () => {
  it.effect(
    "keeps reading through failures and never shows one as an empty canvas",
    () => {
      const { layer } = answering([
        () => refusal(503, "host-catalog-unavailable"),
        () => Response.json(layout("e1")),
        () => refusal(422, "layout-unreadable"),
        () => Response.json(layout("e2")),
      ]);

      return Effect.gen(function* () {
        const states = yield* Queue.unbounded<Layout.State>();
        const live = yield* Layout.Live;
        yield* Stream.runForEach(live(target), (state) =>
          Queue.offer(states, state),
        ).pipe(Effect.forkScoped);

        assert.deepStrictEqual(yield* Queue.take(states), {
          _tag: "Unread",
          reason: "Because host-catalog-unavailable",
          last: null,
        });
        yield* TestClock.adjust("3 seconds");
        assert.deepStrictEqual(yield* Queue.take(states), {
          _tag: "File",
          layout: layout("e1"),
        });
        yield* TestClock.adjust("1500 millis");
        assert.deepStrictEqual(yield* Queue.take(states), {
          _tag: "Unread",
          reason: "Because layout-unreadable",
          last: layout("e1"),
        });
        yield* TestClock.adjust("3 seconds");
        assert.deepStrictEqual(yield* Queue.take(states), {
          _tag: "File",
          layout: layout("e2"),
        });
      }).pipe(Effect.scoped, Effect.provide(layer));
    },
  );

  it.effect("backs off to one read every thirty seconds while the host is gone", () => {
    const { asked, layer } = answering([() => refusal(404, "host-unavailable")]);

    return Effect.gen(function* () {
      const live = yield* Layout.Live;
      yield* Effect.forkScoped(Stream.runDrain(live(target)));
      yield* TestClock.adjust("5 minutes");
      const before = asked();
      assert.isBelow(before, 20);
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(asked() - before, 2);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("waits for an untitled document to get its file", () => {
    const { layer } = answering([
      () => refusal(404, "layout-unavailable"),
      () => Response.json(layout("none")),
    ]);

    return Effect.gen(function* () {
      const live = yield* Layout.Live;
      const states = yield* live(target).pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* TestClock.adjust("3 seconds");
      assert.deepStrictEqual(
        [...(yield* Fiber.join(states))].map(({ _tag }) => _tag),
        ["Nowhere", "File"],
      );
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  for (const [status, code, tag] of [
    [409, "layout-in-notebook", "InNotebook"],
    [403, "layout-not-shared", "Nowhere"],
  ] as const) {
    it.effect(`stops reading after ${code}`, () => {
      const { asked, layer } = answering([() => refusal(status, code)]);

      return Effect.gen(function* () {
        const live = yield* Layout.Live;
        const states = yield* Stream.runCollect(live(target));
        assert.deepStrictEqual(
          [...states].map(({ _tag }) => _tag),
          [tag],
        );
        assert.strictEqual(asked(), 1);
      }).pipe(Effect.provide(layer));
    });
  }
});
