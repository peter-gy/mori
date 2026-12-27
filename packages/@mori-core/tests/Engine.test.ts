/**
 * The engine boundary between a notebook and its backend. A backend method that throws
 * while it builds its effect, dies, or fails reaches the notebook as one fault, handled
 * the same way whatever happened, and the notebook stays consistent and usable. A
 * notebook's teardown waits for the backend calls in flight before the backend's
 * resources go.
 */
import { describe as group, expect, it } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Fiber, Option, Scope } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import { body, cell, cellId, describe, project, projectId, watch } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const n1 = "n1";
const call = { key: null, notebookId: n1, body: {} };

type Method =
  | "start"
  | "stop"
  | "runCells"
  | "execute"
  | "interrupt"
  | "cancel"
  | "replyInput"
  | "forget"
  | "analyze"
  | "save";

/** How a faulting call goes wrong: it throws building its effect, dies, or fails. */
type Kind = "throws" | "dies" | "fails";

const boom = () => new Error("boom");

/** A command that throws as it is called or whose effect dies. */
const broken = (kind: Kind): Effect.Effect<never> => {
  if (kind === "throws") {
    throw boom();
  }

  return Effect.die(boom());
};

/** An analysis or save that throws, dies, or fails with a `BackendError`. */
const failing = (kind: Kind): Effect.Effect<never, Backend.BackendError> =>
  kind === "fails"
    ? Effect.fail(new Backend.BackendError({ message: "boom" }))
    : broken(kind);

/** A notebook on the mock engine whose armed methods fault once each. */
const world = Effect.fnUntraced(function* () {
  const host = yield* Host.make({ retention: "50 millis" });
  const mock = MockBackend.make();
  /** The methods whose next call faults, and how. */
  const armed = new Map<Method, Kind>();
  /** The methods that faulted, in order. */
  const faulted: Array<Method> = [];
  const trip = (method: Method) => {
    const kind = armed.get(method);

    if (kind !== undefined) {
      armed.delete(method);
      faulted.push(method);
    }

    return kind;
  };
  const backend: Backend.Make = (context) =>
    Effect.map(mock.backend(context), (engine) => {
      const execute = engine.execute;
      const analyze = engine.analyze;

      return {
        ...engine,
        start: (runtimeId, decisions) => {
          const kind = trip("start");

          return kind === undefined ? engine.start(runtimeId, decisions) : broken(kind);
        },
        stop: (runtimeId) => {
          const kind = trip("stop");

          return kind === undefined ? engine.stop(runtimeId) : broken(kind);
        },
        runCells: (run) => {
          const kind = trip("runCells");

          return kind === undefined ? engine.runCells(run) : broken(kind);
        },
        execute:
          execute === undefined
            ? undefined
            : (run) => {
                const kind = trip("execute");

                return kind === undefined ? execute(run) : broken(kind);
              },
        get interrupt() {
          const kind = trip("interrupt");

          return kind === undefined ? engine.interrupt : broken(kind);
        },
        cancel: (runId) => {
          const kind = trip("cancel");

          return kind === undefined ? engine.cancel(runId) : broken(kind);
        },
        replyInput: (inputId, value) => {
          const kind = trip("replyInput");

          return kind === undefined
            ? (engine.replyInput?.(inputId, value) ?? Effect.void)
            : broken(kind);
        },
        forget: (runId) => {
          const kind = trip("forget");

          return kind === undefined ? engine.forget(runId) : broken(kind);
        },
        analyze:
          analyze === undefined
            ? undefined
            : (document) => {
                const kind = trip("analyze");

                return kind === undefined ? analyze(document) : failing(kind);
              },
        save: () => {
          const kind = trip("save");

          return kind === undefined ? Effect.void : failing(kind);
        },
      };
    });

  yield* host.addProject(project, { backend });
  yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make(n1),
    name: "Faulty",
    cells: [
      cell("quick", "let x = 1"),
      cell("slow", "sleep 300"),
      cell("ask", "ask name?"),
    ],
    backend,
  });

  const entries: Array<Records.Entry> = [];

  yield* host.follow(n1, (entry) => {
    entries.push(entry);
  });

  const stream = yield* Effect.flatMap(host.events({ notebookId: n1 }), watch);

  yield* stream.ready;

  const handle = yield* host.notebook(n1);

  return { host, mock, armed, faulted, entries, stream, handle };
});

type World = Effect.Success<ReturnType<typeof world>>;

const runCell = (w: World, id: string) =>
  w.host.run({ ...call, body: { cells: [{ id: cellId(id) }] } });

/** Starts a runtime and waits until it is ready. */
const started = Effect.fnUntraced(function* (w: World) {
  const { runtime } = yield* w.host.start(call);

  yield* w.handle.awaitRuntime(runtime.id);

  return runtime;
});

/** Runs the slow cell and waits until its execution runs. */
const running = Effect.fnUntraced(function* (w: World) {
  const run = yield* runCell(w, "slow");

  yield* w.stream.until((entry) => describe(entry) === "execution:running");

  return run;
});

/** The input the ask cell is waiting on. */
const asked = Effect.fnUntraced(function* (w: World) {
  yield* runCell(w, "ask");

  const [entry] = (yield* w.stream.until(
    (next) => describe(next) === "input:pending",
  )).slice(-1);

  if (entry === undefined) {
    return yield* Effect.die(new Error("No input was asked for"));
  }

  return body<Protocol.Input>(entry);
});

/** The records of `kind` the stream published, each as last published, by id. */
const published = <A extends { readonly id: string }>(w: World, kind: string) => {
  const latest = new Map<string, A>();

  for (const entry of w.entries) {
    if (entry.event === kind) {
      const record = body<A>(entry);

      latest.set(record.id, record);
    }
  }

  return latest;
};

/** Waits until `check` holds, for up to two seconds. */
const eventually = (check: () => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200 && !check(); attempt++) {
      yield* Effect.sleep(10);
    }

    expect(check()).toBe(true);
  });

/** The runtime ended `failed` naming the operation whose fault ended it. */
const endedBy = (w: World, runtimeId: string, operation: Method) =>
  eventually(() => {
    const runtime = published<Protocol.Runtime>(w, "runtime").get(runtimeId);

    return (
      runtime?.state.status === "ended" &&
      runtime.state.outcome.kind === "failed" &&
      runtime.state.outcome.message === `The engine's ${operation} failed: boom`
    );
  });

/** The notebook starts a runtime if it has none live, runs a cell, and stops. */
const usable = Effect.fnUntraced(function* (w: World) {
  const done = yield* Effect.gen(function* () {
    let live = yield* w.handle.runtime;

    if (live !== null && live.state.status === "starting") {
      yield* w.handle.awaitRuntime(live.id);
    }
    live = yield* w.handle.runtime;

    if (live === null || live.state.status !== "ready") {
      yield* started(w);
    }

    const run = yield* runCell(w, "quick");

    return yield* w.handle.awaitRun(run.id);
  }).pipe(Effect.timeoutOption("5 seconds"));

  expect(Option.getOrUndefined(done)?.state).toMatchObject({
    outcome: { kind: "succeeded" },
  });
});

/** What a host call answered: its value, or the problem it failed with, never a defect. */
const answered = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(effect);

    if (Exit.isFailure(exit)) {
      expect(Cause.hasDies(exit.cause), Cause.pretty(exit.cause)).toBe(false);
    }

    return exit;
  });

interface Scenario {
  readonly name: string;
  readonly method: Method;
  readonly kinds: ReadonlyArray<Kind>;
  /** Arms the fault, makes the call it lands on, and checks what the notebook shows. */
  readonly run: (w: World, kind: Kind) => Effect.Effect<void, unknown>;
}

const commands: ReadonlyArray<Kind> = ["throws", "dies"];

const scenarios: ReadonlyArray<Scenario> = [
  {
    name: "start",
    method: "start",
    kinds: commands,
    run: (w, kind) =>
      Effect.gen(function* () {
        w.armed.set("start", kind);

        const exit = yield* answered(w.host.start(call));

        if (Exit.isFailure(exit)) {
          return yield* Effect.die(new Error("The start failed"));
        }
        yield* endedBy(w, exit.value.runtime.id, "start");
      }),
  },
  {
    name: "stop",
    method: "stop",
    kinds: commands,
    run: (w, kind) =>
      Effect.gen(function* () {
        const runtime = yield* started(w);

        w.armed.set("stop", kind);

        const exit = yield* answered(w.host.stop(call));

        expect(Exit.isSuccess(exit) && exit.value.state).toMatchObject({
          status: "ended",
          outcome: { kind: "failed", message: "The engine's stop failed: boom" },
        });
        yield* endedBy(w, runtime.id, "stop");
      }),
  },
  {
    name: "stop of a restart",
    method: "stop",
    kinds: commands,
    run: (w, kind) =>
      Effect.gen(function* () {
        const runtime = yield* started(w);

        w.armed.set("stop", kind);

        const exit = yield* answered(w.host.restart(call));

        if (Exit.isFailure(exit)) {
          return yield* Effect.die(new Error("The restart failed"));
        }
        yield* endedBy(w, runtime.id, "stop");
        // The replacement the restart reserved takes over from the failed runtime.
        yield* w.handle.awaitRuntime(exit.value.id);
        expect(
          published<Protocol.Runtime>(w, "runtime").get(exit.value.id)?.state,
        ).toEqual({ status: "ready" });
      }),
  },
  {
    name: "a cell run",
    method: "runCells",
    kinds: commands,
    run: (w, kind) =>
      Effect.gen(function* () {
        const runtime = yield* started(w);

        w.armed.set("runCells", kind);

        const exit = yield* answered(runCell(w, "quick"));

        if (Exit.isFailure(exit)) {
          return yield* Effect.die(new Error("The run was refused"));
        }
        expect((yield* w.handle.awaitRun(exit.value.id))?.state).toMatchObject({
          status: "completed",
          outcome: { kind: "failed" },
        });
        yield* endedBy(w, runtime.id, "runCells");
      }),
  },
  {
    name: "scratch code",
    method: "execute",
    kinds: commands,
    run: (w, kind) =>
      Effect.gen(function* () {
        const runtime = yield* started(w);

        w.armed.set("execute", kind);

        const exit = yield* answered(
          w.host.execute({ ...call, body: { code: "let y = 2" } }),
        );

        if (Exit.isFailure(exit)) {
          return yield* Effect.die(new Error("The code was refused"));
        }
        expect((yield* w.handle.awaitRun(exit.value.id))?.state).toMatchObject({
          status: "completed",
          outcome: { kind: "failed" },
        });
        yield* endedBy(w, runtime.id, "execute");
      }),
  },
  {
    name: "an interrupt",
    method: "interrupt",
    kinds: commands,
    run: (w, kind) =>
      Effect.gen(function* () {
        const runtime = yield* started(w);
        const run = yield* running(w);

        w.armed.set("interrupt", kind);

        const exit = yield* answered(w.host.interrupt(call));

        expect(Exit.isSuccess(exit) && exit.value.state).toMatchObject({
          status: "ended",
          outcome: { kind: "failed", message: "The engine's interrupt failed: boom" },
        });
        expect((yield* w.handle.awaitRun(run.id))?.state.status).toBe("completed");
        yield* endedBy(w, runtime.id, "interrupt");
      }),
  },
  {
    name: "a cancellation",
    method: "cancel",
    kinds: commands,
    run: (w, kind) =>
      Effect.gen(function* () {
        const runtime = yield* started(w);
        const run = yield* running(w);

        w.armed.set("cancel", kind);

        const exit = yield* answered(
          w.host.cancel({ ...call, body: { runId: run.id } }),
        );

        expect(Exit.isSuccess(exit) && exit.value.state.status).toBe("completed");
        yield* endedBy(w, runtime.id, "cancel");
      }),
  },
  {
    name: "an input reply",
    method: "replyInput",
    kinds: commands,
    run: (w, kind) =>
      Effect.gen(function* () {
        const runtime = yield* started(w);
        const input = yield* asked(w);
        const reply = {
          key: "reply-1",
          notebookId: n1,
          body: { inputId: input.id, value: "Ada" },
        };

        w.armed.set("replyInput", kind);

        const exit = yield* answered(w.host.reply(reply));

        if (Exit.isFailure(exit)) {
          return yield* Effect.die(new Error("The reply failed"));
        }
        expect(exit.value.status).toBe("answered");

        const runId =
          published<Protocol.Execution>(w, "execution").get(input.execution_id)
            ?.run_id ?? undefined;
        const run = runId === undefined ? undefined : yield* w.handle.awaitRun(runId);

        expect(run?.state).toMatchObject({
          status: "completed",
          outcome: {
            kind: "failed",
            message: `The answer to input ${input.id} did not reach the runtime: boom`,
          },
        });
        expect(published<Protocol.Input>(w, "input").get(input.id)?.status).toBe(
          "answered",
        );
        // The reply stays accepted: its retry answers as it did, and another reply to the
        // answered input conflicts. The runtime itself carries on.
        expect(yield* w.host.reply(reply)).toEqual(exit.value);
        expect(
          (yield* Effect.flip(w.host.reply({ ...reply, key: "reply-2" })))._tag,
        ).toBe("ConflictProblem");
        expect(
          published<Protocol.Runtime>(w, "runtime").get(runtime.id)?.state,
        ).toEqual({
          status: "ready",
        });
      }),
  },
  {
    name: "a release",
    method: "forget",
    kinds: commands,
    run: (w, kind) =>
      Effect.gen(function* () {
        const runtime = yield* started(w);

        w.armed.set("forget", kind);

        const run = yield* w.host.execute({ ...call, body: { code: "let y = 2" } });

        yield* w.handle.awaitRun(run.id);
        // Retention releases the completed scratch run, and the notebook asks the engine
        // to forget it.
        yield* eventually(() => w.faulted.includes("forget"));
        expect(
          published<Protocol.Runtime>(w, "runtime").get(runtime.id)?.state,
        ).toEqual({
          status: "ready",
        });
      }),
  },
  {
    name: "an analysis",
    method: "analyze",
    kinds: ["throws", "dies", "fails"],
    run: (w, kind) =>
      Effect.gen(function* () {
        const edit = (code: string) =>
          w.host.edit({
            ...call,
            body: {
              changes: [
                {
                  kind: "replace_cell",
                  base_etag: "*",
                  cell: { id: cellId("quick"), code },
                },
              ],
            },
          });

        w.armed.set("analyze", kind);
        yield* edit("let x = 2");
        yield* eventually(() => w.faulted.includes("analyze"));

        const edited = yield* edit("let x = 3");

        // The next revision's analysis goes out and is published.
        yield* eventually(() =>
          w.entries.some(
            (entry) =>
              entry.event === "analysis" &&
              body<Protocol.Analysis>(entry).document_etag === edited.document.etag,
          ),
        );
      }),
  },
  {
    name: "a save",
    method: "save",
    kinds: ["throws", "dies", "fails"],
    run: (w, kind) =>
      Effect.gen(function* () {
        w.armed.set("save", kind);

        const exit = yield* answered(w.host.save(call));

        expect(Exit.isFailure(exit) && Cause.findErrorOption(exit.cause)).toMatchObject(
          {
            value: { _tag: "InternalProblem", detail: "boom" },
          },
        );
        // The document stays unsaved until a save goes through.
        expect(Exit.isSuccess(yield* answered(w.host.save(call)))).toBe(true);
      }),
  },
];

const cases = scenarios.flatMap((scenario) =>
  scenario.kinds.map((kind) => ({ ...scenario, kind })),
);

group("a backend method that throws, dies, or fails", () => {
  it.live.each(cases)(
    "keeps the notebook consistent when $name $kind",
    ({ method, kind, run }) =>
      Effect.gen(function* () {
        const w = yield* world();

        yield* run(w, kind);
        expect(w.faulted).toEqual([method]);
        yield* usable(w);
      }).pipe(Effect.scoped),
    15_000,
  );
});

group("an input whose delivery failed", () => {
  it.live(
    "completes its run and keeps the reply when the cleanup cancellation throws too",
    () =>
      Effect.gen(function* () {
        const w = yield* world();

        yield* started(w);

        const input = yield* asked(w);
        const reply = {
          key: "reply-1",
          notebookId: n1,
          body: { inputId: input.id, value: "Ada" },
        };

        w.armed.set("replyInput", "dies");
        w.armed.set("cancel", "throws");

        const accepted = yield* w.host.reply(reply);
        const runId =
          published<Protocol.Execution>(w, "execution").get(input.execution_id)
            ?.run_id ?? undefined;

        expect(runId).toBeDefined();
        expect(
          runId === undefined
            ? undefined
            : (yield* w.handle.awaitRun(runId))?.state.status,
        ).toBe("completed");
        expect(yield* w.host.reply(reply)).toEqual(accepted);
        expect(w.faulted).toEqual(["replyInput", "cancel"]);
        yield* usable(w);
      }).pipe(Effect.scoped),
  );

  it.live(
    "answers the input, then cancels the execution's other prompt, before its execution and run end",
    () =>
      Effect.gen(function* () {
        const w = yield* world();

        yield* started(w);

        const input = yield* asked(w);
        const instance = w.mock.instances.get(n1);

        if (instance === undefined) {
          return yield* Effect.die(new Error("The mock backend was not created"));
        }
        // The execution asks a second time before the first answer goes out.
        yield* instance.report(
          Backend.Event.InputRequested({
            executionId: input.execution_id,
            prompt: "again?",
          }),
        );
        yield* w.stream.until(
          (entry) =>
            describe(entry) === "input:pending" &&
            body<Protocol.Input>(entry).id !== input.id,
        );
        w.armed.set("replyInput", "throws");
        yield* w.host.reply({
          key: "reply-1",
          notebookId: n1,
          body: { inputId: input.id, value: "Ada" },
        });

        const stopped = yield* w.host.stop(call);

        yield* w.handle.awaitEnded(stopped.id);

        const ending = [
          "input:answered",
          "input:cancelled",
          "execution:completed:cancelled",
          "run:completed:failed",
          "runtime:ended:stopped",
        ];

        expect(w.entries.map(describe).filter((name) => ending.includes(name))).toEqual(
          ending,
        );
      }).pipe(Effect.scoped),
  );
});

group("a notebook's teardown", () => {
  /**
   * A host whose notebook `n1` holds its first `start` at the backend until `release`,
   * and records when that start returns and when the backend's resources go.
   */
  const holding = Effect.fnUntraced(function* (scope: Scope.Scope) {
    const seen: Array<string> = [];
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const mock = MockBackend.make();
    let held = false;
    const backend: Backend.Make = (context) =>
      Effect.gen(function* () {
        const engine = yield* mock.backend(context);

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            seen.push("backend released");
          }),
        );

        return {
          ...engine,
          start: (runtimeId, decisions) =>
            held
              ? engine.start(runtimeId, decisions)
              : Effect.gen(function* () {
                  held = true;
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(release);
                  yield* engine.start(runtimeId, decisions);
                  seen.push("start returned");
                }),
        };
      });
    const host = yield* Host.make().pipe(Scope.provide(scope));

    yield* host.addProject(project, { backend: mock.backend });
    yield* host.registerNotebook({
      projectId,
      id: Schemas.NotebookId.make(n1),
      name: "Held",
      cells: [],
      backend,
    });
    yield* host.registerNotebook({
      projectId,
      id: Schemas.NotebookId.make("peer"),
      name: "Peer",
      cells: [],
      backend: mock.backend,
    });

    return { host, seen, entered, release };
  });

  it.live.each([
    { name: "removing the notebook", key: "start-1", by: "removal" },
    { name: "closing the host's scope", key: null, by: "scope" },
  ] as const)(
    "waits for a start the backend holds before releasing the backend, $name",
    ({ key, by }) =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const { host, seen, entered, release } = yield* holding(scope);
        // A keyed start runs on the host's receipt worker, an unkeyed one on its caller.
        const starting = yield* Effect.forkChild(
          Effect.exit(host.start({ key, notebookId: n1, body: {} })),
        );

        yield* Deferred.await(entered);
        // Another notebook goes on while the start is held.
        yield* host.start({ key: null, notebookId: "peer", body: {} });

        const closing = yield* Effect.forkChild(
          (by === "removal"
            ? host.removeNotebook(n1)
            : Scope.close(scope, Exit.void)
          ).pipe(
            Effect.andThen(
              Effect.sync(() => {
                seen.push("teardown returned");
              }),
            ),
          ),
        );

        yield* Effect.sleep(50);
        expect(seen).toEqual([]);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(closing);
        yield* Fiber.join(starting);
        expect(seen).toEqual([
          "start returned",
          "backend released",
          "teardown returned",
        ]);
        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.scoped),
  );
});
