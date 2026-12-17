/**
 * The shared browser's lifecycle against its model in `specs/Browser.tla.ts`: renders
 * share one install and one launch, the idle timer closes only an unused browser, and
 * a browser that exits on its own is launched again.
 */
import { describe, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Deferred, Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import * as Browser from "../src/Browser.ts";
import type * as Raster from "../src/Raster.ts";

type Render = "r1" | "r2";

const image: Raster.Image = {
  png: new Uint8Array(),
  width: 1,
  height: 1,
  scale: 1,
  clipped: false,
  next: null,
  total: 1,
};
const page: Raster.Page = { html: "", state: {} };
const options: Raster.Options = { width: 720, scale: 2, theme: "light", offset: 0 };

/**
 * A driver whose browser is missing until installed, whose captures wait until the
 * test lets them finish, and whose browsers the test can make exit.
 */
const fake = Effect.sync(() => {
  const counts = { installs: 0, launches: 0, closes: 0 };
  let installed = false;
  const captures: Array<Deferred.Deferred<void>> = [];
  const exits: Array<Deferred.Deferred<void>> = [];
  const driver: Browser.Driver = {
    install: Effect.sync(() => {
      counts.installs += 1;
      installed = true;
    }),
    launch: Effect.gen(function* () {
      if (!installed) {
        return yield* new Browser.Missing({ detail: "not installed" });
      }
      counts.launches += 1;
      const exit = yield* Deferred.make<void>();
      exits.push(exit);
      return {
        capture: () =>
          Effect.gen(function* () {
            const done = yield* Deferred.make<void>();
            captures.push(done);
            yield* Deferred.await(done);
            return image;
          }),
        close: Effect.sync(() => {
          counts.closes += 1;
        }),
        exited: Deferred.await(exit),
      } satisfies Browser.Instance;
    }),
  };
  return {
    driver,
    counts,
    /** Lets the oldest waiting capture finish. */
    finish: Effect.suspend(() => {
      const next = captures.shift();
      return next === undefined ? Effect.void : Deferred.succeed(next, undefined);
    }),
    /** Makes the newest browser exit. */
    exit: Effect.suspend(() => {
      const last = exits.at(-1);
      return last === undefined ? Effect.void : Deferred.succeed(last, undefined);
    }),
  };
});

/** Lets every forked fiber run until it waits. */
const settle = Effect.gen(function* () {
  for (let round = 0; round < 20; round++) {
    yield* Effect.yieldNow;
  }
});

describe("the shared browser", () => {
  it.effect(
    "keeps a browser that a render took again before its idle timer fired",
    () =>
      Effect.gen(function* () {
        // The trace tla-ts found when closeIdle ignored the browser's users.
        const { driver, counts, finish } = yield* fake;
        const browser = yield* Browser.make(driver, {
          pages: 1,
          idle: "60 seconds",
          deadline: "1 hour",
        });
        const first = yield* Effect.forkChild(browser.page(page, options));
        yield* settle;
        yield* finish;
        yield* Fiber.join(first);
        const second = yield* Effect.forkChild(browser.page(page, options));
        yield* settle;
        expect(yield* browser.status).toMatchObject({ phase: "open", users: 1 });
        yield* TestClock.adjust("61 seconds");
        yield* settle;
        expect(yield* browser.status).toMatchObject({ phase: "open", users: 1 });
        yield* finish;
        expect(yield* Fiber.join(second)).toBe(image);
        expect(counts).toEqual({ installs: 1, launches: 1, closes: 0 });
        yield* TestClock.adjust("61 seconds");
        yield* settle;
        expect(yield* browser.status).toMatchObject({ phase: "closed", users: 0 });
        expect(counts.closes).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect("installs and launches once for renders that arrive together", () =>
    Effect.gen(function* () {
      const { driver, counts, finish } = yield* fake;
      const browser = yield* Browser.make(driver, { pages: 2 });
      const renders = yield* Effect.forkChild(
        Effect.all([browser.page(page, options), browser.page(page, options)], {
          concurrency: "unbounded",
        }),
      );
      yield* settle;
      expect(yield* browser.status).toMatchObject({
        users: 2,
        installs: 1,
        launches: 1,
      });
      yield* finish;
      yield* finish;
      yield* Fiber.join(renders);
      expect(counts).toEqual({ installs: 1, launches: 1, closes: 0 });
    }).pipe(Effect.scoped),
  );

  it.effect("launches again after the browser exits on its own", () =>
    Effect.gen(function* () {
      const { driver, counts, finish, exit } = yield* fake;
      const browser = yield* Browser.make(driver);
      const first = yield* Effect.forkChild(browser.page(page, options));
      yield* settle;
      yield* finish;
      yield* Fiber.join(first);
      yield* exit;
      yield* settle;
      expect((yield* browser.status).phase).toBe("closed");
      const second = yield* Effect.forkChild(browser.page(page, options));
      yield* settle;
      yield* finish;
      yield* Fiber.join(second);
      expect(counts.launches).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("resets the idle window when another render reuses the warm browser", () =>
    Effect.gen(function* () {
      const { driver, counts, finish } = yield* fake;
      const browser = yield* Browser.make(driver, { idle: "60 seconds" });
      const first = yield* Effect.forkChild(browser.page(page, options));
      yield* settle;
      yield* finish;
      yield* Fiber.join(first);
      yield* TestClock.adjust("50 seconds");
      const second = yield* Effect.forkChild(browser.page(page, options));
      yield* settle;
      yield* finish;
      yield* Fiber.join(second);
      yield* TestClock.adjust("20 seconds");
      expect(yield* browser.status).toMatchObject({ phase: "open", launches: 1 });
      expect(counts.closes).toBe(0);
      yield* TestClock.adjust("40 seconds");
      expect((yield* browser.status).phase).toBe("closed");
      expect(counts.closes).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("closes the browser with its scope", () =>
    Effect.gen(function* () {
      const { driver, counts, finish } = yield* fake;
      yield* Effect.gen(function* () {
        const browser = yield* Browser.make(driver);
        const render = yield* Effect.forkChild(browser.page(page, options));
        yield* settle;
        yield* finish;
        yield* Fiber.join(render);
      }).pipe(Effect.scoped);
      expect(counts.closes).toBe(1);
    }),
  );
});

describe("the shared browser against its model", () => {
  const commands = [
    { _tag: "Start", render: "r1" } as const,
    { _tag: "Start", render: "r2" } as const,
    { _tag: "Finish" } as const,
    { _tag: "Tick" } as const,
    { _tag: "Exit" } as const,
  ];
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: commands.length - 1 })),
    ),
    (index) => commands[index] ?? ({ _tag: "Tick" } as const),
  );

  it.effect.prop(
    "launches, shares, and closes the browser as the model does",
    { steps: Arbitrary.array(command, { maxLength: 24 }) },
    ({ steps }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(fresh);
        const { driver, finish, exit } = yield* fake;
        const browser = yield* Browser.make(driver, {
          pages: 1,
          idle: "60 seconds",
          deadline: "1 hour",
        });
        // The renders in flight, oldest first: the oldest one captures, as one page
        // permit lets it, and the fake finishes captures in that order.
        const flight: Array<{
          render: Render;
          fiber: Fiber.Fiber<Raster.Image, unknown>;
        }> = [];
        const runs = new Map<Render, number>([
          ["r1", 0],
          ["r2", 0],
        ]);
        let exited = false;

        for (const step of steps) {
          switch (step._tag) {
            case "Start": {
              if (
                flight.some((entry) => entry.render === step.render) ||
                (runs.get(step.render) ?? 0) >= 2
              ) {
                break;
              }
              const fiber = yield* Effect.forkChild(browser.page(page, options));
              flight.push({ render: step.render, fiber });
              yield* settle;
              model.acquire(step.render);
              model.capture(step.render);
              break;
            }
            case "Finish": {
              const oldest = flight.shift();
              if (oldest === undefined) {
                break;
              }
              yield* finish;
              yield* Fiber.join(oldest.fiber);
              yield* settle;
              model.captured(oldest.render);
              model.release(oldest.render);
              runs.set(oldest.render, (runs.get(oldest.render) ?? 0) + 1);
              for (const waiting of flight) {
                model.capture(waiting.render);
              }
              break;
            }
            case "Tick":
              yield* TestClock.adjust("61 seconds");
              yield* settle;
              for (const generation of [1, 2, 3, 4] as const) {
                model.closeIdle(generation);
              }
              break;
            case "Exit":
              if (!exited && (yield* browser.status).phase === "open") {
                exited = true;
                yield* exit;
                yield* settle;
                model.exited();
              }
              break;
          }
          const status = yield* browser.status;
          expect({
            phase: status.phase,
            users: status.users,
            installs: status.installs,
            launches: status.launches,
          }).toEqual(model.observe());
        }
        for (const entry of flight) {
          yield* Fiber.interrupt(entry.fiber);
        }
      }).pipe(Effect.scoped),
  );
});

const fresh = () => {
  vi.resetModules();

  return import("../specs/Browser.tla.ts");
};
