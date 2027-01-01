import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Schema, Scope } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Ids from "../src/Ids.ts";
import { Schemas } from "../src/Protocol.ts";
import * as Runner from "../src/Runner.ts";
import { cell, cellId, describe, project, projectId } from "./fixtures.ts";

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

const n1 = "n1";

/**
 * A notebook whose backend works on a cell until `finish`, with what happened in order.
 *
 * Interrupted work takes a few turns to let go of the resource its runtime acquired.
 */
const working = Effect.fnUntraced(function* (scope: Scope.Scope) {
  const seen: Array<string> = [];
  const note = (what: string) => Effect.sync(() => seen.push(what));
  const began = yield* Deferred.make<void>();
  const finish = yield* Deferred.make<void>();

  const backend: Backend.Make = Effect.fnUntraced(function* ({ report }) {
    const runner = yield* Runner.make({ report });

    const evaluate = Effect.fnUntraced(function* (run: Backend.CellRun) {
      const planned = run.cellIds.flatMap((id) => {
        const found = run.document.cells.get(id);
        return found === undefined ? [] : [{ id: Ids.execution(), cell: found }];
      });
      yield* report(
        Backend.Event.Planned({
          runId: run.runId,
          executions: planned.map((execution) => ({
            id: execution.id,
            cellId: execution.cell.id,
            codeFingerprint: execution.cell.code_fingerprint,
          })),
        }),
      );
      for (const execution of planned) {
        yield* report(Backend.Event.Started({ executionId: execution.id }));
        yield* Deferred.succeed(began, undefined);
        yield* Deferred.await(finish);
        yield* note(`evaluated ${execution.cell.code}`);
        yield* report(
          Backend.Event.Completed({
            executionId: execution.id,
            outcome: { kind: "succeeded" },
          }),
        );
      }
      return "succeeded" as const;
    });

    return {
      prepare: () =>
        Effect.acquireRelease(note("acquired"), () => note("released")).pipe(
          // The runtime's scope can close while a run works, and closes this first.
          Effect.andThen(Effect.addFinalizer(() => runner.halt)),
        ),
      start: (runtimeId) => report(Backend.Event.Running({ runtimeId })),
      stop: (runtimeId) =>
        Effect.andThen(runner.halt, report(Backend.Event.Stopped({ runtimeId }))),
      runCells: (run) =>
        runner.accept(run.runId, () =>
          evaluate(run).pipe(
            Effect.onInterrupt(() => Effect.andThen(yields(20), note("let go"))),
          ),
        ),
      cancel: (runId) =>
        Effect.suspend(() =>
          runner.active()?.runId === runId ? runner.halt : Effect.void,
        ),
      interrupt: runner.halt,
      forget: () => Effect.void,
    };
  });

  const host = yield* Host.make().pipe(Scope.provide(scope));
  yield* host.addProject(project, { backend });
  const notebook = yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make(n1),
    name: "Working",
    cells: [cell("a", "first")],
    backend,
  });
  yield* host
    .follow(n1, (written) => {
      const what = describe(written);

      if (/^(execution|run):completed/.test(what)) {
        seen.push(what);
      }
    })
    .pipe(Scope.provide(scope));
  const { runtime } = yield* host.start({ key: null, notebookId: n1, body: {} });
  yield* notebook.awaitRuntime(runtime.id);

  const run = host.run({
    key: null,
    notebookId: n1,
    body: { cells: [{ id: cellId("a") }] },
  });

  return { host, notebook, seen, note, began, finish, run };
});

it.live.each(["cancel", "interrupt", "stop"] as const)(
  "completes a run cancelled after its work let go and before %s is answered",
  (command) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const { host, notebook, seen, note, began, run } = yield* working(scope);
      const { id: runId } = yield* run;
      const call = { key: null, notebookId: n1, body: {} };

      yield* Deferred.await(began);
      yield* {
        cancel: host.cancel({ ...call, body: { runId } }),
        interrupt: host.interrupt(call),
        stop: host.stop(call),
      }[command];
      yield* note("answered");
      yield* Scope.close(scope, Exit.void);

      expect(seen.filter((what) => what !== "released")).toEqual([
        "acquired",
        "let go",
        "execution:completed:cancelled",
        "run:completed:cancelled",
        "answered",
      ]);
      expect(seen.indexOf("released")).toBeGreaterThan(seen.indexOf("let go"));
      expect((yield* notebook.awaitRun(runId))?.state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
    }),
);

it.live.each(["closing the host", "removing the notebook"] as const)(
  "ends the work before it releases what the runtime acquired, %s",
  (end) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const { host, seen, began, run } = yield* working(scope);

      yield* run;
      yield* Deferred.await(began);
      yield* end === "closing the host"
        ? Scope.close(scope, Exit.void)
        : host.removeNotebook(n1);
      yield* Scope.close(scope, Exit.void);

      // A removed notebook publishes the end of its run before the work has ended.
      expect(seen.filter((what) => !what.startsWith("run:"))).toEqual([
        "acquired",
        "let go",
        "released",
      ]);
    }),
);

it.live("evaluates the document each run was accepted with, also after it waited", () =>
  Effect.gen(function* () {
    const { host, notebook, seen, began, finish, run } = yield* working(
      yield* Scope.Scope,
    );
    const edit = (code: string) =>
      host.edit({
        key: null,
        notebookId: n1,
        body: {
          changes: [{ kind: "replace_cell", base_etag: "*", cell: cell("a", code) }],
        },
      });

    const active = yield* run;
    yield* Deferred.await(began);
    yield* edit("second");
    const waiting = yield* run;
    yield* edit("third");
    yield* Deferred.succeed(finish, undefined);
    yield* notebook.awaitRun(active.id);
    yield* notebook.awaitRun(waiting.id);

    expect(seen.filter((what) => what.startsWith("evaluated"))).toEqual([
      "evaluated first",
      "evaluated second",
    ]);
  }),
);
