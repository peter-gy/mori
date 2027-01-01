import { describe as group, expect, it } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Fiber, Scope } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import { Problems, Schemas } from "../src/Protocol.ts";
import type * as Protocol from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import * as MockBackend from "./MockBackend.ts";
import { body, cell, cellId, describe, project, projectId, watch } from "./fixtures.ts";

const n1 = Schemas.NotebookId.make("n1");

/** The body of the last entry, which the test waited for. */
const last = <A>(entries: ReadonlyArray<Records.Entry>): A => {
  const entry = entries.at(-1);

  if (entry === undefined) {
    throw new Error("No entry arrived");
  }

  return body<A>(entry);
};
const call = { key: null, notebookId: n1, body: {} };

const kernel = {
  id: "kernel",
  prompt: "Which kernel?",
  options: [{ id: "fresh", label: "A fresh kernel" }],
};

/** A host with one notebook whose backend `wrap` changes. */
const world = Effect.fnUntraced(function* (
  options: {
    readonly cells?: ReadonlyArray<Protocol.CellInput>;
    readonly mock?: MockBackend.Options;
    readonly wrap?: (
      backend: Backend.Backend<unknown>,
      scope: Scope.Scope,
    ) => Backend.Backend<unknown>;
  } = {},
) {
  const host = yield* Host.make();
  const mock = MockBackend.make(options.mock);
  const wrap = options.wrap ?? ((backend) => backend);
  const backend: Backend.Make = (context) =>
    Effect.gen(function* () {
      return wrap(yield* mock.backend(context), yield* Scope.Scope);
    });

  yield* host.addProject(project, { backend });
  yield* host.registerNotebook({
    projectId,
    id: n1,
    name: "Prepared",
    cells: options.cells ?? [cell("a", "let x = 1")],
    backend,
  });

  const handle = yield* host.notebook(n1);
  const stream = yield* Effect.flatMap(host.events({ notebookId: n1 }), watch);

  yield* stream.ready;

  const instance = mock.instances.get(n1);

  if (instance === undefined) {
    return yield* Effect.die(new Error("The mock backend was not created"));
  }

  return { host, handle, stream, instance };
});

/**
 * A backend whose preparations record in `log` when each acquired and released what it
 * holds, and do `work` for the nth one in between. A release takes as long as `releasing`.
 */
const holding =
  (
    log: Array<string>,
    work: (
      nth: number,
    ) => Effect.Effect<void, Backend.BackendError | Problems.DecisionRequiredProblem>,
    releasing: Effect.Effect<void> = Effect.void,
  ) =>
  (backend: Backend.Backend<unknown>): Backend.Backend<unknown> => {
    let made = 0;

    return {
      ...backend,
      prepare: (decisions) =>
        Effect.suspend(() => {
          const nth = (made += 1);

          return Effect.acquireRelease(
            Effect.sync(() => log.push(`acquired ${nth}`)),
            () =>
              Effect.andThen(
                releasing,
                Effect.sync(() => log.push(`released ${nth}`)),
              ),
          ).pipe(Effect.andThen(work(nth)), Effect.andThen(backend.prepare(decisions)));
        }),
    };
  };

/** Fails a wait that a test expects to be short. */
const soon = Effect.timeout(1000);

/** The ways a preparation interrupts itself. */
const interruptions = {
  "its own code": Effect.interrupt,
  "a dependency": Effect.flatMap(Effect.forkChild(Effect.interrupt), Fiber.join),
};

const interrupted = {
  status: "ended",
  outcome: {
    kind: "failed",
    message: "The engine's prepare failed: The preparation was interrupted",
  },
};

/** What the stream showed of runtimes, in order. */
const runtimes = (entries: ReadonlyArray<Records.Entry>) =>
  entries.flatMap((entry) => (entry.event === "runtime" ? [describe(entry)] : []));

/** A notebook whose replacement, after a restart or a reset, prepares without end. */
const replacing = Effect.fnUntraced(function* (replaced: "restart" | "reset") {
  const log: Array<string> = [];
  const entered = yield* Deferred.make<void>();
  const w = yield* world({
    wrap: holding(log, (nth) =>
      nth === 2
        ? Effect.andThen(Deferred.succeed(entered, undefined), Effect.never)
        : Effect.void,
    ),
  });
  const { runtime } = yield* w.host.start(call);

  yield* w.handle.awaitRuntime(runtime.id);
  yield* replaced === "restart" ? w.host.restart(call) : w.instance.reset("lost");
  yield* Deferred.await(entered);
  const replacement = yield* w.handle.runtime;

  if (replacement === null || replacement.id === runtime.id) {
    return yield* Effect.die(new Error("No replacement took over"));
  }

  return { ...w, log, replacement: replacement.id };
});

group("a runtime's preparation", () => {
  it.live("asks for a decision before it publishes a runtime", () =>
    Effect.gen(function* () {
      const { host, handle, instance } = yield* world({ mock: { needs: kernel } });

      const asked = yield* host.start({ ...call, key: "s1" }).pipe(Effect.flip);

      expect(asked._tag).toBe("DecisionRequiredProblem");
      expect(asked._tag === "DecisionRequiredProblem" && asked.decisions).toEqual([
        kernel,
      ]);
      expect(yield* handle.runtime).toBeNull();

      const started = yield* host.start({
        ...call,
        key: "s2",
        body: { decisions: { kernel: "fresh" } },
      });

      expect(started.started).toBe(true);
      expect(instance.decisions).toEqual([{ kernel: "fresh" }]);
    }).pipe(Effect.scoped),
  );

  it.live("restarts with the decisions the runtime it replaces started with", () =>
    Effect.gen(function* () {
      const { host, stream, instance } = yield* world({ mock: { needs: kernel } });

      yield* host.start({ ...call, body: { decisions: { kernel: "fresh" } } });
      yield* stream.until((entry) => describe(entry) === "runtime:ready");
      const replacement = yield* host.restart(call);
      yield* stream.until(
        (entry) =>
          describe(entry) === "runtime:ready" &&
          body<Protocol.Runtime>(entry).id === replacement.id,
      );

      expect(instance.decisions).toEqual([{ kernel: "fresh" }, { kernel: "fresh" }]);
    }).pipe(Effect.scoped),
  );

  it.live("shares one preparation between starts that arrive while it runs", () =>
    Effect.gen(function* () {
      let prepared = 0;
      const { host } = yield* world({
        wrap: (backend) => ({
          ...backend,
          prepare: (decisions) =>
            Effect.sync(() => (prepared += 1)).pipe(
              Effect.andThen(Effect.sleep(50)),
              Effect.andThen(backend.prepare(decisions)),
            ),
        }),
      });

      const [first, second] = yield* Effect.all(
        [host.start({ ...call, key: "a" }), host.start({ ...call, key: "b" })],
        { concurrency: "unbounded" },
      );

      expect(prepared).toBe(1);
      expect(first.runtime.id).toBe(second.runtime.id);
      expect(
        [first.started, second.started].toSorted((a, b) => Number(a) - Number(b)),
      ).toEqual([false, true]);
    }).pipe(Effect.scoped),
  );

  it.live("closes a preparation's scope once its runtime has ended", () =>
    Effect.gen(function* () {
      const released: Array<string> = [];
      const { host, handle, stream } = yield* world({
        wrap: (backend) => ({
          ...backend,
          prepare: (decisions) =>
            Effect.andThen(
              Effect.addFinalizer(() => Effect.sync(() => released.push("released"))),
              backend.prepare(decisions),
            ),
        }),
      });

      yield* host.start(call);
      yield* stream.until((entry) => describe(entry) === "runtime:ready");

      expect(released).toEqual([]);

      const stopped = yield* host.stop(call);

      yield* handle.awaitEnded(stopped.id);
      yield* Effect.sleep(10);

      expect(released).toEqual(["released"]);
    }).pipe(Effect.scoped),
  );

  it.live(
    "cancels a preparation that a stop arrives during, and prepares afresh after its release",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const order: Array<string> = [];
        let calls = 0;
        const { host, handle, stream } = yield* world({
          wrap: (backend) => ({
            ...backend,
            prepare: (decisions) =>
              Effect.suspend(() => {
                calls += 1;

                if (calls > 1) {
                  order.push("prepared again");

                  return backend.prepare(decisions);
                }

                return Effect.addFinalizer(() =>
                  Effect.sync(() => order.push("releasing")).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.andThen(Effect.sync(() => order.push("released"))),
                  ),
                ).pipe(
                  Effect.andThen(Deferred.succeed(entered, undefined)),
                  Effect.andThen(Effect.never),
                );
              }),
          }),
        });

        const starting = yield* host
          .start({ ...call, key: "s1" })
          .pipe(Effect.forkChild);

        yield* Deferred.await(entered);

        const stopped = yield* host.stop(call).pipe(Effect.flip);
        const refused = yield* Fiber.join(starting).pipe(Effect.flip);

        expect(stopped).toMatchObject({
          _tag: "NoRuntimeProblem",
          detail:
            "Document n1 has no runtime. The stop cancelled the one being prepared.",
        });
        expect(refused).toMatchObject({
          _tag: "ConflictProblem",
          detail: "A stop cancelled the runtime's preparation",
        });
        expect(yield* handle.runtime).toBeNull();

        const again = yield* host.start({ ...call, key: "s2" }).pipe(Effect.forkChild);

        // The release is held open, so a start that did not wait for it prepares now.
        yield* Effect.sleep(50);
        expect(order).toEqual(["releasing"]);
        yield* Deferred.succeed(release, undefined);

        const started = yield* Fiber.join(again);

        yield* stream.until((entry) => describe(entry) === "runtime:ready");
        expect(started.started).toBe(true);
        expect(order).toEqual(["releasing", "released", "prepared again"]);
      }).pipe(Effect.scoped),
  );

  it.live("answers the starts it held not-found when the notebook is removed", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const { host } = yield* world({
        wrap: (backend) => ({
          ...backend,
          prepare: () =>
            Effect.andThen(Deferred.succeed(entered, undefined), Effect.never),
        }),
      });
      const starting = yield* host.start(call).pipe(Effect.flip, Effect.forkChild);

      yield* Deferred.await(entered);
      yield* host.removeNotebook(n1);

      expect(yield* Fiber.join(starting)).toMatchObject({
        _tag: "NotFoundProblem",
        detail: "No document n1",
      });
    }).pipe(Effect.scoped),
  );

  for (const replaced of ["restart", "reset"] as const) {
    it.live(`cancels the preparation of a ${replaced}'s replacement for a stop`, () =>
      Effect.gen(function* () {
        const w = yield* replacing(replaced);
        const stopped = yield* w.host
          .stop({ ...call, key: "stop" })
          .pipe(Effect.timeout(1000));

        expect(stopped).toMatchObject({
          id: w.replacement,
          state: { status: "ended", outcome: { kind: "stopped" } },
        });
        // The backend never heard of the replacement, so it is sent no stop for it.
        expect(w.instance.calls.filter((made) => made.includes(w.replacement))).toEqual(
          [],
        );

        const again = yield* w.host.start({ ...call, key: "again" });

        expect(again.started).toBe(true);
        yield* w.handle.awaitRuntime(again.runtime.id);
        expect((yield* w.handle.runtime)?.state.status).toBe("ready");
        expect(w.log).toEqual([
          "acquired 1",
          "released 1",
          "acquired 2",
          "released 2",
          "acquired 3",
        ]);
      }).pipe(Effect.scoped),
    );

    it.live(`removes a notebook while a ${replaced}'s replacement prepares`, () =>
      Effect.gen(function* () {
        const w = yield* replacing(replaced);

        yield* w.host.removeNotebook(n1).pipe(Effect.timeout(1000));

        expect(w.host.record(n1)).toBeUndefined();
        expect(w.log).toEqual(["acquired 1", "released 1", "acquired 2", "released 2"]);
      }).pipe(Effect.scoped),
    );
  }

  it.live("discards a preparation once no start waits for it", () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const { host, handle, instance } = yield* world({
        wrap: holding(log, () => Effect.sleep(50)),
      });
      const start = (kernel: string) =>
        host.start({ ...call, body: { decisions: { kernel } } });
      const leaving = yield* Effect.forkChild(start("old"));

      yield* Effect.sleep(10);
      yield* Fiber.interrupt(leaving);

      const { runtime, started } = yield* start("new");

      expect(started).toBe(true);
      yield* handle.awaitRuntime(runtime.id);
      expect(instance.decisions).toEqual([{ kernel: "new" }]);
      expect(log).toEqual(["acquired 1", "released 1", "acquired 2"]);
    }).pipe(Effect.scoped),
  );

  it.live("leaves a preparation to the starts that still wait for it", () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const { host, instance } = yield* world({
        wrap: holding(log, () => Effect.sleep(50)),
      });
      const start = host.start({ ...call, body: { decisions: { kernel: "shared" } } });
      const leaving = yield* Effect.forkChild(start);
      const staying = yield* Effect.forkChild(start);

      yield* Effect.sleep(10);
      yield* Fiber.interrupt(leaving);

      expect((yield* Fiber.join(staying)).started).toBe(true);
      expect(instance.decisions).toEqual([{ kernel: "shared" }]);
      expect(log).toEqual(["acquired 1"]);
    }).pipe(Effect.scoped),
  );

  it.live.each(["restart", "stop", "refusal"] as const)(
    "begins no preparation before the one a %s gave up was released",
    (given) =>
      Effect.gen(function* () {
        const log: Array<string> = [];
        const { host, handle } = yield* world({
          wrap: holding(
            log,
            (nth) =>
              given === "refusal" && nth === 1
                ? Effect.fail(
                    new Problems.DecisionRequiredProblem({ decisions: [kernel] }),
                  )
                : Effect.void,
            Effect.sleep(50),
          ),
        });
        // A refused start answers while its preparation still releases what it acquired.
        const first = yield* Effect.option(host.start(call));

        if (first._tag === "Some") {
          yield* handle.awaitRuntime(first.value.runtime.id);
        }
        const next =
          given === "restart"
            ? yield* host.restart(call)
            : yield* (given === "stop" ? host.stop(call) : Effect.void).pipe(
                Effect.andThen(host.start(call)),
                Effect.map(({ runtime }) => runtime),
              );

        yield* handle.awaitRuntime(next.id);
        expect(log).toEqual(["acquired 1", "released 1", "acquired 2"]);
      }).pipe(Effect.scoped),
  );

  it.live("tells who waits for a start at once when the runtime is stopping", () =>
    Effect.gen(function* () {
      const { host, handle, stream } = yield* world({ mock: { stopDelay: 1000 } });
      const { runtime } = yield* host.start(call);

      yield* stream.until((entry) => describe(entry) === "runtime:ready");
      yield* host.stop(call);
      yield* handle.awaitRuntime(runtime.id).pipe(Effect.timeout(200));

      expect((yield* handle.runtime)?.state.status).toBe("stopping");
    }).pipe(Effect.scoped),
  );

  it.live("ends a runtime failed when its preparation fails", () =>
    Effect.gen(function* () {
      const { host, stream } = yield* world({
        wrap: (backend) => ({
          ...backend,
          prepare: () =>
            Effect.fail(new Backend.BackendError({ message: "no kernel today" })),
        }),
      });

      const started = yield* host.start(call);
      const events = yield* stream.until(
        (entry) => describe(entry) === "runtime:ended:failed",
      );
      const ended = last<Protocol.Runtime>(events);

      expect(started.started).toBe(true);
      expect(ended.state.status === "ended" && ended.state.outcome).toMatchObject({
        kind: "failed",
        message: "The engine's prepare failed: no kernel today",
      });
    }).pipe(Effect.scoped),
  );

  it.live.each(["its own code", "a dependency"] as const)(
    "ends a runtime failed when %s interrupts its preparation",
    (source) =>
      Effect.gen(function* () {
        const log: Array<string> = [];
        const { host, stream, instance } = yield* world({
          wrap: holding(log, (nth) =>
            nth === 1 ? interruptions[source] : Effect.void,
          ),
        });

        const first = yield* host.start({ ...call, key: "s1" }).pipe(soon);
        const failed = yield* stream.until(
          (entry) => describe(entry) === "runtime:ended:failed",
        );

        expect(first.started).toBe(true);
        expect(last<Protocol.Runtime>(failed)).toMatchObject({
          id: first.runtime.id,
          state: interrupted,
        });
        expect(
          instance.calls.filter((made) => made.includes(first.runtime.id)),
        ).toEqual([]);

        const again = yield* host.start({ ...call, key: "s2" }).pipe(soon);
        const ready = yield* stream.until(
          (entry) => describe(entry) === "runtime:ready",
        );

        expect(again.started).toBe(true);
        expect(last<Protocol.Runtime>(ready).id).toBe(again.runtime.id);
        expect(runtimes(failed)).toEqual(["runtime:starting", "runtime:ended:failed"]);
        expect(runtimes(ready)).not.toContain("runtime:ended:failed");
        expect(log).toEqual(["acquired 1", "released 1", "acquired 2"]);
      }).pipe(Effect.scoped),
  );

  it.live("answers every start that shared a preparation that was interrupted", () =>
    Effect.gen(function* () {
      const log: Array<string> = [];
      const { host, handle, stream } = yield* world({
        wrap: holding(log, () => Effect.andThen(Effect.sleep(50), Effect.interrupt)),
      });

      const [first, second] = yield* Effect.all(
        [host.start({ ...call, key: "a" }), host.start({ ...call, key: "b" })],
        { concurrency: "unbounded" },
      ).pipe(soon);

      expect(first.runtime.id).toBe(second.runtime.id);
      expect(first.started).not.toBe(second.started);
      yield* handle.awaitEnded(first.runtime.id).pipe(soon);
      expect((yield* handle.runtime)?.state).toMatchObject(interrupted);

      // A second preparation or a second end would show by now.
      yield* Effect.sleep(50);
      expect(runtimes(yield* stream.drain)).toEqual([
        "runtime:starting",
        "runtime:ended:failed",
      ]);
      expect(log).toEqual(["acquired 1", "released 1"]);
    }).pipe(Effect.scoped),
  );

  it.live(
    "ends a restart's replacement failed when its preparation is interrupted",
    () =>
      Effect.gen(function* () {
        const log: Array<string> = [];
        const { host, handle, stream, instance } = yield* world({
          wrap: holding(log, (nth) => (nth === 2 ? Effect.interrupt : Effect.void)),
        });
        const { runtime } = yield* host.start({ ...call, key: "s1" });

        yield* handle.awaitRuntime(runtime.id).pipe(soon);
        const replacement = yield* host.restart(call).pipe(soon);
        const failed = yield* stream
          .until((entry) => describe(entry) === "runtime:ended:failed")
          .pipe(soon);

        expect(last<Protocol.Runtime>(failed)).toMatchObject({
          id: replacement.id,
          state: interrupted,
        });
        expect(instance.calls.filter((made) => made.includes(replacement.id))).toEqual(
          [],
        );

        const again = yield* host.start({ ...call, key: "s2" }).pipe(soon);

        yield* handle.awaitRuntime(again.runtime.id).pipe(soon);
        expect((yield* handle.runtime)?.state.status).toBe("ready");
        expect(log).toEqual([
          "acquired 1",
          "released 1",
          "acquired 2",
          "released 2",
          "acquired 3",
        ]);
      }).pipe(Effect.scoped),
  );

  it.live.each([
    [
      "failure",
      Cause.fail(new Backend.BackendError({ message: "no kernel today" })),
      "no kernel today",
    ],
    ["defect", Cause.die(new Error("the kernel broke")), "the kernel broke"],
  ] as const)(
    "names the %s of a preparation that was interrupted as well",
    ([, cause, message]) =>
      Effect.gen(function* () {
        const { host, handle } = yield* world({
          wrap: holding([], () =>
            Effect.failCause(Cause.combine(Cause.interrupt(), cause)),
          ),
        });
        const { runtime } = yield* host.start(call).pipe(soon);

        yield* handle.awaitEnded(runtime.id).pipe(soon);
        expect((yield* handle.runtime)?.state).toMatchObject({
          status: "ended",
          outcome: {
            kind: "failed",
            message: `The engine's prepare failed: ${message}`,
          },
        });
      }).pipe(Effect.scoped),
  );

  it.live.each(["start", "restart"] as const)(
    "keeps the answer of a stop when the preparation of a %s then interrupts itself",
    (prepares) =>
      Effect.gen(function* () {
        const log: Array<string> = [];
        const entered = yield* Deferred.make<void>();
        const proceed = yield* Deferred.make<void>();
        const nth = prepares === "start" ? 1 : 2;
        const { host, handle, stream } = yield* world({
          // The stop's interruption is pending when the preparation raises its own.
          wrap: holding(log, (made) =>
            made === nth
              ? Deferred.succeed(entered, undefined).pipe(
                  Effect.andThen(Deferred.await(proceed)),
                  Effect.uninterruptible,
                  Effect.andThen(Effect.interrupt),
                )
              : Effect.void,
          ),
        });
        const starting = yield* host
          .start({ ...call, key: "s1" })
          .pipe(Effect.exit, Effect.forkChild);

        if (prepares === "restart") {
          const started = yield* Effect.flatMap(Fiber.join(starting), (exit) => exit);

          yield* handle.awaitRuntime(started.runtime.id).pipe(soon);
          yield* host.restart(call).pipe(soon);
        }
        yield* Deferred.await(entered).pipe(soon);
        const stopped = yield* host.stop(call).pipe(Effect.exit, soon);

        yield* Deferred.succeed(proceed, undefined);
        const exit = yield* Fiber.join(starting).pipe(soon);

        if (prepares === "start") {
          expect(yield* Effect.flip(stopped)).toMatchObject({
            _tag: "NoRuntimeProblem",
          });
          expect(yield* Effect.flip(exit)).toMatchObject({ _tag: "ConflictProblem" });
        } else {
          expect(yield* stopped).toMatchObject({
            state: { status: "ended", outcome: { kind: "stopped" } },
          });
        }

        const again = yield* host.start({ ...call, key: "s2" }).pipe(soon);

        yield* handle.awaitRuntime(again.runtime.id).pipe(soon);
        const shown = runtimes(
          yield* stream.until(
            (entry) =>
              describe(entry) === "runtime:ready" &&
              body<Protocol.Runtime>(entry).id === again.runtime.id,
          ),
        );

        expect(shown).not.toContain("runtime:ended:failed");
        expect(shown.slice(-2)).toEqual(["runtime:starting", "runtime:ready"]);
        expect(log.slice(-2)).toEqual([`released ${nth}`, `acquired ${nth + 1}`]);
      }).pipe(Effect.scoped),
  );

  it.live("asks for the decision of a preparation that was interrupted as well", () =>
    Effect.gen(function* () {
      const problem = new Problems.DecisionRequiredProblem({
        detail: "Which kernel?",
        decisions: [kernel],
      });
      const { host, handle } = yield* world({
        wrap: holding([], () =>
          Effect.failCause(Cause.combine(Cause.interrupt(), Cause.fail(problem))),
        ),
      });

      expect(yield* Effect.flip(host.start(call)).pipe(soon)).toMatchObject({
        _tag: "DecisionRequiredProblem",
      });
      expect(yield* handle.runtime).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.live.each([
    ["that waits", (work: Effect.Effect<never>) => work],
    [
      "that waits for work in the backend's scope",
      (work: Effect.Effect<never>, scope: Scope.Scope) =>
        Effect.gen(function* () {
          // The scope ends the work, then takes its time, and then ends the preparation.
          yield* Scope.addFinalizer(scope, Effect.sleep(50));
          yield* work.pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join));
        }),
    ],
    [
      "that waits for work in the scope of the host",
      (work: Effect.Effect<never>, _own: Scope.Scope, outer: Scope.Scope) =>
        Effect.gen(function* () {
          yield* Scope.addFinalizer(outer, Effect.sleep(50));
          yield* work.pipe(Effect.forkIn(outer), Effect.flatMap(Fiber.join));
        }),
    ],
  ] as const)(
    "publishes nothing when the host closes during a preparation %s",
    ([, wait]) =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const entered = yield* Deferred.make<void>();
        const working = Effect.andThen(
          Deferred.succeed(entered, undefined),
          Effect.never,
        );
        const { host, handle } = yield* world({
          wrap: (backend, own) => holding([], () => wait(working, own, scope))(backend),
        }).pipe(Scope.provide(scope));
        const starting = yield* host.start(call).pipe(Effect.forkChild);

        yield* Deferred.await(entered).pipe(soon);
        yield* Scope.close(scope, Exit.void).pipe(soon);
        const exit = yield* Fiber.await(starting).pipe(soon);

        expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
        expect(yield* handle.runtime).toBeNull();
      }),
  );
});

group("variable reports", () => {
  it.live("drops an update or unbind for a runtime that has ended", () =>
    Effect.gen(function* () {
      const { host, handle, stream, instance } = yield* world();

      yield* host.start(call);
      yield* stream.until((entry) => describe(entry) === "runtime:ready");
      yield* host.run({ ...call, body: { cells: [{ id: cellId("a") }] } });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");

      const first = instance.runtime();
      const stopped = yield* host.stop(call);

      yield* handle.awaitEnded(stopped.id);

      if (first === null) {
        return yield* Effect.die(new Error("No runtime started"));
      }

      yield* stream.drain;
      yield* instance.report(
        Backend.Event.VariableUpdated({ runtimeId: first, name: "x" }),
      );
      yield* instance.report(
        Backend.Event.VariableUnbound({ runtimeId: first, name: "x" }),
      );
      yield* host.start({ ...call, key: "again" });
      const events = yield* stream.until(
        (entry) => describe(entry) === "runtime:ready",
      );

      expect(
        events.map(describe).filter((name) => name.startsWith("variable")),
      ).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("binds a value carried forward at the revision it keeps", () =>
    Effect.gen(function* () {
      const { host, stream, instance } = yield* world({
        cells: [cell("a", "ask name?")],
      });
      yield* host.start(call);
      yield* stream.until((entry) => describe(entry) === "runtime:ready");
      yield* host.run({ ...call, body: { cells: [{ id: cellId("a") }] } });
      const pending = last<Protocol.Input>(
        yield* stream.until((entry) => describe(entry) === "input:pending"),
      );
      const carried = {
        execution_id: Schemas.ExecutionId.make("ex-earlier"),
        update: 2,
      };

      yield* instance.report(
        Backend.Event.VariableBound({
          executionId: pending.execution_id,
          name: "json",
          revision: carried,
        }),
      );
      const bound = yield* stream.until((entry) => entry.event === "variable");

      expect(last<Protocol.Variable>(bound)).toMatchObject({
        name: "json",
        execution_id: pending.execution_id,
        revision: carried,
      });
      yield* host.reply({ ...call, body: { inputId: pending.id, value: "ok" } });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
    }).pipe(Effect.scoped),
  );
});

group("input replies", () => {
  it.live(
    "answers a reply the engine refuses with its problem and keeps the input",
    () =>
      Effect.gen(function* () {
        const { host, stream } = yield* world({
          cells: [cell("a", "ask name?")],
          wrap: (backend) => ({
            ...backend,
            replyInput: (inputId) =>
              Effect.fail(
                new Problems.ConflictProblem({
                  detail: `The engine answered ${inputId}`,
                }),
              ),
          }),
        });

        yield* host.start(call);
        yield* stream.until((entry) => describe(entry) === "runtime:ready");
        yield* host.run({ ...call, body: { cells: [{ id: cellId("a") }] } });
        const asked = yield* stream.until(
          (entry) => describe(entry) === "input:pending",
        );
        const input = last<Protocol.Input>(asked);

        const refused = yield* host
          .reply({ ...call, body: { inputId: input.id, value: "Ada" } })
          .pipe(Effect.flip);

        expect(refused._tag).toBe("ConflictProblem");

        const fresh = yield* Effect.flatMap(host.events({ notebookId: n1 }), watch);
        const snapshot = yield* fresh.ready;
        const pending = snapshot
          .filter((entry) => entry.event === "input")
          .map((entry) => body<Protocol.Input>(entry).status);

        expect(pending).toEqual(["pending"]);
      }).pipe(Effect.scoped),
  );

  it.live("publishes the answer once the engine arranged its delivery", () =>
    Effect.gen(function* () {
      const { host, stream } = yield* world({
        cells: [cell("a", "ask name?")],
        wrap: (backend) => ({
          ...backend,
          replyInput: (inputId, value) =>
            Effect.andThen(
              Effect.sleep(20),
              backend.replyInput?.(inputId, value) ?? Effect.void,
            ),
        }),
      });

      yield* host.start(call);
      yield* stream.until((entry) => describe(entry) === "runtime:ready");
      yield* host.run({ ...call, body: { cells: [{ id: cellId("a") }] } });
      const asked = yield* stream.until((entry) => describe(entry) === "input:pending");
      const input = last<Protocol.Input>(asked);
      const replying = yield* host
        .reply({ ...call, body: { inputId: input.id, value: "Ada" } })
        .pipe(Effect.forkChild);

      yield* Effect.sleep(5);
      expect((yield* stream.drain).map(describe)).not.toContain("input:answered");

      const answered = yield* Fiber.join(replying);

      expect(answered.status).toBe("answered");
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
    }).pipe(Effect.scoped),
  );
});
