import { expect, it } from "@effect/vitest";
import * as Bindings from "@mori/protocol/Bindings";
import { Arbitrary, Deferred, Effect, Fiber, Schema, Stream } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Ids from "../src/Ids.ts";
import type * as Protocol from "../src/Protocol.ts";
import { cell, cellId, project, projectId } from "./fixtures.ts";

const control = { kind: "number", min: 0, max: 2, step: 1 } as const;
const decodeBinding = Schema.decodeUnknownSync(Bindings.Binding);

const setup = Effect.fnUntraced(function* (
  duringCommit: Effect.Effect<void> = Effect.void,
  runDependent: boolean = false,
) {
  const writes: Array<Protocol.Json> = [];
  const reporter = yield* Deferred.make<Backend.Context["report"]>();
  const dispatched = yield* Deferred.make<Protocol.RunId>();
  const engine: Backend.Make = ({ report, schedule, currentDocument }) =>
    Effect.gen(function* () {
      yield* Deferred.succeed(reporter, report);
      let generation: Protocol.RuntimeId | undefined;
      return {
        prepare: () => Effect.void,
        start: (runtimeId) => {
          generation = runtimeId;
          return report(
            Backend.Event.Running({
              runtimeId,
              bindings: [{ id: "gravity", value: 0, control }],
            }),
          );
        },
        stop: (runtimeId) => report(Backend.Event.Stopped({ runtimeId })),
        commitBinding: (_id, value) =>
          Effect.gen(function* () {
            yield* duringCommit;
            writes.push(value);
            if (runDependent && generation && schedule && currentDocument) {
              yield* schedule(generation, currentDocument().version, [cellId("scene")]);
            }
          }),
        runCells: ({ runId }) =>
          Effect.andThen(
            report(Backend.Event.RunDone({ runId, outcome: "succeeded" })),
            Deferred.succeed(dispatched, runId).pipe(Effect.asVoid),
          ),
        cancel: () => Effect.void,
        interrupt: Effect.void,
        replyInput: () => Effect.void,
        forget: () => Effect.void,
      } satisfies Backend.Backend;
    });
  const host = yield* Host.make();
  yield* host.addProject(project, { backend: engine });
  const book = yield* host.registerNotebook({
    projectId,
    name: "Physics",
    backend: engine,
    cells: [cell("scene", "draw(gravity)")],
  });
  const request = { key: "start", notebookId: book.id, body: {} };
  const { runtime } = yield* host.start(request);
  yield* book.awaitRuntime(runtime.id);

  const bindingEvents = (cursor?: string) =>
    Effect.gen(function* () {
      const events = yield* host.events({
        notebookId: book.id,
        kinds: "mori.binding",
        cursor,
      });
      return yield* Stream.runCollect(
        events.pipe(Stream.takeUntil((e) => e.event === "ready")),
      );
    });
  const snapshot = Effect.map(bindingEvents(), (records) =>
    records
      .filter((e) => e.event === "mori.binding")
      .map((e) => decodeBinding(e.data[e.event])),
  );
  const commit = (key: string, body: Bindings.Commit) =>
    host.commitBinding({ key, notebookId: book.id, body: { ...body, id: "gravity" } });
  const report = yield* Deferred.await(reporter);
  return {
    book,
    host,
    runtime,
    commit,
    snapshot,
    writes,
    report,
    dispatched,
    bindingEvents,
  };
});

it.live("has a runtime's bindings in place as a wait for the runtime ends", () =>
  Effect.gen(function* () {
    const { book, host } = yield* setup();
    const replacement = yield* host.restart({
      key: null,
      notebookId: book.id,
      body: {},
    });

    yield* book.awaitRuntime(replacement.id);
    expect(yield* book.bindings).toMatchObject([
      { id: "gravity", runtime_id: replacement.id, revision: 0 },
    ]);
  }).pipe(Effect.scoped),
);

const gestures = Arbitrary.array(
  Arbitrary.schema(
    Schema.Struct({
      action: Schema.Literals(["capture", "deliver", "edit", "restart"]),
      reader: Schema.Literals(["left", "right"]),
      value: Schema.Literals([0, 1, 2]),
    }),
  ),
  { minLength: 1, maxLength: 24 },
);

it.live.prop(
  "commits each captured revision once across delayed deliveries, retries and restarts",
  [gestures],
  ([steps]) =>
    Effect.gen(function* () {
      const { book, host, runtime, commit, snapshot, writes } = yield* setup();
      const pending = new Map<string, { key: string; body: Bindings.Commit }>();
      const receipts = new Map<string, Bindings.Binding>();
      const accepted: Array<number> = [];
      let current: Bindings.Binding = {
        id: "gravity",
        runtime_id: runtime.id,
        revision: 0,
        value: 0,
        control,
      };
      for (const [index, { action, reader, value }] of steps.entries()) {
        const key = String(index);
        if (action === "restart") {
          const replacement = yield* host.restart({
            key,
            notebookId: book.id,
            body: {},
          });
          yield* book.awaitRuntime(replacement.id);
          current = {
            id: "gravity",
            control,
            runtime_id: replacement.id,
            revision: 0,
            value: 0,
          };
        } else {
          if (action === "capture" || action === "edit") {
            pending.set(reader, {
              key,
              body: {
                runtime_id: current.runtime_id,
                revision: current.revision,
                value,
              },
            });
          }
          const message = pending.get(reader);
          if (action !== "capture" && message) {
            const remembered = receipts.get(message.key);
            const attempt = commit(message.key, message.body);
            if (remembered !== undefined) {
              expect(yield* attempt).toEqual(remembered);
            } else if (
              message.body.runtime_id !== current.runtime_id ||
              message.body.revision !== current.revision
            ) {
              expect((yield* Effect.flip(attempt))._tag).toBe("StaleBindingProblem");
            } else {
              const next = message.body.value;
              if (next !== current.value) {
                accepted.push(Number(next));
                current = {
                  id: "gravity",
                  control,
                  runtime_id: current.runtime_id,
                  revision: current.revision + 1,
                  value: next,
                };
              }
              expect(yield* attempt).toEqual(current);
              receipts.set(message.key, current);
            }
          }
        }
        expect(yield* snapshot).toEqual([current]);
        expect(writes).toEqual(accepted);
      }
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 100 } },
);

it.live(
  "withdraws a live value that left its runtime, and answers no commit to it",
  () =>
    Effect.gen(function* () {
      const { runtime, commit, snapshot, writes, report, bindingEvents } =
        yield* setup();
      const cursor = (yield* bindingEvents()).at(-1)?.id;
      const body = { runtime_id: runtime.id, revision: 0 };

      // A report about a runtime the notebook does not hold changes nothing.
      yield* report(
        Backend.Event.BindingRemoved({ runtimeId: Ids.runtime(), id: "gravity" }),
      );
      expect(yield* commit("same", { ...body, value: 0 })).toMatchObject({
        revision: 0,
      });

      const removed = Backend.Event.BindingRemoved({
        runtimeId: runtime.id,
        id: "gravity",
      });

      yield* report(removed);
      yield* report(removed);
      const refused = yield* Effect.flip(commit("late", { ...body, value: 1 }));

      expect(refused._tag).toBe("NotFoundProblem");
      expect(writes).toEqual([]);
      expect(yield* snapshot).toEqual([]);
      expect(yield* bindingEvents(cursor)).toMatchObject([
        { event: "mori.binding.removed", data: { id: "gravity" } },
        { event: "ready" },
      ]);
    }).pipe(Effect.scoped),
);

it.live("drops the binding when the engine exits before acknowledging a commit", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const gate = Effect.andThen(
      Deferred.succeed(entered, undefined),
      Deferred.await(release),
    );
    const { book, runtime, commit, snapshot, report } = yield* setup(gate);
    const write = yield* Effect.forkChild(
      Effect.flip(commit("change", { runtime_id: runtime.id, revision: 0, value: 1 })),
    );
    yield* Deferred.await(entered);
    yield* report(
      Backend.Event.Exited({ runtimeId: runtime.id, reason: "Engine terminated" }),
    );
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(write))._tag).toBe("NoRuntimeProblem");
    yield* book.awaitEnded(runtime.id);
    expect(yield* snapshot).toEqual([]);
  }).pipe(Effect.scoped),
);

it.live("refuses a commit whose live value leaves while the engine takes it", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const { runtime, commit, snapshot, report } = yield* setup(
      Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(release)),
    );
    const write = yield* Effect.forkChild(
      Effect.flip(commit("change", { runtime_id: runtime.id, revision: 0, value: 1 })),
    );

    yield* Deferred.await(entered);
    yield* report(
      Backend.Event.BindingRemoved({ runtimeId: runtime.id, id: "gravity" }),
    );
    yield* Deferred.succeed(release, undefined);

    expect(yield* Fiber.join(write)).toMatchObject({
      _tag: "StaleBindingProblem",
      binding: null,
    });
    expect(yield* snapshot).toEqual([]);
  }).pipe(Effect.scoped),
);

it.live(
  "applies concurrent retries once and dispatches one dependent run for the winning writer",
  () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const gate = Effect.andThen(
        Deferred.succeed(entered, undefined),
        Deferred.await(release),
      );
      const { book, runtime, snapshot, commit, writes, dispatched, host } =
        yield* setup(gate, true);
      const body = { runtime_id: runtime.id, revision: 0, value: 1 };
      const first = yield* Effect.forkChild(commit("gravity", body));
      yield* Deferred.await(entered);
      const retry = yield* Effect.forkChild(commit("gravity", body));
      const peer = yield* Effect.forkChild(
        Effect.flip(commit("peer", { ...body, value: 2 })),
      );
      expect(yield* snapshot).toMatchObject([{ revision: 0, value: 0 }]);
      yield* Deferred.succeed(release, undefined);
      const confirmed = yield* Fiber.join(first);
      expect(yield* Fiber.join(retry)).toEqual(confirmed);
      expect((yield* Fiber.join(peer))._tag).toBe("StaleBindingProblem");
      const runId = yield* Deferred.await(dispatched);
      expect((yield* book.awaitRun(runId))?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const events = yield* host.events({ notebookId: book.id, kinds: "run" });
      const records = yield* Stream.runCollect(
        events.pipe(Stream.takeUntil((e) => e.event === "ready")),
      );
      expect(records.filter((e) => e.event === "run")).toHaveLength(1);
      expect(writes).toEqual([1]);
      expect(yield* snapshot).toEqual([confirmed]);
    }).pipe(Effect.scoped),
);

it.live(
  "rejects a gesture held across restart even when both generations have the same value and revision",
  () =>
    Effect.gen(function* () {
      const { book, host, runtime, commit, snapshot, writes, bindingEvents } =
        yield* setup();
      const before = yield* bindingEvents();
      const cursor = before.at(-1)?.id;
      expect(cursor).toBeDefined();
      const captured = { runtime_id: runtime.id, revision: 0, value: 0 };
      const receipt = yield* commit("before-restart", captured);
      yield* host.stop({ key: "end", notebookId: book.id, body: {} });
      yield* book.awaitEnded(runtime.id);
      expect(yield* snapshot).toEqual([]);
      const replacement = yield* host.start({
        key: "replace",
        notebookId: book.id,
        body: {},
      });
      yield* book.awaitRuntime(replacement.runtime.id);
      expect((yield* Effect.flip(commit("held-no-op", captured)))._tag).toBe(
        "StaleBindingProblem",
      );
      expect(
        (yield* Effect.flip(commit("held-write", { ...captured, value: 2 })))._tag,
      ).toBe("StaleBindingProblem");
      expect(yield* commit("before-restart", captured)).toEqual(receipt);
      expect(yield* snapshot).toMatchObject([
        { runtime_id: replacement.runtime.id, revision: 0, value: 0 },
      ]);
      const resumed = yield* bindingEvents(cursor);
      expect(resumed).toMatchObject([
        { event: "mori.binding.removed", data: { id: "gravity" } },
        {
          event: "mori.binding",
          data: {
            "mori.binding": {
              id: "gravity",
              runtime_id: replacement.runtime.id,
              revision: 0,
              value: 0,
            },
          },
        },
        { event: "ready" },
      ]);
      expect(writes).toEqual([]);
    }).pipe(Effect.scoped),
);
