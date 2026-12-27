/**
 * The contract of a notebook's control: the commands that hand work to its backend or
 * take it back answer as the stream published the record, no backend command of one
 * runtime overlaps another, and a backend that waits delays only its own notebook.
 */
import { describe as group, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option, Scope, Semaphore } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Ids from "../src/Ids.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import {
  body,
  cell,
  cellId,
  describe,
  lockOf,
  project,
  projectId,
  setup,
  watch,
} from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const n1 = "n1";

const open = (host: Host.Interface, notebookId = n1) =>
  Effect.flatMap(host.events({ notebookId }), watch);

const startReady = (host: Host.Interface, notebookId = n1) =>
  Effect.gen(function* () {
    const stream = yield* open(host, notebookId);

    yield* stream.ready;

    const { runtime } = yield* host.start({ key: null, notebookId, body: {} });

    yield* stream.until((entry) => describe(entry) === "runtime:ready");

    return { stream, runtime };
  });

/** Every entry the notebook's log appends, recorded as it is written. */
const recorded = Effect.fnUntraced(function* (host: Host.Interface, notebookId = n1) {
  const entries: Array<Records.Entry> = [];

  yield* host.follow(notebookId, (entry) => {
    entries.push(entry);
  });

  return entries;
});

/** A run or runtime as the log last published it. */
const latest = <A extends { readonly id: string }>(
  entries: ReadonlyArray<Records.Entry>,
  kind: "run" | "runtime",
  id: string,
): A | undefined => {
  const published = entries.flatMap((entry) =>
    entry.event === kind && body<A>(entry).id === id ? [body<A>(entry)] : [],
  );

  return published.at(-1);
};

/** A host whose notebook `n1` uses `backend`, once its first runtime is ready. */
const ready = Effect.fnUntraced(function* (
  backend: Backend.Make,
  cells: ReadonlyArray<Protocol.CellInput> = [cell("a", "anything")],
) {
  const host = yield* Host.make();

  yield* host.addProject(project, { backend });
  yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make(n1),
    name: "Control",
    cells,
    backend,
  });

  const entries = yield* recorded(host);
  const { stream, runtime } = yield* startReady(host);

  return { host, entries, stream, runtime };
});

/** The commands a backend received, each as it began and as it returned. */
interface Trace {
  readonly calls: Array<string>;
  /** The most commands the backend had in flight at once. */
  most: number;
}

const trace = (): Trace => ({ calls: [], most: 0 });

/** Records in `seen` each command the backends `make` makes receive. */
const traced =
  (make: Backend.Make, seen: Trace): Backend.Make =>
  (context) =>
    Effect.map(make(context), (backend) => {
      let active = 0;
      const call = <A, E>(name: string, effect: Effect.Effect<A, E>) =>
        Effect.suspend(() => {
          active += 1;
          seen.most = Math.max(seen.most, active);
          seen.calls.push(name);

          return effect;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              active -= 1;
              seen.calls.push(`${name} returned`);
            }),
          ),
        );

      return {
        ...backend,
        start: (runtimeId, decisions) =>
          call("start", backend.start(runtimeId, decisions)),
        stop: (runtimeId) => call("stop", backend.stop(runtimeId)),
        interrupt: call("interrupt", backend.interrupt),
        cancel: (runId) => call("cancel", backend.cancel(runId)),
        replyInput: (inputId, value) =>
          call("reply", backend.replyInput?.(inputId, value) ?? Effect.void),
        runCells: (run) => call("run", backend.runCells(run)),
      };
    });

/** A backend `make` makes, whose reports the test can also make, as its engine would. */
const reachable = (make: Backend.Make) => {
  let report: ((event: Backend.Event) => Effect.Effect<void>) | null = null;
  const backend: Backend.Make = (context) => {
    report = context.report;

    return make(context);
  };

  return {
    backend,
    report: (event: Backend.Event) =>
      Effect.suspend(() =>
        report === null ? Effect.die(new Error("No backend was made")) : report(event),
      ),
  };
};

/**
 * A backend that plans the first cell of each run it receives and never runs it. On a
 * cancellation it reports that the run started, ended, or both, as an engine does
 * whose cell began as the cancellation reached it.
 */
const planning =
  (cancelling: { readonly starts: boolean; readonly ends: boolean }): Backend.Make =>
  ({ report }) => {
    const planned = new Map<string, Protocol.ExecutionId>();

    return Effect.succeed({
      prepare: () => Effect.void,
      start: (runtimeId) => report(Backend.Event.Running({ runtimeId })),
      stop: (runtimeId) => report(Backend.Event.Stopped({ runtimeId })),
      runCells: ({ runId, document, cellIds }) =>
        Effect.gen(function* () {
          const [first] = cellIds;
          const source = first === undefined ? undefined : document.cells.get(first);

          if (source === undefined) {
            return;
          }
          const id = Ids.execution();

          planned.set(runId, id);
          yield* report(
            Backend.Event.Planned({
              runId,
              executions: [
                { id, cellId: source.id, codeFingerprint: source.code_fingerprint },
              ],
            }),
          );
        }),
      cancel: (runId) =>
        Effect.gen(function* () {
          const id = planned.get(runId);

          if (cancelling.starts && id !== undefined) {
            yield* report(Backend.Event.Started({ executionId: id }));
          }

          if (cancelling.ends) {
            yield* report(Backend.Event.RunDone({ runId, outcome: "cancelled" }));
          }
        }),
      interrupt: Effect.void,
      replyInput: () => Effect.void,
      forget: () => Effect.void,
    });
  };

/** Numbers in [0, 1) from `seed`, so a schedule that fails picks the same commands again. */
const seeded = (seed: number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
};

group("a cancellation answers as the stream published the run", () => {
  it.live.each([
    {
      name: "reports nothing",
      starts: false,
      ends: false,
      released: false,
      state: { status: "queued" },
    },
    {
      name: "starts the run",
      starts: true,
      ends: false,
      released: false,
      state: { status: "running", started_at: expect.any(String) },
    },
    {
      name: "ends the run",
      starts: false,
      ends: true,
      released: false,
      state: { status: "completed", outcome: { kind: "cancelled" } },
    },
    {
      name: "starts and ends the run",
      starts: true,
      ends: true,
      released: false,
      state: {
        status: "completed",
        started_at: expect.any(String),
        outcome: { kind: "cancelled" },
      },
    },
    {
      name: "starts and ends a run an edit releases",
      starts: true,
      ends: true,
      released: true,
      state: {
        status: "completed",
        started_at: expect.any(String),
        outcome: { kind: "cancelled" },
      },
    },
  ])("answers when its backend $name", (scenario) =>
    Effect.gen(function* () {
      const { host, entries, stream } = yield* ready(planning(scenario));
      const run = yield* host.run({
        key: null,
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });

      yield* stream.until((entry) => describe(entry) === "execution:queued");

      // Without its cell the run is released as soon as it completes.
      if (scenario.released) {
        yield* host.edit({
          key: null,
          notebookId: n1,
          body: { changes: [{ kind: "delete_cell", id: cellId("a"), base_etag: "*" }] },
        });
      }

      const answer = yield* host.cancel({
        key: null,
        notebookId: n1,
        body: { runId: run.id },
      });

      expect(answer).toEqual(latest(entries, "run", run.id));
      expect(answer.state).toMatchObject(scenario.state);
      expect(
        entries.some(
          (entry) => entry.event === "run.removed" && entry.data["id"] === run.id,
        ),
      ).toBe(scenario.released);
    }).pipe(Effect.scoped),
  );

  it.live("answers a run still in the notebook's queue completed cancelled", () =>
    Effect.gen(function* () {
      const seen = trace();
      const { host, entries, stream } = yield* ready(
        traced(planning({ starts: false, ends: false }), seen),
        [cell("a", "anything"), cell("b", "anything")],
      );

      yield* host.run({
        key: null,
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      yield* stream.until((entry) => describe(entry) === "execution:queued");

      // The backend holds the first run, so the second waits in the notebook's queue.
      const queued = yield* host.run({
        key: null,
        notebookId: n1,
        body: { cells: [{ id: cellId("b") }] },
      });
      const answer = yield* host.cancel({
        key: null,
        notebookId: n1,
        body: { runId: queued.id },
      });

      expect(answer).toEqual(latest(entries, "run", queued.id));
      expect(answer.state).toMatchObject({
        status: "completed",
        started_at: null,
        outcome: { kind: "cancelled" },
      });
      expect(seen.calls).not.toContain("cancel");
    }).pipe(Effect.scoped),
  );

  it.live("answers a run its backend scheduled with the end the backend reported", () =>
    Effect.gen(function* () {
      const engine = reachable(planning({ starts: false, ends: true }));
      const { host, entries, stream, runtime } = yield* ready(engine.backend);
      const runId = Ids.run();

      yield* engine.report(
        Backend.Event.Scheduled({
          runtimeId: runtime.id,
          runId,
          origin: { kind: "runtime" },
        }),
      );
      yield* stream.until(
        (entry) => entry.event === "run" && body<Protocol.Run>(entry).id === runId,
      );

      const answer = yield* host.cancel({ key: null, notebookId: n1, body: { runId } });

      expect(answer).toEqual(latest(entries, "run", runId));
      expect(answer.state).toMatchObject({
        status: "completed",
        outcome: { kind: "cancelled" },
      });
    }).pipe(Effect.scoped),
  );
});

group("an input reply", () => {
  it.live(
    "ends the run of an input whose answer never reached the backend, and keeps the reply",
    () =>
      Effect.gen(function* () {
        const seen = trace();
        const mock = MockBackend.make();
        // The engine fails as it takes the answer.
        const failing: Backend.Make = (context) =>
          Effect.map(mock.backend(context), (backend) => ({
            ...backend,
            replyInput: () => Effect.die(new Error("The engine dropped the answer")),
          }));
        const { host, entries, stream } = yield* ready(traced(failing, seen), [
          cell("ask", "ask name?"),
        ]);
        const run = yield* host.run({
          key: null,
          notebookId: n1,
          body: { cells: [{ id: cellId("ask") }] },
        });
        const [asked] = (yield* stream.until(
          (entry) => describe(entry) === "input:pending",
        )).slice(-1);

        if (asked === undefined) {
          return yield* Effect.die(new Error("No input was asked for"));
        }

        const input = body<Protocol.Input>(asked);
        const reply = {
          key: "reply-1",
          notebookId: n1,
          body: { inputId: input.id, value: "Ada" },
        };
        const answered = yield* host.reply(reply);
        const handle = yield* host.notebook(n1);
        const settled = yield* handle
          .awaitRun(run.id)
          .pipe(Effect.timeoutOption("2 seconds"));

        expect(answered.status).toBe("answered");
        expect(Option.getOrUndefined(settled)?.state).toMatchObject({
          status: "completed",
          outcome: { kind: "failed" },
        });
        expect(
          entries
            .filter((entry) => entry.event === "execution")
            .map((entry) => body<Protocol.Execution>(entry))
            .findLast((execution) => execution.id === input.execution_id)?.state,
        ).toMatchObject({ status: "completed", outcome: { kind: "cancelled" } });
        // A retry of the accepted reply answers as the reply did, and another reply to the
        // answered input conflicts.
        expect(yield* host.reply(reply)).toEqual(answered);
        expect(
          (yield* Effect.flip(host.reply({ ...reply, key: "reply-2" })))._tag,
        ).toBe("ConflictProblem");
        expect(seen.calls.filter((call) => call === "reply")).toHaveLength(1);
        expect(seen.calls).toContain("cancel");
      }).pipe(Effect.scoped),
  );
});

group("a run its runtime scheduled", () => {
  it.live("drops a run a runtime scheduled once a replacement took over", () =>
    Effect.gen(function* () {
      const engine = reachable(planning({ starts: false, ends: true }));
      const { host, entries, stream, runtime } = yield* ready(engine.backend);
      const replacement = yield* host.restart({ key: null, notebookId: n1, body: {} });

      yield* stream.until(
        (entry) =>
          describe(entry) === "runtime:ready" &&
          body<Protocol.Runtime>(entry).id === replacement.id,
      );

      const late = Ids.run();
      const own = Ids.run();

      // The old runtime's report arrives once its replacement is ready.
      yield* engine.report(
        Backend.Event.Scheduled({
          runtimeId: runtime.id,
          runId: late,
          origin: { kind: "runtime" },
        }),
      );
      yield* engine.report(
        Backend.Event.Scheduled({
          runtimeId: replacement.id,
          runId: own,
          origin: { kind: "runtime" },
        }),
      );
      yield* stream.until(
        (entry) => entry.event === "run" && body<Protocol.Run>(entry).id === own,
      );

      expect(latest<Protocol.Run>(entries, "run", late)).toBeUndefined();
      expect(latest<Protocol.Run>(entries, "run", own)?.runtime_id).toBe(
        replacement.id,
      );
    }).pipe(Effect.scoped),
  );
});

group("a stop or interrupt answers as the stream published the runtime", () => {
  it.live.each([
    { name: "during its stop call", stopDelay: 0, status: "ended" },
    { name: "after its stop call returned", stopDelay: 100, status: "stopping" },
  ])("answers a stop whose backend reports the end $name", ({ stopDelay, status }) =>
    Effect.gen(function* () {
      const mock = MockBackend.make({ stopDelay });
      const { host, entries, stream, runtime } = yield* ready(mock.backend);
      const answer = yield* host.stop({ key: null, notebookId: n1, body: {} });

      expect(answer).toEqual(latest(entries, "runtime", runtime.id));
      expect(answer.state.status).toBe(status);

      yield* stream.until((entry) => describe(entry) === "runtime:ended:stopped");
    }).pipe(Effect.scoped),
  );

  it.live.each([
    { name: "keeps", exits: false, status: "ready" },
    { name: "ends", exits: true, status: "ended" },
  ])(
    "answers an interrupt that $name the runtime as the stream published it",
    ({ exits, status }) =>
      Effect.gen(function* () {
        const mock = MockBackend.make();
        // The engine crashes as the interrupt reaches it.
        const fragile: Backend.Make = (context) =>
          Effect.map(mock.backend(context), (backend) => ({
            ...backend,
            interrupt: exits
              ? Effect.suspend(() => {
                  const instance = mock.instances.get(context.notebookId);

                  return instance === undefined
                    ? Effect.void
                    : instance.crash("interrupted");
                })
              : backend.interrupt,
          }));
        const { host, entries, runtime } = yield* ready(fragile, [
          cell("a", "sleep 5000"),
        ]);

        yield* host.run({
          key: null,
          notebookId: n1,
          body: { cells: [{ id: cellId("a") }] },
        });

        const answer = yield* host.interrupt({ key: null, notebookId: n1, body: {} });

        expect(answer).toEqual(latest(entries, "runtime", runtime.id));
        expect(answer.state.status).toBe(status);
      }).pipe(Effect.scoped),
  );
});

group("no backend command of one runtime overlaps one of the next", () => {
  it.live(
    "starts a restart's replacement only once the old runtime's stop returned",
    () =>
      Effect.gen(function* () {
        const seen = trace();
        const mock = MockBackend.make();
        // The engine reports the runtime stopped, then finishes its cleanup.
        const lingering: Backend.Make = (context) =>
          Effect.map(mock.backend(context), (backend) => ({
            ...backend,
            stop: (runtimeId) =>
              Effect.andThen(backend.stop(runtimeId), Effect.sleep(120)),
          }));
        const { host, stream } = yield* ready(traced(lingering, seen), []);
        const replacement = yield* host.restart({
          key: null,
          notebookId: n1,
          body: {},
        });

        expect(replacement.state.status).toBe("starting");

        yield* stream.until(
          (entry) =>
            describe(entry) === "runtime:ready" &&
            body<Protocol.Runtime>(entry).id === replacement.id,
        );

        expect(seen.calls).toEqual([
          "start",
          "start returned",
          "stop",
          "stop returned",
          "start",
          "start returned",
        ]);
      }).pipe(Effect.scoped),
  );

  it.live(
    "starts a restart's replacement once the old runtime ends after its stop",
    () =>
      Effect.gen(function* () {
        const seen = trace();
        const mock = MockBackend.make({ stopDelay: 100 });
        const { host, entries, stream, runtime } = yield* ready(
          traced(mock.backend, seen),
          [],
        );
        const replacement = yield* host.restart({
          key: null,
          notebookId: n1,
          body: {},
        });

        expect(replacement.state.status).toBe("starting");
        expect(
          latest<Protocol.Runtime>(entries, "runtime", runtime.id)?.state.status,
        ).toBe("stopping");

        yield* stream.until(
          (entry) =>
            describe(entry) === "runtime:ready" &&
            body<Protocol.Runtime>(entry).id === replacement.id,
        );

        expect(seen.calls).toEqual([
          "start",
          "start returned",
          "stop",
          "stop returned",
          "start",
          "start returned",
        ]);
      }).pipe(Effect.scoped),
  );

  it.live(
    "starts a restart's replacement only once a cancellation's call returned",
    () =>
      Effect.gen(function* () {
        const seen = trace();
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        // The engine ends the old runtime on its own while it works on a cancellation.
        const engine = reachable((context) =>
          Effect.map(planning({ starts: false, ends: false })(context), (backend) => ({
            ...backend,
            stop: () => Effect.void,
            cancel: (runId) =>
              Effect.gen(function* () {
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(release);
                yield* backend.cancel(runId);
              }),
          })),
        );
        const { host, entries, stream, runtime } = yield* ready(
          traced(engine.backend, seen),
        );
        const run = yield* host.run({
          key: null,
          notebookId: n1,
          body: { cells: [{ id: cellId("a") }] },
        });

        yield* stream.until((entry) => describe(entry) === "execution:queued");

        const replacement = yield* host.restart({
          key: null,
          notebookId: n1,
          body: {},
        });
        const cancelling = yield* Effect.forkChild(
          host.cancel({ key: null, notebookId: n1, body: { runId: run.id } }),
        );

        yield* Deferred.await(entered);
        yield* engine.report(Backend.Event.Stopped({ runtimeId: runtime.id }));
        yield* stream.until((entry) => describe(entry) === "runtime:ended:stopped");
        // The notebook applies the end under its lock, so it is done once this
        // emit holds the lock.
        yield* host.emit({
          key: null,
          notebookId: n1,
          body: { type: "probe", data: null },
        });

        expect(seen.calls.filter((call) => call === "start")).toHaveLength(1);

        yield* Deferred.succeed(release, undefined);

        const answer = yield* Fiber.join(cancelling);

        expect(answer).toEqual(latest(entries, "run", run.id));
        expect(answer.state.status).toBe("completed");

        yield* stream.until(
          (entry) =>
            describe(entry) === "runtime:ready" &&
            body<Protocol.Runtime>(entry).id === replacement.id,
        );

        expect(seen.calls).toEqual([
          "start",
          "start returned",
          "run",
          "run returned",
          "stop",
          "stop returned",
          "cancel",
          "cancel returned",
          "start",
          "start returned",
        ]);
      }).pipe(Effect.scoped),
  );

  it.live("never sends a replacement's start once a stop took control first", () =>
    Effect.gen(function* () {
      const seen = trace();
      // The engine ends a runtime on its own once its stop call returned.
      const engine = reachable((context) =>
        Effect.map(planning({ starts: false, ends: false })(context), (backend) => ({
          ...backend,
          stop: () => Effect.void,
        })),
      );
      const { host, stream, runtime } = yield* ready(traced(engine.backend, seen), []);
      const handle = yield* host.notebook(n1);
      const replacement = yield* handle.restart(null);

      // With the notebook's lock held, the old runtime's end queues for it first, then a stop
      // that holds control. So the notebook publishes the replacement while the stop
      // waits, and the replacement's start waits for the control the stop holds.
      const stopping = yield* lockOf(handle).withPermits(1)(
        Effect.gen(function* () {
          yield* engine.report(Backend.Event.Stopped({ runtimeId: runtime.id }));
          yield* Effect.sleep(50);

          const stopping = yield* Effect.forkChild(handle.stop(null));

          yield* Effect.sleep(50);

          return stopping;
        }),
      );
      const answer = yield* Fiber.join(stopping);

      expect(answer).toMatchObject({
        id: replacement.id,
        state: { status: "ended", outcome: { kind: "stopped" } },
      });
      expect(
        (yield* stream.until(
          (entry) =>
            describe(entry) === "runtime:ended:stopped" &&
            body<Protocol.Runtime>(entry).id === replacement.id,
        )).some((entry) => describe(entry) === "runtime:starting"),
      ).toBe(true);
      expect(seen.calls).toEqual(["start", "start returned", "stop", "stop returned"]);
    }).pipe(Effect.scoped),
  );

  it.live(
    "keeps one command in flight on its backend whatever its clients send at once",
    () =>
      Effect.gen(function* () {
        const seen = trace();
        const random = seeded(7);
        const pause = Effect.suspend(() => Effect.sleep(Math.floor(random() * 4)));
        const mock = MockBackend.make({ stopDelay: 3 });
        // Each command takes a moment, and runtimes report their end after `stop`.
        const slow: Backend.Make = (context) =>
          Effect.map(mock.backend(context), (backend) => ({
            ...backend,
            start: (runtimeId, decisions) =>
              Effect.andThen(pause, backend.start(runtimeId, decisions)),
            stop: (runtimeId) => Effect.andThen(pause, backend.stop(runtimeId)),
            interrupt: Effect.andThen(pause, backend.interrupt),
            cancel: (runId) => Effect.andThen(pause, backend.cancel(runId)),
            runCells: (run) => Effect.andThen(pause, backend.runCells(run)),
          }));
        const { host } = yield* ready(traced(slow, seen), [
          cell("a", "sleep 5"),
          cell("b", "sleep 10"),
        ]);
        const runs: Array<string> = [];
        const call = { key: null, notebookId: n1, body: {} };
        const client = Effect.gen(function* () {
          for (let round = 0; round < 40; round += 1) {
            const pick = random();
            const target = runs[Math.floor(random() * runs.length)];
            const command: Effect.Effect<unknown, unknown> =
              pick < 0.35
                ? host
                    .run({
                      ...call,
                      body: { cells: [{ id: cellId(pick < 0.2 ? "a" : "b") }] },
                    })
                    .pipe(Effect.tap((run) => Effect.sync(() => runs.push(run.id))))
                : pick < 0.5 && target !== undefined
                  ? host.cancel({ ...call, body: { runId: target } })
                  : pick < 0.6
                    ? host.interrupt(call)
                    : pick < 0.75
                      ? host.restart(call)
                      : pick < 0.85
                        ? host.stop(call)
                        : host.start(call);

            yield* Effect.ignore(command);
          }
        });

        const finished = yield* Effect.all([client, client, client], {
          concurrency: "unbounded",
          discard: true,
        }).pipe(Effect.timeoutOption("20 seconds"));

        expect(Option.isSome(finished)).toBe(true);
        expect(seen.most).toBe(1);
        expect(runs.length).toBeGreaterThan(0);

        const handle = yield* host.notebook(n1);

        yield* Effect.ignore(host.stop(call));

        for (const runId of runs) {
          const settled = yield* handle
            .awaitRun(runId)
            .pipe(Effect.timeoutOption("5 seconds"));

          expect(Option.isSome(settled)).toBe(true);
          expect(Option.getOrUndefined(settled)?.state.status ?? "completed").toBe(
            "completed",
          );
        }
      }).pipe(Effect.scoped),
    60_000,
  );
});

/**
 * A backend that carries out its notebook's work on the notebook of the same id on
 * `child`, as the composite does: each command takes the backend's coordinator lock
 * and calls the child host, and a follower reports what the child publishes without
 * waiting.
 */
const coordinating =
  (child: Host.Interface): Backend.Make =>
  ({ notebookId, report }) => {
    const send = (event: Backend.Event) => Effect.runSync(report(event));

    return Effect.gen(function* () {
      const scope = yield* Scope.Scope;
      const coordinator = yield* Semaphore.make(1);
      const coordinated = <A, E>(effect: Effect.Effect<A, E>) =>
        coordinator.withPermits(1)(Effect.ignore(effect));
      /** The runtime a start opens, until the child publishes the runtime for it. */
      let opening: Protocol.RuntimeId | null = null;
      /** The runtime each child runtime stands for. */
      const runtimes = new Map<string, Protocol.RuntimeId>();
      /** The run each child run carries out, both ways. */
      const runs = new Map<string, Protocol.RunId>();
      const carried = new Map<string, string>();
      /** Child runs that ended before their run was known. */
      const ended = new Map<string, "succeeded" | "failed" | "cancelled">();

      const finish = (
        childRun: string,
        outcome: "succeeded" | "failed" | "cancelled",
      ) => {
        const runId = runs.get(childRun);

        if (runId === undefined) {
          ended.set(childRun, outcome);

          return;
        }
        runs.delete(childRun);
        carried.delete(runId);
        send(Backend.Event.RunDone({ runId, outcome }));
      };

      yield* child
        .follow(notebookId, (entry) => {
          if (entry.event === "runtime") {
            const record = body<Protocol.Runtime>(entry);

            if (!runtimes.has(record.id) && opening !== null) {
              runtimes.set(record.id, opening);
              opening = null;
            }
            const runtimeId = runtimes.get(record.id);

            if (runtimeId !== undefined && record.state.status === "ready") {
              send(Backend.Event.Running({ runtimeId }));
            }

            if (runtimeId !== undefined && record.state.status === "ended") {
              runtimes.delete(record.id);
              send(Backend.Event.Stopped({ runtimeId }));
            }
          } else if (entry.event === "run") {
            const record = body<Protocol.Run>(entry);

            if (record.state.status === "completed") {
              const kind = record.state.outcome.kind;

              finish(
                record.id,
                kind === "succeeded" || kind === "failed" ? kind : "cancelled",
              );
            }
          }
        })
        .pipe(Effect.orDie);

      const call = { key: null, notebookId, body: {} };

      return {
        prepare: () => Effect.void,
        start: (runtimeId) =>
          coordinated(
            Effect.gen(function* () {
              opening = runtimeId;

              const { runtime } = yield* child.start(call);

              // The child kept a runtime it had, so the notebook adopts it.
              if (opening !== null) {
                opening = null;
                runtimes.set(runtime.id, runtimeId);

                if (runtime.state.status === "ready") {
                  send(Backend.Event.Running({ runtimeId }));
                }
              }
            }),
          ),
        stop: (runtimeId) =>
          coordinated(
            child
              .stop(call)
              .pipe(
                Effect.catch(() =>
                  Effect.sync(() => send(Backend.Event.Stopped({ runtimeId }))),
                ),
              ),
          ),
        runCells: ({ runId, cellIds }) =>
          coordinated(
            child.run({ ...call, body: { cells: cellIds.map((id) => ({ id })) } }).pipe(
              Effect.tap((childRun) =>
                Effect.sync(() => {
                  runs.set(childRun.id, runId);
                  carried.set(runId, childRun.id);
                  const outcome = ended.get(childRun.id);

                  if (outcome !== undefined) {
                    ended.delete(childRun.id);
                    finish(childRun.id, outcome);
                  }
                }),
              ),
              Effect.tapError(() =>
                Effect.sync(() =>
                  send(Backend.Event.RunDone({ runId, outcome: "failed" })),
                ),
              ),
            ),
          ),
        cancel: (runId) =>
          coordinated(
            Effect.suspend(() => {
              const childRun = carried.get(runId);

              return childRun === undefined
                ? Effect.void
                : child.cancel({ ...call, body: { runId: childRun } });
            }),
          ),
        interrupt: coordinated(child.interrupt(call)),
        replyInput: () => coordinated(Effect.void),
        // The composite forgets a run without waiting for its coordinator.
        forget: () =>
          coordinated(Effect.void).pipe(Effect.forkIn(scope), Effect.asVoid),
      };
    });
  };

group("no deadlock across the host, notebook and coordinator locks", () => {
  it.live.each([
    "start",
    "run",
    "execute",
    "reply",
    "cancel",
    "interrupt",
    "stop",
  ] as const)(
    "answers another notebook while one notebook's backend call to %s waits",
    (command) =>
      Effect.gen(function* () {
        const host = yield* Host.make();
        const entered = yield* Deferred.make<void>();
        const waiting = yield* Deferred.make<void>();
        const mock = MockBackend.make();
        const held = <A, E>(name: typeof command, effect: Effect.Effect<A, E>) =>
          name === command
            ? Deferred.succeed(entered, undefined).pipe(
                Effect.andThen(Deferred.await(waiting)),
                Effect.andThen(effect),
              )
            : effect;
        // The first notebook's engine takes its time to act on one command, as a
        // composite whose engine call stalls does.
        const slow: Backend.Make = (context) =>
          Effect.map(mock.backend(context), (backend) => {
            const execute = backend.execute;

            return {
              ...backend,
              start: (runtimeId, decisions) =>
                held("start", backend.start(runtimeId, decisions)),
              runCells: (run) => held("run", backend.runCells(run)),
              execute:
                execute === undefined
                  ? undefined
                  : (run) => held("execute", execute(run)),
              replyInput: (inputId, value) =>
                held("reply", backend.replyInput?.(inputId, value) ?? Effect.void),
              cancel: (runId) => held("cancel", backend.cancel(runId)),
              interrupt: held("interrupt", backend.interrupt),
              stop: (runtimeId) => held("stop", backend.stop(runtimeId)),
            };
          });

        yield* host.addProject(project, { backend: mock.backend });
        yield* host.registerNotebook({
          projectId,
          id: Schemas.NotebookId.make(n1),
          name: "Slow",
          cells: [cell("slow", "sleep 5000"), cell("ask", "ask name?")],
          backend: slow,
        });
        yield* host.registerNotebook({
          projectId,
          id: Schemas.NotebookId.make("n2"),
          name: "Other",
          cells: [cell("a", "let x = 1")],
          backend: mock.backend,
        });

        const call = { key: null, notebookId: n1, body: {} };
        const runCell = (id: string) =>
          host.run({ ...call, body: { cells: [{ id: cellId(id) }] } });
        const acting: Fiber.Fiber<void, unknown> = yield* Effect.gen(function* () {
          if (command === "start") {
            return yield* Effect.forkChild(Effect.asVoid(host.start(call)));
          }

          const { stream } = yield* startReady(host);
          const running = Effect.gen(function* () {
            const run = yield* runCell("slow");

            yield* stream.until((entry) => describe(entry) === "execution:running");

            return run;
          });

          switch (command) {
            case "run":
              return yield* Effect.forkChild(Effect.asVoid(runCell("slow")));
            case "execute":
              return yield* Effect.forkChild(
                Effect.asVoid(host.execute({ ...call, body: { code: "let y = 2" } })),
              );
            case "reply": {
              yield* runCell("ask");

              const [asked] = (yield* stream.until(
                (entry) => describe(entry) === "input:pending",
              )).slice(-1);

              if (asked === undefined) {
                return yield* Effect.die(new Error("No input was asked for"));
              }

              return yield* Effect.forkChild(
                Effect.asVoid(
                  host.reply({
                    ...call,
                    body: { inputId: body<Protocol.Input>(asked).id, value: "Ada" },
                  }),
                ),
              );
            }
            case "cancel": {
              const run = yield* running;

              return yield* Effect.forkChild(
                Effect.asVoid(host.cancel({ ...call, body: { runId: run.id } })),
              );
            }
            case "interrupt":
              yield* running;

              return yield* Effect.forkChild(Effect.asVoid(host.interrupt(call)));
            case "stop":
              yield* running;

              return yield* Effect.forkChild(Effect.asVoid(host.stop(call)));
          }
        });

        yield* Deferred.await(entered);

        const edited = yield* Effect.gen(function* () {
          yield* host.start({ key: null, notebookId: "n2", body: {} });

          return yield* host.edit({
            key: null,
            notebookId: "n2",
            body: {
              changes: [
                { kind: "create_cell", cell: { id: cellId("b"), code: "use x" } },
              ],
            },
          });
        }).pipe(Effect.timeoutOption("2 seconds"));

        expect(edited._tag).toBe("Some");

        // A run is accepted before its dispatch, so only the other commands still wait.
        if (command !== "run" && command !== "execute") {
          expect(acting.pollUnsafe()).toBeUndefined();
        }

        yield* Deferred.succeed(waiting, undefined);
        yield* Fiber.join(acting);
      }).pipe(Effect.scoped),
  );

  it.live("calls its backend outside the lock, so the backend may call its host", () =>
    Effect.gen(function* () {
      const host = yield* Host.make({ retention: "50 millis" });
      const mock = MockBackend.make();
      const answered = new Set<string>();
      const missed = new Set<string>();
      const callback = <A, E>(name: string, effect: Effect.Effect<A, E>) =>
        host
          .emit({ key: null, notebookId: "n2", body: { type: name, data: null } })
          .pipe(
            Effect.timeoutOption("1 second"),
            Effect.orDie,
            Effect.tap((done) =>
              Effect.sync(() => (Option.isSome(done) ? answered : missed).add(name)),
            ),
            Effect.andThen(effect),
          );
      // Each command first publishes on another notebook of the same host and waits
      // until the host has it, which needs the lock.
      const calling: Backend.Make = (context) =>
        Effect.map(mock.backend(context), (backend) => {
          const execute = backend.execute;

          return {
            ...backend,
            start: (runtimeId, decisions) =>
              callback("start", backend.start(runtimeId, decisions)),
            runCells: (run) => callback("run", backend.runCells(run)),
            execute:
              execute === undefined
                ? undefined
                : (run) => callback("execute", execute(run)),
            replyInput: (inputId, value) =>
              callback("reply", backend.replyInput?.(inputId, value) ?? Effect.void),
            cancel: (runId) => callback("cancel", backend.cancel(runId)),
            interrupt: callback("interrupt", backend.interrupt),
            stop: (runtimeId) => callback("stop", backend.stop(runtimeId)),
            forget: (runId) => callback("forget", backend.forget(runId)),
          };
        });

      yield* host.addProject(project, { backend: mock.backend });
      yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make(n1),
        name: "Calling",
        cells: [
          cell("quick", "let x = 1"),
          cell("slow", "sleep 5000"),
          cell("ask", "ask name?"),
        ],
        backend: calling,
      });
      yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("n2"),
        name: "Other",
        cells: [],
        backend: mock.backend,
      });

      const call = { key: null, notebookId: n1, body: {} };
      const runCell = (id: string) =>
        host.run({ ...call, body: { cells: [{ id: cellId(id) }] } });
      const { stream } = yield* startReady(host);
      const handle = yield* host.notebook(n1);

      yield* handle.awaitRun((yield* runCell("quick")).id);
      yield* handle.awaitRun(
        (yield* host.execute({ ...call, body: { code: "let y = 2" } })).id,
      );

      const asking = yield* runCell("ask");
      const [asked] = (yield* stream.until(
        (entry) => describe(entry) === "input:pending",
      )).slice(-1);

      if (asked !== undefined) {
        yield* host.reply({
          ...call,
          body: { inputId: body<Protocol.Input>(asked).id, value: "Ada" },
        });
      }
      yield* handle.awaitRun(asking.id);

      const cancelled = yield* runCell("slow");

      yield* stream.until((entry) => describe(entry) === "execution:running");
      yield* host.cancel({ ...call, body: { runId: cancelled.id } });
      yield* runCell("slow");
      yield* stream.until((entry) => describe(entry) === "execution:running");
      yield* host.interrupt(call);
      // Completed runs leave once their retention passes, and the backend forgets them.
      yield* Effect.sleep(300);

      // The replacement's start goes out as the old runtime's stop call returns.
      const replacement = yield* host.restart(call);

      yield* stream.until(
        (entry) =>
          describe(entry) === "runtime:ready" &&
          body<Protocol.Runtime>(entry).id === replacement.id,
      );
      yield* host.stop(call);

      expect([...missed]).toEqual([]);
      expect([...answered].sort()).toEqual(
        [
          "cancel",
          "execute",
          "forget",
          "interrupt",
          "reply",
          "run",
          "start",
          "stop",
        ].sort(),
      );
    }).pipe(Effect.scoped),
  );

  it.live(
    "goes on after a runtime ends while its backend calls its host to take a run",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const released = yield* Deferred.make<void>();
        let caller: Host.Interface | null = null;
        // The engine tells its host it took the run, in a step nothing interrupts, once the
        // test lets it.
        const told = Effect.suspend(() =>
          caller === null
            ? Effect.void
            : Effect.ignore(
                caller.emit({
                  key: null,
                  notebookId: n1,
                  body: { type: "taken", data: null },
                }),
              ),
        );
        const engine = reachable((context) =>
          Effect.map(planning({ starts: false, ends: false })(context), (backend) => ({
            ...backend,
            runCells: (run) =>
              Deferred.succeed(entered, undefined).pipe(
                Effect.andThen(
                  Effect.uninterruptible(
                    Effect.andThen(Deferred.await(released), told),
                  ),
                ),
                Effect.andThen(backend.runCells(run)),
              ),
          })),
        );
        const { host, stream, runtime } = yield* ready(engine.backend);

        caller = host;

        yield* host.run({
          key: null,
          notebookId: n1,
          body: { cells: [{ id: cellId("a") }] },
        });
        yield* Deferred.await(entered);
        // The engine exits while the notebook hands it the run.
        yield* engine.report(
          Backend.Event.Exited({ runtimeId: runtime.id, reason: "crashed" }),
        );
        yield* stream.until((entry) => describe(entry) === "runtime:ended:failed");
        yield* Deferred.succeed(released, undefined);

        const edited = yield* host
          .edit({
            key: null,
            notebookId: n1,
            body: {
              changes: [
                { kind: "create_cell", cell: { id: cellId("b"), code: "later" } },
              ],
            },
          })
          .pipe(Effect.timeoutOption("2 seconds"));
        const started = yield* host
          .start({ key: null, notebookId: n1, body: {} })
          .pipe(Effect.timeoutOption("2 seconds"));

        expect(Option.isSome(edited)).toBe(true);
        expect(Option.isSome(started)).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.live("lets a backend wait, inside a command, for another notebook's command", () =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const mock = MockBackend.make();
      // The first notebook's engine runs a cell of the second before it takes its own
      // run, as a composite's coordinator runs its children.
      const parent: Backend.Make = (context) =>
        Effect.map(mock.backend(context), (backend) => ({
          ...backend,
          runCells: (run) =>
            Effect.gen(function* () {
              const child = yield* host.run({
                key: null,
                notebookId: "n2",
                body: { cells: [{ id: cellId("a") }] },
              });

              yield* Effect.flatMap(host.notebook("n2"), (handle) =>
                handle.awaitRun(child.id),
              );
            }).pipe(Effect.orDie, Effect.andThen(backend.runCells(run))),
        }));

      yield* host.addProject(project, { backend: mock.backend });
      yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make(n1),
        name: "Parent",
        cells: [cell("x", "let x = 1")],
        backend: parent,
      });
      yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("n2"),
        name: "Child",
        cells: [cell("a", "let a = 1")],
        backend: mock.backend,
      });
      yield* startReady(host, "n2");
      yield* startReady(host);

      const run = yield* host.run({
        key: null,
        notebookId: n1,
        body: { cells: [{ id: cellId("x") }] },
      });
      const settled = yield* Effect.flatMap(host.notebook(n1), (handle) =>
        handle.awaitRun(run.id),
      ).pipe(Effect.timeoutOption("3 seconds"));

      expect(Option.getOrUndefined(settled)?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    }).pipe(Effect.scoped),
  );

  it.live("hands over no run while an interrupt waits on its backend", () =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const waiting = yield* Deferred.make<void>();
      const mock = MockBackend.make();
      const slow: Backend.Make = (context) =>
        Effect.map(mock.backend(context), (backend) => ({
          ...backend,
          interrupt: Effect.andThen(Deferred.await(waiting), backend.interrupt),
        }));

      yield* host.addProject(project, { backend: slow });
      yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make(n1),
        name: "Runs",
        cells: [cell("first", "sleep 200"), cell("next", "sleep 300")],
        backend: slow,
      });

      const { stream } = yield* startReady(host);
      const first = yield* host.run({
        key: "r1",
        notebookId: n1,
        body: { cells: [{ id: cellId("first") }] },
      });

      yield* stream.until((entry) => describe(entry) === "execution:running");

      const interrupting = yield* Effect.forkChild(
        host.interrupt({ key: "i", notebookId: n1, body: {} }),
      );

      // The first run ends on its own and the next one is accepted while the
      // interrupt waits, so the interrupt must not reach the next run.
      yield* Effect.sleep(50);

      const next = yield* host.run({
        key: "r2",
        notebookId: n1,
        body: { cells: [{ id: cellId("next") }] },
      });

      yield* Effect.sleep(400);
      yield* Deferred.succeed(waiting, undefined);
      yield* Fiber.join(interrupting);

      const handle = yield* host.notebook(n1);

      expect((yield* handle.awaitRun(first.id))?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect((yield* handle.awaitRun(next.id))?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    }).pipe(Effect.scoped),
  );

  it.live(
    "completes every command of notebooks whose backends coordinate a child host",
    () =>
      Effect.gen(function* () {
        const ids = ["n1", "n2"] as const;
        const cells = [cell("a", "sleep 5"), cell("b", "sleep 15")];
        const child = yield* Host.make();
        const engines = MockBackend.make({ stopDelay: 2 });

        yield* child.addProject(project, { backend: engines.backend });

        const parent = yield* Host.make();
        const traces = { n1: trace(), n2: trace() };

        yield* parent.addProject(project, { backend: coordinating(child) });

        for (const id of ids) {
          yield* child.registerNotebook({
            projectId,
            id: Schemas.NotebookId.make(id),
            name: id,
            cells,
            backend: engines.backend,
          });
          yield* parent.registerNotebook({
            projectId,
            id: Schemas.NotebookId.make(id),
            name: id,
            cells,
            backend: traced(coordinating(child), traces[id]),
          });
          yield* startReady(parent, id);
        }

        const random = seeded(11);
        const runs: Array<{ readonly notebookId: string; readonly runId: string }> = [];
        const client = (notebookId: string) =>
          Effect.gen(function* () {
            const call = { key: null, notebookId, body: {} };

            for (let round = 0; round < 30; round += 1) {
              const pick = random();
              const own = runs.filter((run) => run.notebookId === notebookId);
              const target = own[Math.floor(random() * own.length)];
              const command: Effect.Effect<unknown, unknown> =
                pick < 0.4
                  ? parent
                      .run({
                        ...call,
                        body: { cells: [{ id: cellId(pick < 0.2 ? "a" : "b") }] },
                      })
                      .pipe(
                        Effect.tap((run) =>
                          Effect.sync(() => runs.push({ notebookId, runId: run.id })),
                        ),
                      )
                  : pick < 0.55 && target !== undefined
                    ? parent.cancel({ ...call, body: { runId: target.runId } })
                    : pick < 0.65
                      ? parent.interrupt(call)
                      : pick < 0.8
                        ? parent.restart(call)
                        : pick < 0.9
                          ? parent.stop(call)
                          : parent.start(call);

              yield* Effect.ignore(command);
            }
          });

        const finished = yield* Effect.all(
          ids.flatMap((id) => [client(id), client(id)]),
          { concurrency: "unbounded", discard: true },
        ).pipe(Effect.timeoutOption("30 seconds"));

        expect(Option.isSome(finished)).toBe(true);
        expect(traces.n1.most).toBe(1);
        expect(traces.n2.most).toBe(1);

        for (const id of ids) {
          const call = { key: null, notebookId: id, body: {} };
          const handle = yield* parent.notebook(id);
          const settled = yield* Effect.gen(function* () {
            const stopped = yield* Effect.option(parent.stop(call));

            if (Option.isSome(stopped)) {
              yield* handle.awaitEnded(stopped.value.id);
            }

            for (const { runId } of runs.filter((run) => run.notebookId === id)) {
              expect((yield* handle.awaitRun(runId))?.state.status ?? "completed").toBe(
                "completed",
              );
            }

            // The notebook still starts a runtime and runs a cell to its end.
            const { runtime } = yield* parent.start(call);

            yield* handle.awaitRuntime(runtime.id);

            const run = yield* parent.run({
              ...call,
              body: { cells: [{ id: cellId("a") }] },
            });

            return yield* handle.awaitRun(run.id);
          }).pipe(Effect.timeoutOption("10 seconds"));

          expect(Option.getOrUndefined(settled)?.state).toMatchObject({
            outcome: { kind: "succeeded" },
          });
        }
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live("fails the execution and run of a report it cannot apply", () =>
    Effect.gen(function* () {
      const mock = MockBackend.make();
      const { host, stream } = yield* ready(mock.backend, [cell("a", "sleep 50")]);
      const instance = mock.instances.get(n1);

      if (instance === undefined) {
        return yield* Effect.die(new Error("The mock backend was not created"));
      }
      yield* host.run({
        key: null,
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      const [running] = (yield* stream.until(
        (entry) => describe(entry) === "execution:running",
      )).slice(-1);

      if (running === undefined) {
        return yield* Effect.die(new Error("Nothing ran"));
      }
      yield* instance.report(
        Backend.Event.OutputDisplayed({
          executionId: body<Protocol.Execution>(running).id,
          // @ts-expect-error SAFETY: a table no engine describes, which cannot be copied.
          relation: { revision: () => "r1" },
        }),
      );

      // The engine goes on, and says that both succeeded.
      const events = yield* stream.until((entry) =>
        describe(entry).startsWith("run:completed"),
      );
      const failed = events.find(
        (entry) => describe(entry) === "execution:completed:failed",
      );
      const run = events.at(-1);
      const message = expect.stringContaining("OutputDisplayed");

      expect(failed && body<Protocol.Execution>(failed).state).toMatchObject({
        outcome: { error: { kind: "internal", message } },
      });
      expect(run && body<Protocol.Run>(run).state).toMatchObject({
        outcome: { kind: "failed", message },
      });
    }).pipe(Effect.scoped),
  );

  it.live("ends a runtime whose readiness it cannot apply", () =>
    Effect.gen(function* () {
      const { host, notebook, instance } = yield* setup({
        mock: { startDelay: 60_000 },
      });
      const { runtime } = yield* host.start({ key: null, notebookId: n1, body: {} });

      yield* instance.report(
        Backend.Event.Running({
          runtimeId: runtime.id,
          // @ts-expect-error SAFETY: a binding no engine declares, which has no fields.
          bindings: 1,
        }),
      );
      yield* notebook.awaitEnded(runtime.id);
      expect((yield* notebook.runtime)?.state).toMatchObject({
        outcome: { kind: "failed", message: expect.stringContaining("Running") },
      });
    }).pipe(Effect.scoped),
  );

  it.live("applies the reports after one it cannot apply", () =>
    Effect.gen(function* () {
      const mock = MockBackend.make();
      const { host, stream } = yield* ready(mock.backend);
      const instance = mock.instances.get(n1);

      if (instance === undefined) {
        return yield* Effect.die(new Error("The mock backend was not created"));
      }

      yield* instance.report(
        // @ts-expect-error SAFETY: a report without its record, as untyped code can make.
        Backend.Event.Segment({}),
      );
      yield* host.run({
        key: null,
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
    }).pipe(Effect.scoped),
  );
});
