/**
 * What an agent's calls do while a person, another call, or the host moves on between
 * two of their steps.
 */
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { Any, Edited, cells, everything, open, replace } from "./lab.ts";

describe("a call's budget", () => {
  it.live("covers a change the host never answers", () =>
    Effect.gen(function* () {
      const { call, refused } = yield* open({
        patience: 500,
        intercept: () => new Promise(() => {}),
      });
      yield* call(Any, "notebook_read", everything);
      const began = Date.now();
      const failure = yield* refused(
        "notebook_edit",
        cells(replace("tax", "let tax = 3")),
      );
      expect(failure.outcome).toBe("unknown");
      expect(Date.now() - began).toBeLessThan(4500);
    }).pipe(Effect.scoped),
  );

  it.live("is not spent on a run the host no longer keeps", () =>
    Effect.gen(function* () {
      const { call, person, restart } = yield* open({ patience: 4500 });
      yield* call(Any, "notebook_read", everything);
      yield* call(Edited, "notebook_edit", cells(replace("tax", "sleep 20000")));
      const began = Date.now();
      const running = yield* Effect.forkChild(
        call(Any, "notebook_run", { cells: ["tax"] }),
      );
      yield* Effect.promise(() => person.waitFor((state) => state.runs.size === 1));
      yield* restart;

      const answer = yield* Fiber.join(running);
      expect(answer).toMatchObject({ run: { status: "unknown" } });
      expect(Date.now() - began).toBeLessThan(3500);
    }).pipe(Effect.scoped),
  );

  it.live("is not spent on a runtime that another one replaced", () =>
    Effect.gen(function* () {
      const starting = yield* Deferred.make<void>();
      const { call, person } = yield* open({
        backend: { startDelay: 300 },
        patience: 4000,
        answered: (path) => {
          if (path.endsWith("/runtime")) {
            Effect.runSync(Deferred.succeed(starting, undefined));
          }
          return undefined;
        },
      });
      yield* call(Any, "notebook_read", everything);
      const began = Date.now();
      const running = yield* Effect.forkChild(
        call(Any, "notebook_run", { cells: ["price"] }),
      );
      yield* Deferred.await(starting);
      yield* Effect.promise(() => person.client.restart());
      const { run } = yield* Fiber.join(running);
      expect(run).toMatchObject({ status: "completed" });
      expect(Date.now() - began).toBeLessThan(2500);
    }).pipe(Effect.scoped),
  );
});
