/**
 * The shared browser's lifecycle against its model in `specs/Browser.tla.ts`: renders
 * share one install and one launch, wait in a bounded queue, give up their page when they
 * leave, the idle timer closes only an unused browser, and a browser that exits on its
 * own is launched again.
 */
import { describe, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Deferred, Effect, Exit, Fiber, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import * as Browser from "../src/Browser.ts";
import { RenderProblem } from "../src/Problem.ts";
import type * as Raster from "../src/Raster.ts";

type Render = "r1" | "r2" | "r3";

const image: Raster.Image = {
  png: new Uint8Array(),
  width: 1,
  height: 1,
  scale: 1,
  clipped: false,
  next: null,
  total: 1,
  missing: [],
};
const page: Raster.Page = { html: "", state: {} };
const options: Raster.Options = { width: 720, scale: 2, theme: "light", offset: 0 };

/**
 * A driver whose browser is missing until installed, whose captures wait until the
 * test lets them finish, and whose browsers the test can make exit.
 */
const fake = Effect.sync(() => {
  const counts = { installs: 0, abandoned: 0, launches: 0, closes: 0, stopped: 0 };
  let installed = false;
  let installing: Deferred.Deferred<void> | undefined;
  let launching: Deferred.Deferred<void, RenderProblem> | undefined;
  const captures: Array<Deferred.Deferred<void>> = [];
  const exits: Array<Deferred.Deferred<void>> = [];
  const driver: Browser.Driver = {
    install: Effect.gen(function* () {
      counts.installs += 1;
      if (installing !== undefined) {
        yield* Deferred.await(installing).pipe(
          Effect.onInterrupt(() => Effect.sync(() => (counts.abandoned += 1))),
        );
      }
      installed = true;
    }),
    launch: Effect.gen(function* () {
      if (!installed) {
        return yield* new Browser.Missing({ detail: "not installed" });
      }
      if (launching !== undefined) {
        yield* Deferred.await(launching);
      }
      counts.launches += 1;
      const exit = yield* Deferred.make<void>();
      exits.push(exit);
      return {
        capture: () =>
          Effect.gen(function* () {
            const done = yield* Deferred.make<void>();
            captures.push(done);
            yield* Deferred.await(done).pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  counts.stopped += 1;
                  captures.splice(captures.indexOf(done), 1);
                }),
              ),
            );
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
    /** Makes installs wait until the effect it answers runs. */
    slowInstall: Effect.sync(() => {
      const gate = Deferred.makeUnsafe<void>();
      installing = gate;
      return Deferred.succeed(gate, undefined);
    }),
    /** Makes launches wait for the next {@link launched}. */
    slowLaunch: Effect.sync(() => {
      launching = Deferred.makeUnsafe();
    }),
    /** Ends the launch under way, and makes the next one wait again. */
    launched: (exit: Exit.Exit<void, RenderProblem>) =>
      Effect.suspend(() => {
        const under = launching;
        launching = Deferred.makeUnsafe();
        return under === undefined ? Effect.void : Deferred.done(under, exit);
      }),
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
        expect(counts).toMatchObject({ installs: 1, launches: 1, closes: 0 });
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
      expect(counts).toMatchObject({ installs: 1, launches: 1, closes: 0 });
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

  it.effect("stops the capture of a render that leaves and draws the next", () =>
    Effect.gen(function* () {
      const { driver, counts, finish } = yield* fake;
      const browser = yield* Browser.make(driver, { pages: 1 });
      const first = yield* Effect.forkChild(browser.page(page, options));
      yield* settle;
      const waiting = yield* Effect.forkChild(browser.page(page, options));
      const second = yield* Effect.forkChild(browser.page(page, options));
      yield* settle;
      yield* Fiber.interrupt(waiting);
      expect((yield* browser.status).users).toBe(2);
      yield* Fiber.interrupt(first);
      yield* settle;
      expect(counts.stopped).toBe(1);
      yield* finish;
      expect(yield* Fiber.join(second)).toBe(image);
      expect((yield* browser.status).users).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a render past the queue, and one that waited too long", () =>
    Effect.gen(function* () {
      const { driver, counts, finish } = yield* fake;
      const browser = yield* Browser.make(driver, {
        pages: 1,
        queue: 1,
        wait: "5 seconds",
        deadline: "20 seconds",
      });
      const drawing = yield* Effect.forkChild(browser.page(page, options));
      const waiting = yield* Effect.forkChild(Effect.flip(browser.page(page, options)));
      yield* settle;
      const refused = yield* Effect.flip(browser.page(page, options));
      expect(refused).toMatchObject({ title: "The renderer is busy", status: 503 });
      yield* TestClock.adjust("6 seconds");
      expect(yield* Fiber.join(waiting)).toMatchObject({
        title: "The renderer is busy",
        detail: "No page was free within 5s.",
      });
      // Its place is free again, and the capture under way goes on.
      const next = yield* Effect.forkChild(browser.page(page, options));
      yield* settle;
      yield* finish;
      expect(yield* Fiber.join(drawing)).toBe(image);
      // A capture that never ends gives its page back at the deadline.
      const late = yield* Effect.forkChild(Effect.flip(Fiber.join(next)));
      yield* TestClock.adjust("21 seconds");
      expect((yield* Fiber.join(late)).title).toBe("The render took too long");
      expect(counts.stopped).toBe(1);
      expect((yield* browser.status).users).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "lets a render leave while the browser installs, and keeps installing",
    () =>
      Effect.gen(function* () {
        const { driver, counts, finish, slowInstall } = yield* fake;
        const installed = yield* slowInstall;
        const browser = yield* Browser.make(driver, { pages: 1, queue: 0 });
        const first = yield* Effect.forkChild(browser.page(page, options));
        yield* settle;
        const leaving = yield* Effect.forkChild(Fiber.interrupt(first));
        yield* settle;
        expect(leaving.pollUnsafe()).toBeDefined();
        // Its place is free, and the next render joins the same install.
        const second = yield* Effect.forkChild(browser.page(page, options));
        yield* settle;
        yield* installed;
        yield* settle;
        yield* finish;
        expect(yield* Fiber.join(second)).toBe(image);
        expect(counts).toMatchObject({ installs: 1, abandoned: 0, launches: 1 });
      }).pipe(Effect.scoped),
  );

  it.effect("closes a browser whose renders all left before it launched", () =>
    Effect.gen(function* () {
      const { driver, counts, slowInstall } = yield* fake;
      const installed = yield* slowInstall;
      const browser = yield* Browser.make(driver, { idle: "60 seconds" });
      const only = yield* Effect.forkChild(browser.page(page, options));
      yield* settle;
      yield* Effect.forkChild(Fiber.interrupt(only));
      yield* settle;
      yield* installed;
      yield* settle;
      expect(yield* browser.status).toMatchObject({ phase: "open", users: 0 });
      yield* TestClock.adjust("61 seconds");
      yield* settle;
      expect((yield* browser.status).phase).toBe("closed");
      expect(counts.closes).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("stops an install when its scope closes", () =>
    Effect.gen(function* () {
      const { driver, counts, slowInstall } = yield* fake;
      const installed = yield* slowInstall;
      const scope = yield* Scope.make();
      const browser = yield* Browser.make(driver).pipe(Scope.provide(scope));
      const render = yield* Effect.forkChild(Effect.exit(browser.page(page, options)));
      yield* settle;
      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void));
      yield* settle;
      const closed = closing.pollUnsafe() !== undefined;
      yield* installed;
      expect(closed).toBe(true);
      expect(Exit.isFailure(yield* Fiber.join(render))).toBe(true);
      expect(counts).toMatchObject({ abandoned: 1, launches: 0 });
    }).pipe(Effect.scoped),
  );

  it.effect("launches no browser once its scope closed", () =>
    Effect.gen(function* () {
      const { driver, counts, finish } = yield* fake;
      const scope = yield* Scope.make();
      const browser = yield* Browser.make(driver).pipe(Scope.provide(scope));
      yield* Scope.close(scope, Exit.void);
      const late = yield* Effect.forkChild(Effect.exit(browser.page(page, options)));
      yield* settle;
      yield* finish;
      expect(Exit.isFailure(yield* Fiber.join(late))).toBe(true);
      expect(counts.launches).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("fails every render that waits for a launch that failed", () =>
    Effect.gen(function* () {
      const { driver, counts, finish } = yield* fake;
      const failure = new RenderProblem({ title: "No", detail: "no", next: "no" });
      let broken = true;
      const browser = yield* Browser.make({
        ...driver,
        launch: Effect.suspend(() =>
          broken ? Effect.andThen(Effect.sleep("1 second"), failure) : driver.launch,
        ),
      });
      const renders = yield* Effect.forkChild(
        Effect.all(
          [1, 2, 3].map(() => Effect.flip(browser.page(page, options))),
          { concurrency: "unbounded" },
        ),
      );
      yield* settle;
      yield* TestClock.adjust("1 second");
      yield* settle;
      expect(renders.pollUnsafe()).toEqual(Exit.succeed([failure, failure, failure]));
      broken = false;
      const next = yield* Effect.forkChild(browser.page(page, options));
      yield* settle;
      yield* finish;
      expect(yield* Fiber.join(next)).toBe(image);
      expect(counts.launches).toBe(1);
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
    { _tag: "Start", render: "r3" } as const,
    { _tag: "Leave", render: "r1" } as const,
    { _tag: "Leave", render: "r2" } as const,
    { _tag: "Opened" } as const,
    { _tag: "Opened" } as const,
    { _tag: "Failed" } as const,
    { _tag: "Finish" } as const,
    { _tag: "Tick" } as const,
    { _tag: "Exit" } as const,
    { _tag: "Close" } as const,
  ];
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: commands.length - 1 })),
    ),
    (index) => commands[index] ?? ({ _tag: "Tick" } as const),
  );
  const generations = [1, 2, 3] as const;

  it.effect.prop(
    "opens, shares, and closes the browser as the model does",
    { steps: Arbitrary.array(command, { maxLength: 24 }) },
    ({ steps }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(fresh);
        const { driver, counts, finish, exit, slowLaunch, launched } = yield* fake;
        yield* slowLaunch;
        const scope = yield* Scope.make();
        const browser = yield* Browser.make(driver, {
          pages: 1,
          queue: 1,
          wait: "1 hour",
          idle: "60 seconds",
          deadline: "1 hour",
        }).pipe(Scope.provide(scope));
        // The renders let in, oldest first: once the browser is open, the oldest one
        // captures, as one page permit lets it. A render that waits for the browser to open
        // is not in line for a page yet.
        let flight: Array<{
          render: Render;
          fiber: Fiber.Fiber<Raster.Image, unknown>;
          waits: boolean;
        }> = [];
        const started = new Set<Render>();
        let opening = false;
        let failed = false;
        let exited = false;
        let closed = false;
        let refused = 0;
        const settled = () => {
          for (const { render } of flight) {
            model.capture(render);
          }
        };
        /** The renders that waited for a browser that did not open all fail. */
        const abandoned = Effect.gen(function* () {
          opening = false;
          const waiting = flight.filter(({ waits }) => waits);
          flight = flight.filter(({ waits }) => !waits);
          for (const { render, fiber } of waiting) {
            expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true);
            model.release(render);
          }
        });

        for (const step of steps) {
          switch (step._tag) {
            case "Start": {
              if (started.has(step.render)) {
                break;
              }
              started.add(step.render);
              const { launches } = counts;
              const fiber = yield* Effect.forkChild(browser.page(page, options));
              yield* settle;
              model.acquire(step.render);
              if (flight.length === 2 || closed) {
                expect(yield* Effect.flip(Fiber.join(fiber))).toMatchObject({
                  status: 503,
                });
                refused += flight.length === 2 ? 1 : 0;
                expect(counts.launches).toBe(launches);
                break;
              }
              opening ||= (yield* browser.status).phase === "closed";
              flight.push({ render: step.render, fiber, waits: opening });
              settled();
              break;
            }
            case "Leave": {
              const leaving = flight.find((entry) => entry.render === step.render);
              if (leaving === undefined) {
                break;
              }
              flight = flight.filter((entry) => entry !== leaving);
              yield* Fiber.interrupt(leaving.fiber);
              yield* settle;
              model.leave(leaving.render);
              model.release(leaving.render);
              settled();
              break;
            }
            case "Opened":
              if (opening) {
                opening = false;
                for (const entry of flight) {
                  entry.waits = false;
                }
                yield* launched(Exit.void);
                yield* settle;
                generations.forEach((generation) => model.opened(generation));
                settled();
              }
              break;
            case "Failed":
              if (opening && !failed) {
                failed = true;
                yield* launched(
                  Exit.fail(new RenderProblem({ title: "No", detail: "", next: "" })),
                );
                yield* settle;
                generations.forEach((generation) => model.failed(generation));
                yield* abandoned;
              }
              break;
            case "Finish": {
              const oldest = flight.find(({ waits }) => !waits);
              if (oldest === undefined) {
                break;
              }
              flight = flight.filter((entry) => entry !== oldest);
              yield* finish;
              yield* Fiber.join(oldest.fiber);
              yield* settle;
              model.captured(oldest.render);
              model.release(oldest.render);
              settled();
              break;
            }
            case "Tick":
              yield* TestClock.adjust("61 seconds");
              yield* settle;
              model.closeIdle();
              generations.forEach((generation) => model.exited(generation));
              break;
            case "Exit":
              if (!exited && (yield* browser.status).phase === "open") {
                exited = true;
                yield* exit;
                yield* settle;
                model.crash();
                generations.forEach((generation) => model.exited(generation));
              }
              break;
            case "Close":
              if (!closed) {
                closed = true;
                yield* Scope.close(scope, Exit.void);
                yield* settle;
                model.close();
                if (opening) {
                  yield* abandoned;
                }
              }
              break;
          }
          const status = yield* browser.status;
          expect({
            phase: status.phase,
            users: status.users,
            installs: status.installs,
            launches: status.launches,
            refused,
          }).toEqual(model.observe());
        }
        for (const entry of flight) {
          yield* Fiber.interrupt(entry.fiber);
        }
        yield* Scope.close(scope, Exit.void);
      }),
    // Most sequences are short by default, and an idle close takes four steps to reach.
    { timeout: 30_000, arbitrary: { runs: 400, size: 24, seed: 11 } },
  );
});

const fresh = () => {
  vi.resetModules();

  return import("../specs/Browser.tla.ts");
};
