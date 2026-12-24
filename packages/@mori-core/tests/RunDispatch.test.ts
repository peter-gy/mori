/**
 * Run dispatch against its model in `specs/RunDispatch.tla.ts`: runs reach the backend
 * one at a time, and a run the notebook cancelled before handing it over never does.
 */
import { describe as group, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Ids from "../src/Ids.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import { body, cell, cellId, describe, project, projectId } from "./fixtures.ts";

const n1 = "n1";

/**
 * A backend the test drives as an engine would: it plans the first cell of each run it
 * receives and reports nothing more until the test starts or finishes that run. It ends
 * a run as it takes its cancellation, and every run it holds as it stops or exits.
 */
const scripted = () => {
  let report: ((event: Backend.Event) => Effect.Effect<void>) | null = null;
  let runtime: Protocol.RuntimeId | null = null;
  /** Every run `runCells` received, in order. */
  const received: Array<Protocol.RunId> = [];
  /** The runs the backend holds, each with its planned execution. */
  const held = new Map<
    Protocol.RunId,
    { readonly execution: Protocol.ExecutionId; started: boolean }
  >();
  const emit = (event: Backend.Event) =>
    Effect.suspend(() =>
      report === null ? Effect.die(new Error("No backend was made")) : report(event),
    );

  const make: Backend.Make = (context) => {
    report = context.report;

    return Effect.succeed({
      prepare: () => Effect.void,
      start: (runtimeId) =>
        Effect.suspend(() => {
          runtime = runtimeId;

          return emit(Backend.Event.Running({ runtimeId }));
        }),
      stop: (runtimeId) =>
        Effect.suspend(() => {
          held.clear();

          return emit(Backend.Event.Stopped({ runtimeId }));
        }),
      runCells: ({ runId, document, cellIds }) =>
        Effect.suspend(() => {
          received.push(runId);
          const source =
            cellIds[0] === undefined ? undefined : document.cells.get(cellIds[0]);

          if (source === undefined) {
            return Effect.void;
          }
          const execution = Ids.execution();
          held.set(runId, { execution, started: false });

          return emit(
            Backend.Event.Planned({
              runId,
              executions: [
                {
                  id: execution,
                  cellId: source.id,
                  codeFingerprint: source.code_fingerprint,
                },
              ],
            }),
          );
        }),
      cancel: (runId) =>
        Effect.suspend(() =>
          held.delete(runId)
            ? emit(Backend.Event.RunDone({ runId, outcome: "cancelled" }))
            : Effect.void,
        ),
      interrupt: Effect.void,
      replyInput: () => Effect.void,
      forget: () => Effect.void,
    });
  };

  return {
    make,
    received,
    /** Reports that the runtime exited on its own, as when its process crashes. */
    exit: Effect.suspend(() => {
      held.clear();

      return runtime === null
        ? Effect.void
        : emit(Backend.Event.Exited({ runtimeId: runtime, reason: "crashed" }));
    }),
    /** Reports that the run's execution started, when the backend holds it unstarted. */
    start: (runId: Protocol.RunId) =>
      Effect.suspend(() => {
        const run = held.get(runId);

        if (run === undefined || run.started) {
          return Effect.void;
        }
        run.started = true;

        return emit(Backend.Event.Started({ executionId: run.execution }));
      }),
    /** Reports that the run's execution and then the run succeeded. */
    finish: (runId: Protocol.RunId) =>
      Effect.suspend(() => {
        const run = held.get(runId);

        if (run === undefined) {
          return Effect.void;
        }
        held.delete(runId);

        return Effect.all([
          run.started
            ? Effect.void
            : emit(Backend.Event.Started({ executionId: run.execution })),
          emit(
            Backend.Event.Completed({
              executionId: run.execution,
              outcome: { kind: "succeeded" },
            }),
          ),
          emit(Backend.Event.RunDone({ runId, outcome: "succeeded" })),
        ]);
      }),
  };
};

/** Lets the notebook's fibers run until `done` holds, or for at most `turns` turns. */
const until = (done: () => boolean, turns = 500) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < turns && !done(); turn += 1) {
      yield* Effect.yieldNow;
    }
  });

/** A host whose notebook `n1` runs on `backend` with a ready runtime, and its log. */
const ready = Effect.fnUntraced(function* (backend: Backend.Make) {
  const host = yield* Host.make();

  yield* host.addProject(project, { backend });
  yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make(n1),
    name: "Dispatch",
    cells: [cell("a", "anything"), cell("b", "anything"), cell("c", "anything")],
    backend,
  });

  const entries: Array<Records.Entry> = [];
  yield* host.follow(n1, (entry) => {
    entries.push(entry);
  });
  yield* host.start({ key: null, notebookId: n1, body: {} });
  yield* until(() => entries.some((entry) => describe(entry) === "runtime:ready"));

  return { host, entries };
});

/** The status the log last published for each run. */
const statuses = (entries: ReadonlyArray<Records.Entry>) => {
  const latest = new Map<string, Protocol.Run["state"]["status"]>();

  for (const entry of entries) {
    if (entry.event === "run") {
      const run = body<Protocol.Run>(entry);
      latest.set(run.id, run.state.status);
    }
  }

  return latest;
};

const runCells = (host: Host.Interface, id: string) =>
  host.run({ key: null, notebookId: n1, body: { cells: [{ id: cellId(id) }] } });

group("run dispatch", () => {
  it.effect("never hands the backend a run the notebook cancelled from its queue", () =>
    Effect.gen(function* () {
      const backend = scripted();
      const { host, entries } = yield* ready(backend.make);

      const first = yield* runCells(host, "a");
      yield* until(() => backend.received.length === 1);

      // The backend holds the first run, so the second waits in the runner's queue.
      const queued = yield* runCells(host, "b");
      const answer = yield* host.cancel({
        key: null,
        notebookId: n1,
        body: { runId: queued.id },
      });

      expect(answer.state).toMatchObject({
        status: "completed",
        started_at: null,
        outcome: { kind: "cancelled" },
      });

      // The runner takes the cancelled run's entry only once the backend is idle.
      yield* backend.finish(first.id);
      yield* until(() => statuses(entries).get(first.id) === "completed");
      const third = yield* runCells(host, "c");
      yield* until(() => backend.received.length === 2);

      expect(backend.received).toEqual([first.id, third.id]);
    }).pipe(Effect.scoped),
  );

  type Run = "r1" | "r2";
  type Command =
    | { readonly _tag: "Accept" }
    | { readonly _tag: "Cancel"; readonly run: Run }
    | { readonly _tag: "Interrupt" }
    | { readonly _tag: "Stop" }
    | { readonly _tag: "Exit" }
    | { readonly _tag: "Start"; readonly run: Run }
    | { readonly _tag: "Finish"; readonly run: Run };

  // A stop or an exit ends the runtime and every later command with it, so each comes
  // rarely.
  const choices: ReadonlyArray<readonly [number, Command]> = [
    [4, { _tag: "Accept" }],
    [2, { _tag: "Cancel", run: "r1" }],
    [2, { _tag: "Cancel", run: "r2" }],
    [2, { _tag: "Finish", run: "r1" }],
    [2, { _tag: "Finish", run: "r2" }],
    [1, { _tag: "Start", run: "r1" }],
    [1, { _tag: "Start", run: "r2" }],
    [1, { _tag: "Interrupt" }],
    [1, { _tag: "Stop" }],
    [1, { _tag: "Exit" }],
  ];
  const deck = choices.flatMap(([weight, command]) =>
    Array.from({ length: weight }, () => command),
  );
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: deck.length - 1 })),
    ),
    (index) => deck[index] ?? { _tag: "Accept" },
  );

  it.effect.prop(
    "matches its model for every sequence of commands and backend reports",
    { commands: Arbitrary.array(command, { maxLength: 12 }) },
    ({ commands }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(() => fresh());
        const backend = scripted();
        const { host, entries } = yield* ready(backend.make);
        const accepted: Array<Protocol.RunId> = [];
        const real = (run: "r1" | "r2") => accepted[run === "r1" ? 0 : 1];

        // The runner's own steps run whenever it holds control, which no command does
        // once it has returned, so the model takes them until nothing changes.
        const dispatch = () => {
          for (let step = 0; step < 4; step += 1) {
            model.takeRun();
            model.reserve();
            model.send();
          }
          model.closeRunner();
        };
        const observed = () => {
          const published = statuses(entries);
          const status = (index: number) => {
            const id = accepted[index];

            return id === undefined ? "absent" : published.get(id);
          };

          return {
            status: { r1: status(0), r2: status(1) },
            sent: backend.received.map((id) => (id === accepted[0] ? "r1" : "r2")),
          };
        };
        const matches = () =>
          JSON.stringify(observed()) === JSON.stringify(model.observe());

        for (const command of commands) {
          switch (command._tag) {
            case "Accept": {
              if (accepted.length === 2) {
                continue;
              }
              const next = accepted.length === 0 ? "r1" : "r2";
              const run = yield* Effect.result(
                runCells(host, next === "r1" ? "a" : "b"),
              );

              if (run._tag === "Success") {
                accepted.push(run.success.id);
              }
              model.accept(next);
              break;
            }
            case "Cancel": {
              const id = real(command.run);

              if (id === undefined) {
                continue;
              }
              yield* Effect.ignore(
                host.cancel({ key: null, notebookId: n1, body: { runId: id } }),
              );
              model.cancelQueued(command.run);
              model.cancelHeld(command.run);
              break;
            }
            case "Interrupt":
              yield* Effect.ignore(
                host.interrupt({ key: null, notebookId: n1, body: {} }),
              );
              model.interrupt();
              break;
            case "Stop":
              yield* Effect.ignore(host.stop({ key: null, notebookId: n1, body: {} }));
              model.stop();
              model.backendStops();
              break;
            case "Exit":
              yield* backend.exit;
              model.backendExits();
              break;
            case "Start": {
              const id = real(command.run);

              if (id !== undefined) {
                yield* backend.start(id);
              }
              model.backendStarts(command.run);
              break;
            }
            case "Finish": {
              const id = real(command.run);

              if (id !== undefined) {
                yield* backend.finish(id);
              }
              model.backendStarts(command.run);
              model.backendFinishes(command.run);
              break;
            }
          }
          dispatch();
          yield* until(matches);
          // A run handed over late shows only once the runner has had its turns.
          yield* until(() => false, 50);

          if (!matches()) {
            return yield* Effect.die(
              new Error(
                `After ${JSON.stringify(command)} the notebook shows ` +
                  `${JSON.stringify(observed())} and the model ${JSON.stringify(model.observe())}`,
              ),
            );
          }
        }
        return true;
      }).pipe(Effect.scoped),
    { timeout: 60_000, arbitrary: { runs: 200, seed: 7 } },
  );
});

/** A copy of the model with fresh state, since a spec keeps its state in its module. */
const fresh = () => {
  vi.resetModules();

  return import("../specs/RunDispatch.tla.ts");
};
