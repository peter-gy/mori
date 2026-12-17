/**
 * The render cache against its model in `specs/Cache.tla.ts`: lookups of one picture
 * share one computation, a failed one is tried again, memory and disk keep the most
 * recently used pictures, and a frame's picture follows a canvas patch.
 */
import * as NodeCrypto from "node:crypto";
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

/** A computation per key that waits until the test finishes or fails it. */
const fake = Effect.sync(() => {
  const pending = new Map<string, Deferred.Deferred<void, string>>();
  const counts = { computes: 0 };
  return {
    counts,
    pending,
    compute: (key: string) =>
      Effect.gen(function* () {
        counts.computes += 1;
        const done = yield* Deferred.make<void, string>();
        pending.set(key, done);
        yield* Deferred.await(done);
        return picture(key);
      }),
    settle: (key: string, ok: boolean) =>
      Effect.suspend(() => {
        const done = pending.get(key);
        pending.delete(key);
        return done === undefined
          ? Effect.void
          : ok
            ? Deferred.succeed(done, undefined)
            : Deferred.fail(done, "no picture");
      }),
  };
});

/** Lets every forked fiber run until it waits. */
const settle = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    }),
);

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
      const { counts, compute, settle: finish } = yield* fake;
      const first = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* settle;
      const second = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* settle;
      yield* finish("k1", true);
      expect(yield* Fiber.join(first)).toMatchObject({ cached: false });
      expect(yield* Fiber.join(second)).toMatchObject({ cached: true });
      expect(counts.computes).toBe(1);
      expect(yield* onDisk(directory)).toEqual(["k1"]);
    }).pipe(Effect.scoped),
  );

  it.live("tries a failed picture again", () =>
    Effect.gen(function* () {
      const cache = yield* Cache.make();
      const { counts, compute, settle: finish } = yield* fake;
      const failing = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* settle;
      yield* finish("k1", false);
      expect(yield* Effect.flip(Fiber.join(failing))).toBe("no picture");
      const retry = yield* Effect.forkChild(cache.lookup("k1", compute("k1")));
      yield* settle;
      yield* finish("k1", true);
      expect(yield* Fiber.join(retry)).toMatchObject({ cached: false });
      expect(counts.computes).toBe(2);
    }),
  );

  it.live("answers another process's picture from the disk", () =>
    Effect.gen(function* () {
      const directory = yield* temporary;
      const { compute, settle: finish } = yield* fake;
      const writer = yield* Cache.make({ directory });
      const drawn = yield* Effect.forkChild(writer.lookup("k1", compute("k1")));
      yield* settle;
      yield* finish("k1", true);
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
      const next = yield* cache.lookup("k-int", Effect.succeed(picture));
      expect(next).toEqual({ picture, cached: false });
    }),
  );
});

/** The digest Render files a picture under, of the key the model gives it. */
const digest = (key: string) =>
  NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 32);

describe("the render cache against its model", () => {
  type Width = 400 | 940;
  // A lookup may first patch the canvas, which widens the frame's tile once.
  const commands = [
    ...(["q1", "q2"] as const).flatMap((request) =>
      (["cell", "frame"] as const).flatMap((target) =>
        [false, true].map(
          (patch) => ({ _tag: "Lookup", request, target, patch }) as const,
        ),
      ),
    ),
    ...(["cell", "frame"] as const).flatMap((target) =>
      ([400, 940] as const).flatMap((at) => [
        { _tag: "Finish", target, at, ok: true } as const,
        { _tag: "Finish", target, at, ok: false } as const,
      ]),
    ),
  ];
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: commands.length - 1 })),
    ),
    (index) =>
      commands[index] ??
      ({ _tag: "Finish", target: "cell", at: 400, ok: true } as const),
  );

  it.live.prop(
    "computes, keeps, and answers pictures as the model does",
    { steps: Arbitrary.array(command, { minLength: 4, maxLength: 12 }) },
    ({ steps }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(fresh);
        const directory = yield* temporary;
        const cache = yield* Cache.make({ directory, entries: 1, diskEntries: 1 });
        const { counts, pending } = yield* fake;
        // The tile's width in the notebook the requests render.
        let width: Width = 400;
        const fibers = new Map<
          Request,
          {
            readonly target: "cell" | "frame";
            readonly asked: Width;
            readonly fiber: Fiber.Fiber<{ readonly picture: Cache.Picture }, string>;
          }
        >();
        const asks = new Map<Request, number>([
          ["q1", 0],
          ["q2", 0],
        ]);
        /** A computation that draws at the width the notebook has when it starts. */
        const draw = (key: string) =>
          Effect.gen(function* () {
            counts.computes += 1;
            const at = width;
            const done = yield* Deferred.make<void, string>();
            pending.set(key, done);
            yield* Deferred.await(done);
            return {
              metadata: { width: at },
              mimeType: "image/png",
              data: new Uint8Array(1),
            };
          });
        /** Checks what each ended lookup got against the model, then resets it. */
        const collect = Effect.gen(function* () {
          for (const [request, { target, asked, fiber }] of fibers) {
            const ended = yield* Fiber.await(fiber).pipe(
              Effect.timeoutOption("1 millis"),
            );
            if (ended._tag === "Some") {
              fibers.delete(request);
              const picture = Exit.isSuccess(ended.value)
                ? ended.value.value.picture.metadata
                : "failed";
              const index = request === "q1" ? 0 : 1;
              const answered = model.observe().got[index];
              expect(picture).toEqual(
                answered === "failed" ? "failed" : { width: answered },
              );
              // A frame's picture shows the tile as wide as it was when the lookup asked.
              if (target === "frame" && picture !== "failed") {
                expect(picture).toEqual({ width: asked });
              }
              model.reset(request);
            }
          }
        });

        for (const step of steps) {
          if (step._tag === "Lookup") {
            if (step.patch) {
              width = 940;
              model.configure();
            }
            if (fibers.has(step.request) || (asks.get(step.request) ?? 0) >= 2) {
              continue;
            }
            asks.set(step.request, (asks.get(step.request) ?? 0) + 1);
            const key = digest(model.keyOf(step.target, width));
            const joins = (yield* cache.status).flight.includes(key);
            const fiber = yield* Effect.forkChild(cache.lookup(key, draw(key)));
            fibers.set(step.request, { target: step.target, asked: width, fiber });
            // A lookup that joins a computation only waits on it. Any other reads the
            // disk first, then answers from it or starts computing.
            yield* joins
              ? settle
              : until(
                  Effect.map(
                    Fiber.await(fiber).pipe(Effect.timeoutOption("1 millis")),
                    (ended) => ended._tag === "Some" || pending.has(key),
                  ),
                );
            model.lookup(step.request, step.target);
          } else {
            const key = digest(model.keyOf(step.target, step.at));
            const done = pending.get(key);
            pending.delete(key);
            if (done !== undefined) {
              yield* step.ok
                ? Deferred.succeed(done, undefined)
                : Deferred.fail(done, "no picture");
            }
            // The lookups of the key end once the cache kept the picture on disk.
            for (const entry of fibers.values()) {
              if (digest(model.keyOf(entry.target, entry.asked)) === key) {
                yield* Fiber.await(entry.fiber);
              }
            }
            if (step.ok) {
              model.computed(step.target, step.at);
            } else {
              model.failed(step.target, step.at);
            }
          }
          yield* collect;
          const status = yield* cache.status;
          const observed = model.observe();
          expect({
            computes: counts.computes,
            memory: status.memory,
            disk: yield* onDisk(directory),
            flight: [...status.flight].toSorted(),
          }).toEqual({
            computes: observed.computes,
            memory: observed.memory.map(digest),
            disk: observed.disk.map(digest).toSorted(),
            flight: observed.flight.map(digest).toSorted(),
          });
        }
        for (const { fiber } of fibers.values()) {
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
