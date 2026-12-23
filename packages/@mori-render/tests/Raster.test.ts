/**
 * How many SVGs the rasterizer draws at once, with real resvg processes. The clock of a
 * test stands still while a process draws, so a wait ends only when the test moves it.
 */
import { expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import * as Raster from "../src/Raster.ts";

const square = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#167e6c"/></svg>`;

/** A rasterizer with one process and one place to wait, and how to draw with it. */
const single = Effect.gen(function* () {
  const raster = yield* Raster.make({
    page: () => Effect.die(new Error("No page draws here")),
    build: Effect.succeed("test"),
    processes: 1,
    queue: 1,
    wait: "5 seconds",
  });

  return raster.svg(square, { width: 40, scale: 1, theme: "light", offset: 0 });
});

const busy = { title: "The renderer is busy", status: 503 };

it.effect("draws one SVG after another and refuses one past the queue", () =>
  Effect.gen(function* () {
    const draw = yield* single;
    const drawing = yield* Effect.forkChild(draw, { startImmediately: true });
    const waiting = yield* Effect.forkChild(draw, { startImmediately: true });

    expect(yield* Effect.flip(draw)).toMatchObject(busy);
    expect(yield* Fiber.join(drawing)).toMatchObject({ width: 40, height: 40 });
    expect(yield* Fiber.join(waiting)).toMatchObject({ width: 40, height: 40 });
    // Both gave up their places.
    expect(yield* draw).toMatchObject({ width: 40 });
  }),
);

it.effect("refuses an SVG that waited too long for a process", () =>
  Effect.gen(function* () {
    const draw = yield* single;
    const drawing = yield* Effect.forkChild(draw, { startImmediately: true });
    const waiting = yield* Effect.forkChild(Effect.flip(draw), {
      startImmediately: true,
    });

    yield* TestClock.adjust("6 seconds");
    expect(yield* Fiber.join(waiting)).toMatchObject({
      ...busy,
      detail: "No resvg process was free within 5s.",
    });
    expect(yield* Fiber.join(drawing)).toMatchObject({ width: 40 });
  }),
);

it.effect("gives the process and the place of a caller that leaves to the next", () =>
  Effect.gen(function* () {
    const draw = yield* single;
    const drawing = yield* Effect.forkChild(draw, { startImmediately: true });
    const waiting = yield* Effect.forkChild(draw, { startImmediately: true });

    yield* Fiber.interrupt(waiting);
    const next = yield* Effect.forkChild(draw, { startImmediately: true });

    yield* Fiber.interrupt(drawing);
    expect(yield* Fiber.join(next)).toMatchObject({ width: 40, height: 40 });
  }),
);
