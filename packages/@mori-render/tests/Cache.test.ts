/**
 * The render cache against its model in `specs/Cache.tla.ts`: lookups of one picture
 * share one computation, which stops with the last of them, a failed or partial one is
 * tried again, and memory and disk keep the most recently used pictures.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Deferred, Effect, Exit, Fiber, Schema } from "effect";
import * as Cache from "../src/Cache.ts";

type Request = "q1" | "q2";

const picture = (key: string): Cache.Picture => ({
  metadata: { key },
  mimeType: "image/png",
  data: new TextEncoder().encode(key),
});

/** Lets the event loop go around once. */
const turn = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

/** Lets every forked fiber run until it waits. */
const settle = Effect.gen(function* () {
  for (let round = 0; round < 10; round++) {
    yield* turn;
  }
});

/** How a test ends a computation: with a whole or a partial picture, or a failure. */
type Ending = "whole" | "partial" | "failed";

/** A computation per key that waits until the test ends it, and counts the stopped ones. */
const fake = Effect.sync(() => {
  const pending = new Map<string, Deferred.Deferred<Ending>>();
  const counts = { computes: 0, stopped: 0 };
  return {
    counts,
    pending,
    compute: (key: string) =>
      Effect.gen(function* () {
        counts.computes += 1;
        const done = yield* Deferred.make<Ending>();
        pending.set(key, done);
        const ending = yield* Deferred.await(done);
        return ending === "failed"
          ? yield* Effect.fail("no picture")
          : { picture: picture(key), keep: ending === "whole" };
      }).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            counts.stopped += 1;
          }),
        ),
      ),
    /** Waits until the computation of `key` runs. */
    drawing: (key: string) =>
      Effect.gen(function* () {
        while (!pending.has(key)) {
          yield* turn;
        }
      }),
    settle: (key: string, ending: Ending) =>
      Effect.suspend(() => {
        const done = pending.get(key);
        pending.delete(key);
        return done === undefined ? Effect.void : Deferred.succeed(done, ending);
      }),
  };
});

/** Waits until `check` holds, checking each millisecond for up to five seconds. */
const until = (check: Effect.Effect<boolean>) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 5000; attempt++) {
      if (yield* check) {
        return;
      }
      yield* Effect.sleep("1 millis");
    }
    return yield* Effect.die(new Error("The cache never reached the awaited state"));
  });

const temporary = Effect.acquireRelease(
  Effect.promise(() => NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-cache-"))),
  (directory) =>
    Effect.promise(() => NodeFs.rm(directory, { recursive: true, force: true })),
);

/** The keys kept on disk. */
const onDisk = (directory: string) =>
  Effect.promise(async () =>
    (await NodeFs.readdir(directory))
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .toSorted(),
  );

describe("the render cache", () => {
  it.live("computes a picture once for lookups that arrive together", () =>
    Effect.gen(function* () {
      // The trace tla-ts found when a lookup didn't join the computation in flight.
      const directory = yield* temporary;
      const cache = yield* Cache.make({ directory });
      const { counts, compute, settle: finish, drawing } = yield* fake;
      const first = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* drawing("k1");
      const second = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* settle;
      yield* finish("k1", "whole");
      expect(yield* Fiber.join(first)).toMatchObject({ cached: false });
      expect(yield* Fiber.join(second)).toMatchObject({ cached: true });
      expect(counts.computes).toBe(1);
      expect(yield* onDisk(directory)).toEqual(["k1"]);
    }).pipe(Effect.scoped),
  );

  it.live("tries a failed picture again", () =>
    Effect.gen(function* () {
      const cache = yield* Cache.make();
      const { counts, compute, settle: finish, drawing } = yield* fake;
      const failing = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* drawing("k1");
      yield* finish("k1", "failed");
      expect(yield* Effect.flip(Fiber.join(failing))).toBe("no picture");
      const retry = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* drawing("k1");
      yield* finish("k1", "whole");
      expect(yield* Fiber.join(retry)).toMatchObject({ cached: false });
      expect(counts.computes).toBe(2);
    }),
  );

  it.live("answers another process's picture from the disk", () =>
    Effect.gen(function* () {
      const directory = yield* temporary;
      const { compute, settle: finish, drawing } = yield* fake;
      const writer = yield* Cache.make({ directory });
      const drawn = yield* Effect.forkChild(writer.lookup("k1", compute("k1")));
      yield* drawing("k1");
      yield* finish("k1", "whole");
      yield* Fiber.join(drawn);
      const reader = yield* Cache.make({ directory });
      const kept = yield* reader.lookup("k1", Effect.die("computed again"));
      expect(kept).toMatchObject({
        cached: true,
        picture: { metadata: { key: "k1" } },
      });
      expect(new TextDecoder().decode(kept.picture.data)).toBe("k1");
    }).pipe(Effect.scoped),
  );

  it.effect("forgets a flight entry when the initiating caller is interrupted", () =>
    Effect.gen(function* () {
      const cache = yield* Cache.make();
      const started = yield* Deferred.make<void>();
      const first = yield* Effect.forkChild(
        cache.lookup(
          "k-int",
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
        ),
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(first);
      expect((yield* cache.status).flight).toEqual([]);
      const picture = {
        metadata: { key: "k-int" },
        mimeType: "image/png",
        data: new TextEncoder().encode("recovered"),
      };
      const next = yield* cache.lookup(
        "k-int",
        Effect.succeed({ picture, keep: true }),
      );
      expect(next).toEqual({ picture, cached: false });
    }),
  );

  it.effect("keeps computing for the lookups that stay when one leaves", () =>
    Effect.gen(function* () {
      // The trace tla-ts found when every lookup that left stopped the computation.
      const cache = yield* Cache.make();
      const { counts, compute, settle: finish, drawing } = yield* fake;
      const first = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* drawing("k1");
      const second = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* settle;
      yield* Fiber.interrupt(first);
      expect((yield* cache.status).flight).toEqual(["k1"]);
      yield* finish("k1", "whole");
      expect((yield* Fiber.join(second)).picture.metadata).toEqual({ key: "k1" });
      expect(counts).toEqual({ computes: 1, stopped: 0 });
    }),
  );

  it.effect("computes again while a stopped computation is still closing", () =>
    Effect.gen(function* () {
      // The trace tla-ts found when a stopped computation cleared its key from flight.
      const cache = yield* Cache.make();
      const closing = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const slow = Effect.andThen(
        Deferred.succeed(started, undefined),
        Effect.never,
      ).pipe(Effect.onInterrupt(() => Deferred.await(closing)));
      const first = yield* Effect.forkChild(cache.lookup("k1", slow));
      yield* Deferred.await(started);
      const leaving = yield* Effect.forkChild(Fiber.interrupt(first));
      while ((yield* cache.status).flight.length > 0) {
        yield* Effect.yieldNow;
      }
      const { counts, compute, settle: finish, drawing } = yield* fake;
      const second = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* drawing("k1");
      yield* Deferred.succeed(closing, undefined);
      yield* Fiber.join(leaving);
      expect((yield* cache.status).flight).toEqual(["k1"]);
      const third = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* settle;
      yield* finish("k1", "whole");
      yield* Fiber.join(second);
      expect(yield* Fiber.join(third)).toMatchObject({ cached: true });
      expect(counts.computes).toBe(1);
    }),
  );

  it.live("hands on a partial picture without keeping it", () =>
    Effect.gen(function* () {
      const directory = yield* temporary;
      const cache = yield* Cache.make({ directory });
      const { compute, settle: finish, drawing } = yield* fake;
      const partial = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* drawing("k1");
      yield* finish("k1", "partial");
      expect((yield* Fiber.join(partial)).picture.metadata).toEqual({ key: "k1" });
      expect((yield* cache.status).memory).toEqual([]);
      expect(yield* onDisk(directory)).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

/** Whether a lookup has its answer. */
const ended = (fiber: Fiber.Fiber<Cache.Answer, string>) =>
  Fiber.await(fiber).pipe(
    Effect.timeoutOption("1 millis"),
    Effect.map((exit) => exit._tag === "Some"),
  );

describe("the render cache against its model", () => {
  const commands = [
    ...(["q1", "q2"] as const).flatMap((request) => [
      { _tag: "Lookup", request, key: "k1" } as const,
      { _tag: "Lookup", request, key: "k2" } as const,
      { _tag: "Leave", request } as const,
    ]),
    ...(["k1", "k2"] as const).flatMap((key) =>
      (["whole", "partial", "failed"] as const).map(
        (ending) => ({ _tag: "Finish", key, ending }) as const,
      ),
    ),
    { _tag: "Elsewhere", key: "k1" } as const,
    { _tag: "Elsewhere", key: "k2" } as const,
  ];
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: commands.length - 1 })),
    ),
    (index) => commands[index] ?? ({ _tag: "Leave", request: "q1" } as const),
  );

  it.live.prop(
    "computes, stops, keeps, and answers pictures as the model does",
    { steps: Arbitrary.array(command, { minLength: 4, maxLength: 12 }) },
    ({ steps }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(fresh);
        const directory = yield* temporary;
        const cache = yield* Cache.make({ directory, entries: 1, diskEntries: 1 });
        const { counts, pending, compute, settle: finish } = yield* fake;
        const fibers = new Map<Request, Fiber.Fiber<Cache.Answer, string>>();
        const asks = { q1: 0, q2: 0 };
        let elsewhere = false;
        for (const step of steps) {
          switch (step._tag) {
            case "Lookup": {
              const { request, key } = step;
              if (fibers.has(request) || asks[request] >= (request === "q1" ? 2 : 1)) {
                continue;
              }
              asks[request] += 1;
              const joins = (yield* cache.status).flight.includes(key);
              const fiber = yield* Effect.forkChild(cache.lookup(key, compute(key)));
              fibers.set(request, fiber);
              // A lookup that joins a computation only waits on it. Any other reads the
              // disk first, then answers from it or starts drawing.
              yield* joins
                ? settle
                : until(Effect.map(ended(fiber), (done) => done || pending.has(key)));
              model.lookup(request, key);
              model.restored(key);
              model.missed(key);
              break;
            }
            case "Finish": {
              const { key, ending } = step;
              if (!pending.has(key)) {
                continue;
              }
              yield* finish(key, ending);
              yield* until(
                Effect.map(cache.status, ({ flight }) => !flight.includes(key)),
              );
              const land = {
                whole: model.drew,
                partial: model.drewPartly,
                failed: model.failed,
              };
              land[ending](key);
              break;
            }
            case "Leave": {
              const fiber = fibers.get(step.request);
              if (fiber === undefined) {
                continue;
              }
              fibers.delete(step.request);
              yield* Fiber.interrupt(fiber);
              for (const key of pending.keys()) {
                if (!(yield* cache.status).flight.includes(key)) {
                  pending.delete(key);
                }
              }
              model.leave(step.request);
              for (const computation of [1, 2, 3] as const) {
                model.stopped(computation);
              }
              break;
            }
            case "Elsewhere": {
              if (elsewhere) {
                continue;
              }
              elsewhere = true;
              const { key } = step;
              const other = yield* Cache.make({ directory, diskEntries: 1 });
              // The disk trims by last use, which it records to the millisecond.
              yield* Effect.sleep("5 millis");
              yield* other.lookup(
                key,
                Effect.succeed({ picture: picture(key), keep: true }),
              );
              yield* Effect.sleep("5 millis");
              model.keptElsewhere(key);
              break;
            }
          }
          // Checks what each ended lookup got against the model, then resets it.
          for (const [request, fiber] of fibers) {
            const answered = model.observe().got[request === "q1" ? 0 : 1];
            if (answered === "none") {
              expect(yield* ended(fiber)).toBe(false);
              continue;
            }
            const exit = yield* Fiber.await(fiber);
            expect(Exit.isSuccess(exit)).toBe(answered !== "failed");
            fibers.delete(request);
            model.reset(request);
          }
          const status = yield* cache.status;
          const observed = model.observe();
          expect({
            computes: counts.computes,
            memory: status.memory,
            disk: yield* onDisk(directory),
            flight: [...status.flight].toSorted(),
          }).toEqual({
            computes: observed.computes,
            memory: observed.memory,
            disk: observed.disk.toSorted(),
            flight: observed.flight,
          });
        }
        for (const fiber of fibers.values()) {
          yield* Fiber.interrupt(fiber);
        }
      }).pipe(Effect.scoped),
    { arbitrary: { runs: 50 } },
  );
});

const fresh = () => {
  vi.resetModules();

  return import("../specs/Cache.tla.ts");
};
