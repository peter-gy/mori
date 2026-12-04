/**
 * The render cache against its model in `specs/Cache.tla.ts`: lookups of one picture
 * share one computation, a failed one is tried again, and memory and disk keep the
 * most recently used pictures.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Deferred, Effect, Fiber, Schema } from "effect";
import * as Cache from "../src/Cache.ts";

type Request = "q1" | "q2";
type Key = "k1" | "k2";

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
});

describe("the render cache against its model", () => {
  const commands = [
    ...(["q1", "q2"] as const).flatMap((request) =>
      (["k1", "k2"] as const).map((key) => ({ _tag: "Lookup", request, key }) as const),
    ),
    ...(["k1", "k2"] as const).flatMap((key) => [
      { _tag: "Finish", key, ok: true } as const,
      { _tag: "Finish", key, ok: false } as const,
    ]),
  ];
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: commands.length - 1 })),
    ),
    (index) => commands[index] ?? ({ _tag: "Finish", key: "k1", ok: true } as const),
  );

  it.live.prop(
    "computes, keeps, and answers pictures as the model does",
    { steps: Arbitrary.array(command, { maxLength: 10 }) },
    ({ steps }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(fresh);
        const directory = yield* temporary;
        const cache = yield* Cache.make({ directory, entries: 1, diskEntries: 1 });
        const { counts, compute, settle: finish } = yield* fake;
        const fibers = new Map<
          Request,
          { key: Key; fiber: Fiber.Fiber<unknown, unknown> }
        >();
        const asks = new Map<Request, number>([
          ["q1", 0],
          ["q2", 0],
        ]);
        /** Collects requests whose lookups ended, as the model's `reset`. */
        const collect = Effect.gen(function* () {
          for (const [request, entry] of fibers) {
            const ended = yield* Fiber.await(entry.fiber).pipe(
              Effect.timeoutOption("1 millis"),
            );
            if (ended._tag === "Some") {
              fibers.delete(request);
              model.reset(request);
            }
          }
        });

        for (const step of steps) {
          if (step._tag === "Lookup") {
            if (fibers.has(step.request) || (asks.get(step.request) ?? 0) >= 2) {
              continue;
            }
            asks.set(step.request, (asks.get(step.request) ?? 0) + 1);
            const fiber = yield* Effect.forkChild(
              cache.lookup(step.key, compute(step.key)),
            );
            fibers.set(step.request, { key: step.key, fiber });
            yield* settle;
            model.lookup(step.request, step.key);
          } else {
            yield* finish(step.key, step.ok);
            yield* settle;
            if (step.ok) {
              model.computed(step.key);
            } else {
              model.failed(step.key);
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
            memory: observed.memory,
            disk: observed.disk.toSorted(),
            flight: observed.flight,
          });
        }
        for (const entry of fibers.values()) {
          yield* Fiber.interrupt(entry.fiber);
        }
      }).pipe(Effect.scoped),
    { arbitrary: { runs: 25 } },
  );
});

const fresh = () => {
  vi.resetModules();

  return import("../specs/Cache.tla.ts");
};
