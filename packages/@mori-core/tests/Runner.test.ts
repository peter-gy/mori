import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Ids from "../src/Ids.ts";
import * as Runner from "../src/Runner.ts";

/** A runner with the ends it reported. */
const setup = Effect.gen(function* () {
  const ends: Array<Extract<Backend.Event, { _tag: "RunDone" }>> = [];
  let released = 0;
  const runner = yield* Runner.make({
    report: (event) =>
      Effect.sync(() => {
        if (event._tag === "RunDone") {
          ends.push(event);
        }
      }),
    released: Effect.sync(() => {
      released++;
    }),
  });

  return { ends, runner, released: () => released };
});

const yields = (count: number) =>
  Effect.repeat(Effect.yieldNow, { times: count }).pipe(Effect.asVoid);

const Runs = Schema.Array(
  Schema.Struct({
    /** How the work ends when nothing stops it. */
    work: Schema.Literals(["succeeded", "failed", "dies", "throws", "waits"]),
    /** The turns the work takes. */
    turns: Schema.Literals([0, 1, 3]),
    stop: Schema.Literals(["no", "halt", "abort"]),
    /** The turns before it is stopped, from none, when its fiber has not begun. */
    after: Schema.Literals([0, 1, 2, 5]),
  }),
).check(Schema.isMaxLength(8));

it.live.prop(
  "reports exactly one end for every run, stopped at any turn or broken by a defect",
  [Runs],
  ([runs]) =>
    Effect.gen(function* () {
      const { ends, runner, released } = yield* setup;

      for (const [index, { work, turns, stop, after }] of runs.entries()) {
        const runId = Ids.run();
        const stopped = stop !== "no";

        yield* runner.accept(runId, (signal) => {
          if (work === "throws") {
            throw new Error("thrown");
          }
          return Effect.gen(function* () {
            yield* yields(turns);

            if (work === "dies") {
              return yield* Effect.die(new Error("died"));
            }
            // Work that waits ends only when it is stopped.
            while (work === "waits" && stopped) {
              if (signal.aborted) {
                return "cancelled" as const;
              }
              yield* Effect.yieldNow;
            }
            return work === "failed" ? "failed" : "succeeded";
          });
        });
        yield* yields(after);

        if (stop === "halt") {
          yield* runner.halt;
          // The end is reported by the time a halt returns.
          expect(ends).toHaveLength(index + 1);
        } else if (stop === "abort") {
          runner.active()?.controller.abort();
        }
        yield* runner.whenIdle(Effect.void);
        expect(ends.map((end) => end.runId).filter((id) => id === runId)).toHaveLength(
          1,
        );
        expect(runner.active()).toBeNull();

        const end = ends.at(-1);

        if (!stopped) {
          expect(end).toMatchObject(
            work === "dies"
              ? { outcome: "failed", message: "died" }
              : work === "throws"
                ? { outcome: "failed", message: "thrown" }
                : { outcome: work === "failed" ? "failed" : "succeeded" },
          );
        }
      }
      expect(ends).toHaveLength(runs.length);
      expect(released()).toBe(runs.length);
    }).pipe(Effect.scoped),
);

it.live("ends a run that is halted before its work took a step", () =>
  Effect.gen(function* () {
    const { ends, runner } = yield* setup;
    const runId = Ids.run();
    let began = false;

    yield* runner.accept(runId, () =>
      Effect.sync(() => {
        began = true;

        return "succeeded" as const;
      }),
    );
    yield* runner.halt;
    expect(began).toBe(false);
    expect(ends).toEqual([Backend.Event.RunDone({ runId, outcome: "cancelled" })]);
  }).pipe(Effect.scoped),
);

it.live("begins a run only after the work before it let go", () =>
  Effect.gen(function* () {
    const { runner } = yield* setup;
    const steps: Array<string> = [];

    yield* runner.accept(Ids.run(), () =>
      Effect.gen(function* () {
        yield* Effect.never;

        return "succeeded" as const;
      }).pipe(
        Effect.onInterrupt(() =>
          yields(5).pipe(Effect.andThen(Effect.sync(() => steps.push("released")))),
        ),
      ),
    );
    yield* yields(2);
    const halting = yield* Effect.forkChild(runner.halt);

    yield* yields(1);
    yield* runner.accept(Ids.run(), () =>
      Effect.sync(() => {
        steps.push("began");

        return "succeeded" as const;
      }),
    );
    yield* runner.whenIdle(Effect.void);
    expect(steps).toEqual(["released", "began"]);
    expect(halting).toBeDefined();
  }).pipe(Effect.scoped),
);
