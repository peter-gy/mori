/** The calls on a database that closes, against their model in `specs/DuckDbCalls.tla.ts`. */
import { expect, it, vi } from "@effect/vitest";
import { Effect, Schema } from "effect";
import type { Fiber } from "effect";
import { TestClock } from "effect/testing";
import * as DuckDbCalls from "../src/DuckDbCalls.ts";

const Call = Schema.Literals(["a", "b"]);
const Command = Schema.Union([
  Schema.TaggedStruct("Start", { call: Call }),
  Schema.TaggedStruct("Settle", { call: Call }),
  Schema.TaggedStruct("Close", {}),
  Schema.TaggedStruct("Expire", {}),
]);

/** Lets every settled promise and forked fiber go on until it waits. */
const turn = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

it.effect.prop(
  "closes a database as its model does",
  { commands: Schema.Array(Command).check(Schema.isMaxLength(8)) },
  ({ commands }) =>
    Effect.gen(function* () {
      vi.resetModules();
      const model = yield* Effect.promise(() => import("../specs/DuckDbCalls.tla.ts"));
      const calls = DuckDbCalls.make(1000);
      const work = new Map<string, PromiseWithResolvers<void>>();
      const steps = new Map([
        ["a", "idle"],
        ["b", "idle"],
      ]);
      let released = false;
      let closing: Fiber.Fiber<void> | undefined;

      for (const command of commands) {
        switch (command._tag) {
          case "Start": {
            const { call } = command;
            if (steps.get(call) === "idle") {
              const gate = Promise.withResolvers<void>();
              steps.set(call, "refused");
              calls
                .run(() => {
                  steps.set(call, "open");
                  work.set(call, gate);
                  return gate.promise;
                })
                .catch(() => undefined);
            }
            model.start(call);
            break;
          }
          case "Settle": {
            const gate = work.get(command.call);
            if (gate !== undefined) {
              gate.resolve();
              steps.set(command.call, "settled");
            }
            model.settle(command.call);
            break;
          }
          case "Close":
            closing ??= yield* Effect.forkChild(
              calls.close(() => {
                released = true;
              }),
            );
            model.close();
            break;
          case "Expire":
            yield* TestClock.adjust(1000);
            model.expire();
            break;
        }
        yield* turn;
        model.release();

        expect({
          calls: Object.fromEntries(steps),
          released,
          returned: closing?.pollUnsafe() !== undefined,
        }).toEqual(model.observe());
      }
      for (const gate of work.values()) {
        gate.resolve();
      }
    }),
  { arbitrary: { runs: 200 } },
);
