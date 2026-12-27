import { describe as group, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";
import * as Backend from "../src/Backend.ts";
import * as Document from "../src/Document.ts";
import * as Host from "../src/Host.ts";
import * as Ids from "../src/Ids.ts";
import type * as Protocol from "../src/Protocol.ts";
import type * as Syntax from "@mori/protocol/Syntax";
import { Problems, Schemas } from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import {
  body,
  cell,
  cellId,
  describe,
  project,
  projectId,
  setup,
  watch,
} from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const n1 = "n1";

const open = (host: Host.Interface, request: Host.EventsRequest = { notebookId: n1 }) =>
  Effect.flatMap(host.events(request), watch);

const names = (entries: ReadonlyArray<Records.Entry>) => entries.map(describe);

const executionIds = (events: ReadonlyArray<Records.Entry>) =>
  events.flatMap((entry) =>
    entry.event === "execution" ? [body<Protocol.Execution>(entry).id] : [],
  );
const outputs = (events: ReadonlyArray<Records.Entry>) =>
  events.flatMap((entry) =>
    entry.event === "output" ? [body<Protocol.Output>(entry)] : [],
  );

/** The notebook's live runtime, which a test names in the reports it makes as its backend. */
const liveRuntime = (host: Host.Interface) =>
  Effect.flatMap(host.notebook(n1), (handle) => handle.runtime).pipe(
    Effect.flatMap((runtime) =>
      runtime === null
        ? Effect.die(new Error("The notebook has no runtime"))
        : Effect.succeed(runtime.id),
    ),
  );

const startReady = (host: Host.Interface, key = "start") =>
  Effect.gen(function* () {
    const stream = yield* open(host);
    yield* stream.ready;
    yield* host.start({ key, notebookId: n1, body: {} });
    yield* stream.until((entry) => describe(entry) === "runtime:ready");

    return stream;
  });

group("runtime lifecycle", () => {
  it.live("starts once and answers later starts with the live runtime", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const stream = yield* open(host);
      yield* stream.ready;
      const first = yield* host.start({ key: "s1", notebookId: n1, body: {} });
      expect(first.started).toBe(true);

      const events = yield* stream.until(
        (entry) => describe(entry) === "runtime:ready",
      );

      expect(events.map((entry) => [describe(entry), entry.data.request_id])).toEqual([
        ["runtime:starting", "s1"],
        ["runtime:starting", "s1"],
        ["runtime:ready", "s1"],
      ]);
      const second = yield* host.start({ key: "s2", notebookId: n1, body: {} });
      expect(second).toEqual({
        started: false,
        runtime: {
          ...first.runtime,
          marimo_version: "mock-1",
          state: { status: "ready" },
        },
      });
    }).pipe(Effect.scoped),
  );

  it.live("stops, keeps the ended runtime, and removes it before the next start", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const stream = yield* startReady(host);
      const stopped = yield* host.stop({ key: "stop", notebookId: n1, body: {} });

      // The mock reports the runtime stopped before its stop returns, so the answer
      // already shows it ended, as the stream does.
      expect(stopped.state).toMatchObject({
        status: "ended",
        outcome: { kind: "stopped" },
      });

      const ended = yield* stream.until(
        (entry) => describe(entry) === "runtime:ended:stopped",
      );

      expect(names(ended)).toEqual(["runtime:stopping", "runtime:ended:stopped"]);
      yield* host.start({ key: "again", notebookId: n1, body: {} });

      const restarted = yield* stream.until(
        (entry) => describe(entry) === "runtime:ready",
      );

      expect(names(restarted).slice(0, 2)).toEqual([
        "runtime.removed",
        "runtime:starting",
      ]);
      expect(restarted[0]?.data).toMatchObject({
        id: stopped.id,
        request_id: "again",
      });
    }).pipe(Effect.scoped),
  );

  it.live("restarts a ready runtime through one sequence under the restart key", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const stream = yield* startReady(host);

      const replacement = yield* host.restart({
        key: "restart",
        notebookId: n1,
        body: {},
      });

      expect(replacement.state).toEqual({ status: "starting", message: null });

      const events = yield* stream.until(
        (entry) =>
          describe(entry) === "runtime:ready" &&
          body<Protocol.Runtime>(entry).id === replacement.id,
      );

      expect(events.map((entry) => [describe(entry), entry.data.request_id])).toEqual([
        ["runtime:stopping", "restart"],
        ["runtime:ended:stopped", "restart"],
        ["runtime.removed", "restart"],
        ["runtime:starting", "restart"],
        ["runtime:starting", "restart"],
        ["runtime:ready", "restart"],
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("restarts only a ready runtime", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({ mock: { startDelay: 200 } });
      yield* host.start({ key: "start", notebookId: n1, body: {} });

      const error = yield* host
        .restart({ key: "restart", notebookId: n1, body: {} })
        .pipe(Effect.flip);

      expect(error._tag).toBe("ConflictProblem");
    }).pipe(Effect.scoped),
  );

  it.live("answers no-runtime before a start and after the runtime ends", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const call = { notebookId: n1, body: {} };

      const attempts: ReadonlyArray<Effect.Effect<unknown, { readonly _tag: string }>> =
        [
          host.stop({ key: "a", ...call }),
          host.restart({ key: "b", ...call }),
          host.interrupt({ key: "c", ...call }),
          host.run({
            key: "d",
            notebookId: n1,
            body: { cells: [{ id: cellId("a") }] },
          }),
        ];

      for (const attempt of attempts) {
        expect((yield* Effect.flip(attempt))._tag).toBe("NoRuntimeProblem");
      }

      const stream = yield* startReady(host);
      yield* host.stop({ key: "stop", ...call });
      yield* stream.until((entry) => describe(entry) === "runtime:ended:stopped");
      expect((yield* Effect.flip(host.interrupt({ key: "e", ...call })))._tag).toBe(
        "NoRuntimeProblem",
      );
    }).pipe(Effect.scoped),
  );

  it.live("fails a runtime that cannot start", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({ mock: { failStart: "no python" } });
      const stream = yield* open(host);
      yield* stream.ready;
      yield* host.start({ key: "start", notebookId: n1, body: {} });

      const [ended] = (yield* stream.until(
        (entry) =>
          entry.event === "runtime" && describe(entry).startsWith("runtime:ended"),
      )).slice(-1);

      expect(body<Protocol.Runtime>(ended).state).toMatchObject({
        status: "ended",
        outcome: { kind: "failed", message: "no python" },
      });
    }).pipe(Effect.scoped),
  );

  it.live("fails running work when the runtime exits on its own", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup({ cells: [cell("a", "sleep 5000")] });
      const stream = yield* startReady(host);
      yield* host.run({
        key: "run",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      yield* stream.until((entry) => describe(entry) === "execution:running");
      yield* instance.crash("segfault");

      const events = yield* stream.until(
        (entry) => describe(entry) === "runtime:ended:failed",
      );

      expect(names(events)).toEqual([
        "execution:completed:failed",
        "run:completed:failed",
        "runtime:ended:failed",
      ]);
      expect(body<Protocol.Run>(events[1]).state).toMatchObject({
        outcome: { kind: "failed", message: "segfault" },
      });
      expect(body<Protocol.Execution>(events[0]).state).toMatchObject({
        outcome: { kind: "failed", error: { kind: "internal", message: "segfault" } },
      });
    }).pipe(Effect.scoped),
  );

  it.live("ends in order: inputs, executions, runs, then the runtime", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({ cells: [cell("a", "ask name?")] });
      const stream = yield* startReady(host);
      yield* host.run({
        key: "run",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      yield* stream.until((entry) => describe(entry) === "input:pending");
      yield* host.stop({ key: "stop", notebookId: n1, body: {} });

      const events = yield* stream.until(
        (entry) => describe(entry) === "runtime:ended:stopped",
      );

      expect(names(events)).toEqual([
        "runtime:stopping",
        "input:cancelled",
        "execution:completed:cancelled",
        "run:completed:cancelled",
        "runtime:ended:stopped",
      ]);
      expect(events[1]?.data.request_id).toBe("stop");
    }).pipe(Effect.scoped),
  );
});

group("input replies", () => {
  it.live("publishes an input answered before what its answer led to", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({
        cells: [cell("a", "ask name?")],
        mock: { replyDelay: 50 },
      });
      const stream = yield* startReady(host);

      yield* host.run({
        key: "run",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });

      const asked = yield* stream.until((entry) => describe(entry) === "input:pending");
      const input = body<Protocol.Input>(asked.at(-1)!);
      const answer = yield* host.reply({
        key: "reply",
        notebookId: n1,
        body: { inputId: input.id, value: "Ada" },
      });
      const events = yield* stream.until(
        (entry) => describe(entry) === "run:completed:succeeded",
      );

      expect(answer.status).toBe("answered");
      expect(names(events).filter((name) => /^(input|execution):/.test(name))).toEqual([
        "input:answered",
        "execution:completed:succeeded",
      ]);
    }).pipe(Effect.scoped),
  );
});

group("runs", () => {
  it.live("leaves the document as it was, for a caller who may run and not edit", () =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const mock = MockBackend.make();
      const given: Array<string> = [];

      yield* host.addProject(project, { backend: mock.backend });
      const notebook = yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make(n1),
        name: "Shared",
        cells: [cell("a", "let x = 1\nshow one"), cell("b", "use x\nfail boom")],
        saved: true,
        operations: ["runtime.start", "runtime.run"],
        backend: (context) => {
          given.push(...Object.keys(context));

          return mock.backend(context);
        },
      });
      const before = yield* notebook.document;
      const stream = yield* startReady(host);
      const run = yield* host.run({
        key: "r1",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }, { id: cellId("b") }] },
      });
      yield* notebook.awaitRun(run.id);
      const after = yield* notebook.document;

      expect(before.savedEtag).toBe(before.etag);
      expect(after).toBe(before);
      expect(names(yield* stream.drain)).not.toContain("document");
      // What a backend is handed reads the document, asks for runs, and reports. None of
      // it writes, so no engine can edit for somebody who only asked for a run.
      expect(given.toSorted()).toEqual([
        "awaitUse",
        "currentDocument",
        "document",
        "notebookId",
        "report",
        "schedule",
      ]);
    }),
  );

  it.live(
    "publishes a run's records in order and binds variables before completing",
    () =>
      Effect.gen(function* () {
        const { host } = yield* setup();
        const stream = yield* startReady(host);

        const run = yield* host.run({
          key: "run",
          notebookId: n1,
          body: { cells: [{ id: cellId("a") }, { id: cellId("b") }] },
        });

        expect(run.state).toEqual({ status: "queued" });
        expect(run.origin).toEqual({ kind: "cells", cell_ids: ["a", "b"] });

        const events = yield* stream.until(
          (entry) => describe(entry) === "run:completed:succeeded",
        );

        expect(names(events)).toEqual([
          "run:queued",
          "execution:queued",
          "execution:queued",
          "run:running",
          "execution:running",
          "variable",
          "execution:completed:succeeded",
          "execution:running",
          "output",
          "execution:completed:succeeded",
          "run:completed:succeeded",
        ]);
        expect(events.every((entry) => entry.data.request_id === "run")).toBe(true);
        const bound = body<Protocol.Variable>(events[5]);
        expect(body<Protocol.Execution>(events[9]).state).toMatchObject({
          depends_on: { x: { execution_id: bound.execution_id, update: 0 } },
        });
      }).pipe(Effect.scoped),
  );

  it.live(
    "keeps the previous result until the next execution finishes and removes its bindings before that execution begins",
    () =>
      Effect.gen(function* () {
        const { host } = yield* setup();
        const stream = yield* startReady(host);
        const cells = { cells: [{ id: cellId("a") }] };
        yield* host.run({ key: "first", notebookId: n1, body: cells });

        const first = yield* stream.until(
          (entry) => describe(entry) === "run:completed:succeeded",
        );

        const previous = body<Protocol.Execution>(
          first.find((entry) => entry.event === "execution")!,
        );

        yield* host.run({ key: "second", notebookId: n1, body: cells });

        const second = yield* stream.until(
          (entry) => describe(entry) === "execution:queued",
        );

        expect(names(second)).toEqual([
          "run:queued",
          "variable.removed",
          "execution:queued",
        ]);
        const finished = yield* stream.until((entry) => entry.event === "run.removed");
        expect(names(finished).slice(-3)).toEqual([
          "execution:completed:succeeded",
          "execution.removed",
          "run.removed",
        ]);
        expect(finished.at(-2)?.data).toMatchObject({
          id: previous.id,
          request_id: "second",
        });
      }).pipe(Effect.scoped),
  );

  it.live(
    "keeps the displayed result through superseded attempts, then retires it on completion",
    () =>
      Effect.gen(function* () {
        const { host, instance } = yield* setup({ cells: [cell("a", "show 42")] });
        const stream = yield* startReady(host);
        yield* host.run({
          key: "first",
          notebookId: n1,
          body: { cells: [{ id: cellId("a") }] },
        });
        const first = yield* stream.until(
          (entry) => describe(entry) === "run:completed:succeeded",
        );
        const display = body<Protocol.Output>(
          first.find((entry) => entry.event === "output")!,
        );
        const runId = Ids.run();
        yield* instance.report(
          Backend.Event.Scheduled({
            runtimeId: yield* liveRuntime(host),
            runId,
            origin: { kind: "runtime" },
          }),
        );
        const fingerprint = yield* fingerprintOf(host, "a");
        const plan = (id: Protocol.ExecutionId) =>
          instance.report(
            Backend.Event.Planned({
              runId,
              executions: [{ id, cellId: cellId("a"), codeFingerprint: fingerprint }],
            }),
          );
        const queued = Ids.execution();
        yield* plan(queued);
        yield* stream.until((entry) => describe(entry) === "execution:queued");
        const snapshot = (cursor?: string) =>
          Effect.flatMap(
            open(host, { notebookId: n1, kinds: "execution,output", cursor }),
            (watcher) => watcher.ready,
          );
        const pending = yield* snapshot();
        expect(new Set(executionIds(pending))).toEqual(
          new Set([display.execution_id, queued]),
        );
        expect(outputs(pending)).toEqual([display]);
        yield* instance.report(
          Backend.Event.Completed({
            executionId: queued,
            outcome: {
              kind: "skipped",
              reason: "superseded",
              message: "Replaced before starting",
              related: [],
            },
          }),
        );
        yield* stream.until(
          (entry) => entry.event === "execution.removed" && entry.data.id === queued,
        );
        expect(executionIds(yield* snapshot())).toEqual([display.execution_id]);
        const replacement = Ids.execution();
        yield* plan(replacement);
        yield* instance.report(Backend.Event.Started({ executionId: replacement }));
        yield* instance.report(
          Backend.Event.OutputDisplayed({ executionId: replacement, media: null }),
        );
        yield* instance.report(
          Backend.Event.Completed({
            executionId: replacement,
            outcome: { kind: "succeeded" },
          }),
        );
        yield* instance.report(Backend.Event.RunDone({ runId, outcome: "succeeded" }));
        yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
        const settled = yield* snapshot();
        expect(executionIds(settled)).toEqual([replacement]);
        expect(outputs(settled)).toEqual([
          expect.objectContaining({ execution_id: replacement, media: null }),
        ]);

        const replay = yield* snapshot(pending.at(-1)?.id);
        const skippedRemoval = replay.findIndex(
          (entry) => entry.event === "execution.removed" && entry.data.id === queued,
        );
        expect(skippedRemoval).toBeGreaterThanOrEqual(0);
        const resumed = yield* snapshot(replay[skippedRemoval]?.id);
        expect(resumed.slice(0, -1)).toEqual(replay.slice(skippedRemoval + 1, -1));
        expect(outputs(resumed)).toEqual(outputs(settled));
        expect(
          resumed.filter((entry) => entry.event === "execution.removed"),
        ).toMatchObject([{ data: { id: display.execution_id } }]);
      }).pipe(Effect.scoped),
  );

  it.live("refuses a run that names a missing or changed cell", () =>
    Effect.gen(function* () {
      const { host, notebook } = yield* setup();
      yield* startReady(host);
      const document = yield* notebook.document;

      const missing = yield* host
        .run({
          key: "a",
          notebookId: n1,
          body: { cells: [{ id: cellId("a") }, { id: cellId("zz") }] },
        })
        .pipe(Effect.flip);

      expect(missing).toMatchObject({
        _tag: "PreconditionFailedProblem",
        index: 1,
        cell: null,
      });

      const changed = yield* host
        .run({
          key: "b",
          notebookId: n1,
          body: { cells: [{ id: cellId("a"), etag: "stale" }] },
        })
        .pipe(Effect.flip);

      expect(changed).toMatchObject({
        _tag: "PreconditionFailedProblem",
        index: 0,
        cell: { id: "a", etag: document.cells.get("a")?.etag },
        document: { etag: document.etag },
      });
    }).pipe(Effect.scoped),
  );

  it.live("cancels a queued run without touching the active one", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup({
        cells: [cell("slow", "sleep 150\nshow slow"), cell("next", "show next")],
      });

      const stream = yield* startReady(host);

      const active = yield* host.run({
        key: "r1",
        notebookId: n1,
        body: { cells: [{ id: cellId("slow") }] },
      });

      const queued = yield* host.run({
        key: "r2",
        notebookId: n1,
        body: { cells: [{ id: cellId("next") }] },
      });

      const acknowledged = yield* host.cancel({
        key: "c",
        notebookId: n1,
        body: { runId: queued.id },
      });

      expect(acknowledged).toMatchObject({
        id: queued.id,
        state: {
          status: "completed",
          started_at: null,
          outcome: { kind: "cancelled" },
        },
      });

      const events = yield* stream.until(
        (entry) => describe(entry) === "run:completed:succeeded",
      );

      const cancelled = events.find(
        (entry) =>
          entry.event === "run" &&
          body<Protocol.Run>(entry).id === queued.id &&
          describe(entry) === "run:completed:cancelled",
      );

      expect(body<Protocol.Run>(cancelled!).state).toMatchObject({ started_at: null });
      expect(body<Protocol.Run>(events.at(-1)!).id).toBe(active.id);
      expect(instance.calls.filter((call) => call.startsWith("run "))).toEqual([
        "run slow",
      ]);

      const again = yield* host
        .cancel({ key: "c2", notebookId: n1, body: { runId: queued.id } })
        .pipe(Effect.flip);

      expect(again._tag).toBe("ConflictProblem");

      const unknown = yield* host
        .cancel({ key: "c3", notebookId: n1, body: { runId: "run-nope" } })
        .pipe(Effect.flip);

      expect(unknown._tag).toBe("NotFoundProblem");
    }).pipe(Effect.scoped),
  );

  it.live("cancels the active run through the backend", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup({ cells: [cell("slow", "sleep 5000")] });
      const stream = yield* startReady(host);

      const run = yield* host.run({
        key: "r",
        notebookId: n1,
        body: { cells: [{ id: cellId("slow") }] },
      });

      yield* stream.until((entry) => describe(entry) === "execution:running");
      yield* host.cancel({ key: "c", notebookId: n1, body: { runId: run.id } });

      const events = yield* stream.until(
        (entry) => describe(entry) === "run:completed:cancelled",
      );

      expect(names(events)).toEqual([
        "execution:completed:cancelled",
        "run:completed:cancelled",
      ]);
      expect(instance.calls).toContain(`cancel ${run.id}`);
    }).pipe(Effect.scoped),
  );

  it.live("records the times its backend gives for an execution's start and end", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup({ cells: [cell("a", "let x = 1")] });
      const stream = yield* startReady(host);
      const runId = Schemas.RunId.make("run-timed");
      const executionId = Schemas.ExecutionId.make("ex-timed");
      const began = Schemas.Timestamp.make("2026-11-28T00:00:01.000Z");
      const ended = Schemas.Timestamp.make("2026-11-28T00:00:01.403Z");

      yield* instance.report(
        Backend.Event.Scheduled({
          runtimeId: yield* liveRuntime(host),
          runId,
          origin: { kind: "runtime" },
        }),
      );
      yield* instance.report(
        Backend.Event.Planned({
          runId,
          executions: [
            {
              id: executionId,
              cellId: cellId("a"),
              codeFingerprint: yield* fingerprintOf(host, "a"),
            },
          ],
        }),
      );
      yield* instance.report(Backend.Event.Started({ executionId, at: began }));
      yield* instance.report(
        Backend.Event.Completed({
          executionId,
          outcome: { kind: "succeeded" },
          at: ended,
        }),
      );

      const events = yield* stream.until(
        (entry) => describe(entry) === "execution:completed:succeeded",
      );
      const execution = body<Protocol.Execution>(events.at(-1)!);

      expect(execution.state).toMatchObject({ started_at: began, completed_at: ended });
    }).pipe(Effect.scoped),
  );

  it.live("interrupts active work and ends queued runs, keeping the runtime", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup({
        cells: [cell("slow", "sleep 5000"), cell("next", "show next")],
      });

      const stream = yield* startReady(host);

      const active = yield* host.run({
        key: "r1",
        notebookId: n1,
        body: { cells: [{ id: cellId("slow") }] },
      });

      const queued = yield* host.run({
        key: "r2",
        notebookId: n1,
        body: { cells: [{ id: cellId("next") }] },
      });

      yield* stream.until((entry) => describe(entry) === "execution:running");
      const runtime = yield* host.interrupt({ key: "i", notebookId: n1, body: {} });
      expect(runtime.state).toEqual({ status: "ready" });

      const events = yield* stream.until(
        (entry) =>
          entry.event === "run" &&
          body<Protocol.Run>(entry).id === active.id &&
          describe(entry) === "run:completed:cancelled",
      );

      expect(
        events
          .filter((entry) => entry.event === "run")
          .map((entry) => [body<Protocol.Run>(entry).id, describe(entry)]),
      ).toEqual([
        [queued.id, "run:completed:cancelled"],
        [active.id, "run:completed:cancelled"],
      ]);
      expect(instance.calls.filter((call) => call.startsWith("run "))).toEqual([
        "run slow",
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("treats an idle interrupt as a no-op that does not arm future work", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const stream = yield* startReady(host);
      yield* host.interrupt({ key: "i", notebookId: n1, body: {} });
      yield* host.run({
        key: "r",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });

      const events = yield* stream.until((entry) =>
        describe(entry).startsWith("run:completed"),
      );

      expect(describe(events.at(-1)!)).toBe("run:completed:succeeded");
    }).pipe(Effect.scoped),
  );

  it.live("answers an input once and conflicts on later replies", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({ cells: [cell("a", "ask name?")] });
      const stream = yield* startReady(host);
      yield* host.run({
        key: "r",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });

      const [pending] = (yield* stream.until(
        (entry) => describe(entry) === "input:pending",
      )).slice(-1);

      const input = body<Protocol.Input>(pending);
      expect(input).toMatchObject({ prompt: "name?", password: false, seq: 0 });

      const answered = yield* host.reply({
        key: "reply",
        notebookId: n1,
        body: { inputId: input.id, value: "Ada" },
      });

      expect(answered).toEqual({ ...input, status: "answered" });

      const events = yield* stream.until(
        (entry) => describe(entry) === "run:completed:succeeded",
      );

      expect(events[0]).toMatchObject({
        event: "input",
        data: { request_id: "reply" },
      });
      expect(events.find((entry) => entry.event === "output")?.data).toMatchObject({
        output: { media: { data: "Ada" } },
      });

      const again = yield* host
        .reply({
          key: "reply2",
          notebookId: n1,
          body: { inputId: input.id, value: "x" },
        })
        .pipe(Effect.flip);

      expect(again._tag).toBe("ConflictProblem");

      const unknown = yield* host
        .reply({
          key: "reply3",
          notebookId: n1,
          body: { inputId: "item-nope", value: "x" },
        })
        .pipe(Effect.flip);

      expect(unknown._tag).toBe("NotFoundProblem");
    }).pipe(Effect.scoped),
  );

  it.live("retains a scratch execution, then removes it after retention", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({ host: { retention: "200 millis" } });
      const stream = yield* startReady(host);

      const run = yield* host.execute({
        key: "x",
        notebookId: n1,
        body: { code: "show hi" },
      });

      expect(run.origin).toEqual({ kind: "code", code: "show hi" });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
      const snapshot = yield* Effect.flatMap(open(host), (s) => s.ready);
      expect(
        names(snapshot).filter((name) => /^(run|execution|output)(:|$)/.test(name)),
      ).toEqual(["run:completed:succeeded", "execution:completed:succeeded", "output"]);
      const removed = yield* stream.until((entry) => entry.event === "run.removed");
      expect(names(removed).filter((name) => name !== "attachment")).toEqual([
        "execution.removed",
        "run.removed",
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("names what changed a value, and never the request that bound it", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup({ cells: [cell("a", "let x = 1")] });
      const stream = yield* startReady(host);
      const run = yield* host.run({
        key: "binds",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
      const runtimeId = Schemas.RuntimeId.make(instance.runtime() ?? "");
      const updated = (cause?: Backend.Cause) =>
        Effect.andThen(
          instance.report(
            Backend.Event.VariableUpdated({ runtimeId, name: "x", cause }),
          ),
          Effect.map(
            stream.until((entry) => entry.event === "variable"),
            (events) => events.at(-1)?.data["request_id"],
          ),
        );

      expect(yield* updated({ requestId: "commit" })).toBe("commit");
      expect(yield* updated({ runId: run.id })).toBe("binds");
      expect(yield* updated()).toBeUndefined();
      yield* instance.report(Backend.Event.VariableUnbound({ runtimeId, name: "x" }));
      const unbound = yield* stream.until(
        (entry) => entry.event === "variable.removed",
      );
      expect(unbound.at(-1)?.data).not.toHaveProperty("request_id");
    }).pipe(Effect.scoped),
  );

  it.live("runs what a refused try cut off again for the request that cut it", () =>
    Effect.gen(function* () {
      const plain = { parameters: [], sql: null, manual: false };
      const mock = MockBackend.make({
        syntax: {
          engine: "mock",
          language: "mock",
          describe: () => ({ ...plain, language: "mock", reversible: true }),
        },
      });
      const backend: Backend.Make = (context) =>
        Effect.map(mock.backend(context), (made): Backend.Backend<unknown> => ({
          ...made,
          rehearse: ({ admit, cellId: id, document }) =>
            Effect.gen(function* () {
              if (document.cells.get(id)?.code !== "refuse me") {
                return Backend.Rehearsed.Fits({ drop: Effect.void });
              }
              yield* admit;

              return Backend.Rehearsed.Refused({
                cellId: id,
                error: {
                  source: "mock",
                  kind: "refused",
                  severity: "error",
                  message: "No",
                  range: null,
                  related: [],
                },
              });
            }),
        }));
      const host = yield* Host.make();
      yield* host.addProject(project, { backend });
      yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make(n1),
        name: "Tries",
        cells: [cell("a", "let x = 1")],
        backend,
      });
      const stream = yield* startReady(host);
      const type = (key: string, code: string) =>
        host.tryCell({
          key,
          notebookId: n1,
          body: { id: cellId("a"), base_etag: Schemas.Etag.make("*"), code },
        });

      expect((yield* type("first", "ask name?")).kind).toBe("accepted");
      yield* stream.until((entry) => entry.event === "input");
      expect((yield* type("second", "refuse me")).kind).toBe("refused");
      const again = yield* stream.until((entry) => describe(entry) === "run:queued");
      expect(again.at(-1)?.data).toMatchObject({ request_id: "second" });
    }).pipe(Effect.scoped),
  );

  it.live("removes a deleted cell's result for the request that deleted it", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({ cells: [cell("a", "let x = 1")] });
      const stream = yield* startReady(host);
      yield* host.run({
        key: "binds",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
      yield* host.edit({
        key: "deletes",
        notebookId: n1,
        body: {
          changes: [{ kind: "delete_cell", id: cellId("a"), base_etag: "*" }],
        },
      });
      const removed = yield* stream.until(
        (entry) => entry.event === "execution.removed",
      );
      expect(removed.at(-1)?.data).toMatchObject({ request_id: "deletes" });
    }).pipe(Effect.scoped),
  );

  it.live("advances an update and keeps the updating cell's result current", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup({
        cells: [cell("a", "let x = 1\nuse x")],
      });

      const stream = yield* startReady(host);
      yield* host.run({
        key: "r",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
      yield* instance.report(
        Backend.Event.VariableUpdated({
          runtimeId: Schemas.RuntimeId.make(instance.runtime() ?? ""),
          name: "x",
          preview: "2",
          exemptCell: cellId("a"),
        }),
      );
      const events = yield* stream.until((entry) => entry.event === "execution");
      const variable = body<Protocol.Variable>(events[0]);
      expect(variable).toMatchObject({
        name: "x",
        preview: "2",
        revision: { update: 1 },
      });
      expect(body<Protocol.Execution>(events[1]).state).toMatchObject({
        depends_on: { x: { execution_id: variable.execution_id, update: 1 } },
      });
    }).pipe(Effect.scoped),
  );

  it.live(
    "advances a completed result past an update its own code made, only from the revision just before",
    () =>
      Effect.gen(function* () {
        const { host, instance } = yield* setup({
          cells: [cell("a", "let x = 1\nuse x")],
        });

        const stream = yield* startReady(host);
        yield* host.run({
          key: "r",
          notebookId: n1,
          body: { cells: [{ id: cellId("a") }] },
        });
        const ran = yield* stream.until(
          (entry) => describe(entry) === "run:completed:succeeded",
        );
        const executionId = Schemas.ExecutionId.make(
          body<Protocol.Execution>(
            ran.find((entry) => describe(entry) === "execution:completed:succeeded")!,
          ).id,
        );
        const runtimeId = Schemas.RuntimeId.make(instance.runtime() ?? "");
        const updated = (preview: string) =>
          instance.report(
            Backend.Event.VariableUpdated({ runtimeId, name: "x", preview }),
          );
        const advanced = instance.report(
          Backend.Event.Advanced({ runtimeId, executionId, name: "x" }),
        );

        yield* updated("2");
        yield* advanced;

        const kept = yield* stream.until((entry) => entry.event === "execution");

        expect(body<Protocol.Execution>(kept.at(-1)!).state).toMatchObject({
          depends_on: { x: { execution_id: executionId, update: 1 } },
        });

        // The result missed the update to 2, so the one to 3 leaves it outdated.
        yield* updated("3");
        yield* updated("4");
        yield* advanced;
        yield* updated("5");

        const missed = yield* stream.until(
          (entry) =>
            entry.event === "variable" &&
            body<Protocol.Variable>(entry).preview === "5",
        );

        expect(names(missed)).toEqual(["variable", "variable", "variable"]);
      }).pipe(Effect.scoped),
  );
});

group("documents", () => {
  it.live("publishes changed cells, then removals, then the document", () =>
    Effect.gen(function* () {
      const { host, notebook } = yield* setup();
      const stream = yield* startReady(host);
      yield* host.run({
        key: "r",
        notebookId: n1,
        body: { cells: [{ id: cellId("b") }] },
      });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
      const before = yield* notebook.document;

      const response = yield* host.edit({
        key: "edit",
        notebookId: n1,
        body: {
          changes: [
            {
              kind: "replace_cell",
              base_etag: "*",
              cell: { id: cellId("a"), code: "let x = 2" },
            },
            { kind: "delete_cell", id: cellId("b"), base_etag: "*" },
          ],
        },
      });

      const events = yield* stream.until((entry) => entry.event === "document");
      expect(names(events)).toEqual([
        "cell",
        "execution.removed",
        "run.removed",
        "cell.removed",
        "document",
      ]);
      expect(
        events
          .filter((entry) => entry.event.startsWith("cell"))
          .every((entry) => entry.data.request_id === "edit"),
      ).toBe(true);
      expect(response.document.version).toBe(before.version + 1);
      expect(response.cells).toMatchObject({ a: { version: 2 }, b: null });
    }).pipe(Effect.scoped),
  );

  it.live("publishes nothing for an edit that changes nothing", () =>
    Effect.gen(function* () {
      const { host, notebook } = yield* setup();
      const stream = yield* open(host);
      yield* stream.ready;

      const response = yield* host.edit({
        key: "noop",
        notebookId: n1,
        body: {
          changes: [
            {
              kind: "replace_cell",
              base_etag: "*",
              cell: { id: cellId("a"), code: "let x = 1" },
            },
          ],
        },
      });

      yield* notebook.emit({ type: "test.marker", data: null }, null);
      const events = yield* stream.until((entry) => entry.event === "custom");
      expect(names(events)).toEqual(["custom"]);
      expect(response.document.version).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.live(
    "answers a stale edit with the first stale change and the current state",
    () =>
      Effect.gen(function* () {
        const { host, notebook } = yield* setup();
        const document = yield* notebook.document;

        const error = yield* host
          .edit({
            key: "stale",
            notebookId: n1,
            body: {
              changes: [
                { kind: "create_cell", cell: { id: cellId("c"), code: "" } },
                {
                  kind: "replace_cell",
                  base_etag: "0000000000000000",
                  cell: { id: cellId("b"), code: "" },
                },
              ],
            },
          })
          .pipe(Effect.flip);

        expect(error).toMatchObject({
          _tag: "PreconditionFailedProblem",
          index: 1,
          cell: { id: "b", etag: document.cells.get("b")?.etag },
          document: { etag: document.etag, version: 1 },
        });
        expect((yield* notebook.document).etag).toBe(document.etag);
      }).pipe(Effect.scoped),
  );

  it.live("lets one of two concurrent creates of the same cell win", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();

      const create = (key: string) =>
        host
          .edit({
            key,
            notebookId: n1,
            body: {
              changes: [
                { kind: "create_cell", cell: { id: cellId("same"), code: key } },
              ],
            },
          })
          .pipe(Effect.result);

      const results = yield* Effect.all([create("one"), create("two")], {
        concurrency: 2,
      });

      expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
      expect(results.filter((result) => result._tag === "Failure")).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.live("publishes the syntax of each revision with its document", () =>
    Effect.gen(function* () {
      let described = 0;
      const { host } = yield* setup({
        mock: {
          syntax: {
            engine: "mock",
            language: "mock",
            describe: (code) => {
              described += 1;
              return {
                language: code.startsWith("let") ? "mock" : "plaintext",
                parameters: [],
                sql: null,
                manual: false,
              };
            },
          },
        },
      });
      const stream = yield* open(host);
      const snapshot = yield* stream.ready;
      const first = body<Syntax.Syntax>(
        snapshot.find((entry) => entry.event === "mori.syntax")!,
      );

      expect(first.language).toBe("mock");
      expect(first.cells.a).toMatchObject({ language: "mock" });
      expect(first.cells.b).toMatchObject({ language: "plaintext" });

      const edited = yield* host.edit({
        key: "edit",
        notebookId: n1,
        body: {
          changes: [
            {
              kind: "replace_cell",
              base_etag: "*",
              cell: { id: cellId("b"), code: "show x" },
            },
          ],
        },
      });
      const events = yield* stream.until((entry) => entry.event === "mori.syntax");
      const next = body<Syntax.Syntax>(events.at(-1)!);

      expect(next.document_etag).toBe(edited.document.etag);
      expect(next.cells.b?.etag).toBe(edited.cells.b?.etag);
      // The unchanged cell keeps the description of its code.
      expect(described).toBe(3);
    }).pipe(Effect.scoped),
  );

  it.effect("publishes analysis only for the revision that is still current", () =>
    Effect.gen(function* () {
      const { host, notebook } = yield* setup({ mock: { analysisDelay: 50 } });
      const stream = yield* open(host);
      yield* stream.ready;

      for (const code of ["let x = 2", "let x = 3"]) {
        yield* host.edit({
          key: code,
          notebookId: n1,
          body: {
            changes: [
              { kind: "replace_cell", base_etag: "*", cell: { id: cellId("a"), code } },
            ],
          },
        });
      }

      // The analysis of the first document was under way during both edits, and the one
      // after it reads the last document.
      const published = yield* Effect.forkChild(
        stream.until((entry) => entry.event === "analysis"),
      );
      yield* TestClock.adjust("50 millis");
      yield* TestClock.adjust("50 millis");
      const events = yield* Fiber.join(published);
      const document = yield* notebook.document;
      const analysis = body<Protocol.Analysis>(events.at(-1)!);
      expect(analysis.document_etag).toBe(document.etag);
      expect(analysis.cells).toEqual({
        a: { defs: ["x"], refs: [], parents: [], diagnostics: [] },
        b: { defs: [], refs: ["x"], parents: ["a"], diagnostics: [] },
      });
      expect(events.filter((entry) => entry.event === "analysis")).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.live("saves to memory and checks If-Match against the document etag", () =>
    Effect.gen(function* () {
      const { host, notebook } = yield* setup();
      const document = yield* notebook.document;

      const stale = yield* host
        .save({ key: "s0", notebookId: n1, body: { ifMatch: ["nope"] } })
        .pipe(Effect.flip);

      expect(stale).toMatchObject({
        _tag: "PreconditionFailedProblem",
        index: 0,
        cell: null,
      });

      const saved = yield* host.save({
        key: "s1",
        notebookId: n1,
        body: { ifMatch: [document.etag] },
      });

      expect(saved.document.saved_etag).toBe(document.etag);
    }).pipe(Effect.scoped),
  );

  it.live("adopts code a save rewrote", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({
        mock: {
          save: (document) =>
            Effect.succeed({
              kind: "rewritten",
              cells: [...document.cells.values()].map((current) => ({
                id: current.id,
                code: current.code.toUpperCase(),
              })),
            }),
        },
      });

      const saved = yield* host.save({ key: "s", notebookId: n1, body: {} });
      expect(Object.keys(saved.cells)).toEqual(["a", "b"]);
      expect(saved.document.saved_etag).toBe(saved.document.etag);
    }).pipe(Effect.scoped),
  );
});

group("streams", () => {
  it.live("orders the snapshot parents before children", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const stream = yield* startReady(host);
      yield* host.run({
        key: "r",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }, { id: cellId("b") }] },
      });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
      yield* stream
        .until((entry) => entry.event === "analysis")
        .pipe(Effect.timeout("100 millis"), Effect.ignore);
      const snapshot = yield* Effect.flatMap(open(host), (opened) => opened.ready);
      expect(snapshot.map((entry) => entry.event)).toEqual([
        "notebook",
        "cell",
        "cell",
        "document",
        "analysis",
        "runtime",
        "attachment",
        "attachment",
        "run",
        "execution",
        "execution",
        "output",
        "variable",
        "ready",
      ]);
      expect(
        snapshot
          .slice(0, -1)
          .every((entry) => entry.id === undefined && entry.data.time === undefined),
      ).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live(
    "creates an attachment per stream and removes it when the stream closes",
    () =>
      Effect.gen(function* () {
        const { host } = yield* setup();

        const catalog = yield* Effect.flatMap(
          host.events({ kinds: "attachment" }),
          watch,
        );

        yield* catalog.ready;

        const attached = yield* Effect.scoped(
          Effect.gen(function* () {
            const stream = yield* open(host, {
              notebookId: n1,
              attachment: { identity: "agent-7", name: "" },
            });

            const snapshot = yield* stream.ready;

            return body<Protocol.Attachment>(
              snapshot.find((entry) => entry.event === "attachment")!,
            );
          }),
        );

        expect(attached).toMatchObject({
          identity: "agent-7",
          kind: "client",
          name: null,
        });

        const events = yield* catalog.until(
          (entry) => entry.event === "attachment.removed",
        );

        expect(
          events.map((entry) => [entry.event, entry.data.attachment ?? entry.data.id]),
        ).toEqual([
          ["attachment", attached],
          ["attachment.removed", attached.id],
        ]);
      }).pipe(Effect.scoped),
  );

  it.live("delivers custom events live and on replay, never in snapshots", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const stream = yield* open(host);
      const [ready] = (yield* stream.ready).slice(-1);
      yield* host.emit({
        key: "e1",
        notebookId: n1,
        body: { type: "test.note", data: { n: 1 } },
      });
      const [custom] = yield* stream.until((entry) => entry.event === "custom");
      expect(custom?.data).toEqual({
        custom: { type: "test.note", data: { n: 1 } },
        request_id: "e1",
        time: expect.any(String),
      });

      const replay = yield* Effect.flatMap(
        open(host, { notebookId: n1, cursor: ready?.id }),
        (s) => s.ready,
      );

      expect(replay.filter((entry) => entry.event === "custom")).toEqual([custom]);
      const snapshot = yield* Effect.flatMap(open(host), (s) => s.ready);
      expect(snapshot.some((entry) => entry.event === "custom")).toBe(false);

      const scoped = yield* Effect.flatMap(
        open(host, { notebookId: n1, cursor: ready?.id, runId: "run-x" }),
        (s) => s.ready,
      );

      expect(scoped.map((entry) => entry.event)).toEqual(["ready"]);
    }).pipe(Effect.scoped),
  );

  it.live("hands a follower each later event of its notebook as it is written", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const seen: Array<Records.Entry> = [];
      const following = yield* Scope.make();

      yield* host
        .follow(n1, (entry) => seen.push(entry))
        .pipe(Scope.provide(following));
      yield* host.emit({ key: null, notebookId: n1, body: { type: "t", data: 1 } });
      expect(seen.map((entry) => entry.event)).toEqual(["custom"]);

      yield* host.addProject(
        { ...project, name: "Renamed" },
        { backend: MockBackend.make().backend },
      );
      yield* host.emit({ key: null, notebookId: n1, body: { type: "t", data: 2 } });
      expect(seen.map((entry) => entry.data["custom"])).toEqual([
        { type: "t", data: 1 },
        { type: "t", data: 2 },
      ]);

      yield* Scope.close(following, Exit.void);
      yield* host.emit({ key: null, notebookId: n1, body: { type: "t", data: 3 } });
      expect(seen).toHaveLength(2);

      const missing = yield* host
        .follow("n-missing", () => {})
        .pipe(Effect.scoped, Effect.flip);

      expect(missing._tag).toBe("NotFoundProblem");
    }).pipe(Effect.scoped),
  );

  it.live("runs a mutation without a key on each call, keeping no receipt", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const stream = yield* open(host);

      yield* stream.ready;

      const publish = (key: string | null) =>
        host.emit({ key, notebookId: n1, body: { type: "t", data: key } });

      yield* publish("k");
      yield* publish("k");
      yield* publish(null);
      yield* publish(null);
      yield* host.emit({
        key: null,
        notebookId: n1,
        body: { type: "end", data: null },
      });

      const events = yield* stream.until(
        (entry) =>
          entry.event === "custom" && JSON.stringify(entry.data).includes("end"),
      );

      expect(
        events.flatMap((entry) =>
          entry.event === "custom" ? [entry.data["custom"]] : [],
        ),
      ).toEqual([
        { type: "t", data: "k" },
        { type: "t", data: null },
        { type: "t", data: null },
        { type: "end", data: null },
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("rejects an empty cursor, an empty run filter, and unknown kinds", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();

      for (const request of [
        { cursor: "" },
        { notebookId: n1, runId: "" },
        { kinds: "notebook,ghost" },
      ]) {
        expect((yield* Effect.flip(host.events(request)))._tag).toBe(
          "InvalidRequestProblem",
        );
      }

      expect((yield* Effect.flip(host.events({ notebookId: "nope" })))._tag).toBe(
        "NotFoundProblem",
      );
    }).pipe(Effect.scoped),
  );
});

group("catalog", () => {
  it.live("orders the host, projects, then each notebook with its runtime", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      yield* startReady(host);
      const snapshot = yield* Effect.flatMap(open(host, {}), (s) => s.ready);
      expect(snapshot.map((entry) => entry.event)).toEqual([
        "host",
        "project",
        "notebook",
        "runtime",
        "attachment",
        "ready",
      ]);
      expect(snapshot[0]?.data).toEqual({
        host: { operations: expect.arrayContaining(["runtime.run"]) },
      });
    }).pipe(Effect.scoped),
  );

  it.live("creates, renames, forks, and deletes notebooks", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const catalog = yield* Effect.flatMap(host.events({ kinds: "notebook" }), watch);
      yield* catalog.ready;

      const missingName = yield* host
        .create({ key: "c0", body: { project_id: Schemas.ProjectId.make("p1") } })
        .pipe(Effect.flip);

      expect(missingName._tag).toBe("InvalidRequestProblem");

      const created = yield* host.create({
        key: "c1",
        body: { project_id: Schemas.ProjectId.make("p1"), name: "Draft" },
      });

      expect(created).toMatchObject({ name: "Draft", path: null, project_id: "p1" });

      const renamed = yield* host.update({
        key: "u",
        notebookId: created.id,
        body: { name: "Final" },
      });

      expect(renamed.name).toBe("Final");
      const running = yield* host.create({
        key: "c2",
        body: { project_id: Schemas.ProjectId.make("p1"), name: "Running" },
      });

      yield* host.start({ key: "s", notebookId: running.id, body: {} });

      const live = yield* host
        .delete({ key: "d1", notebookId: running.id, body: {} })
        .pipe(Effect.flip);

      expect(live._tag).toBe("ConflictProblem");
      yield* host.delete({ key: "d2", notebookId: created.id, body: {} });

      const events = yield* catalog.until(
        (entry) => entry.event === "notebook.removed",
      );

      expect(
        events.map((entry) => [entry.event, entry.data.request_id ?? null]),
      ).toEqual([
        ["notebook", "c1"],
        ["notebook", "u"],
        ["notebook", "c2"],
        ["notebook.removed", "d2"],
      ]);
    }).pipe(Effect.scoped),
  );
});

const failure: Protocol.ExecutionOutcome = {
  kind: "failed",
  error: {
    kind: "exception",
    message: "boom",
    source: "mock",
    severity: "error",
    range: null,
    name: "MockError",
    traceback: null,
    related: [],
  },
};

const fingerprintOf = (notebook: Host.Interface, id: string) =>
  Effect.gen(function* () {
    const handle = yield* notebook.notebook(n1);

    return (yield* handle.document).cells.get(id)!.code_fingerprint;
  });

/** The latest completed execution of a cell among the events seen so far. */
const completedOf = (events: ReadonlyArray<Records.Entry>, id: string) =>
  events
    .values()
    .filter((entry) => describe(entry).startsWith("execution:completed"))
    .map((entry) => body<Protocol.Execution>(entry))
    .filter((execution) => execution.cell_id === id)
    .toArray()
    .at(-1);

group("removal", () => {
  it.live("removes a notebook whose runtime is live, with what its store holds", () =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const mock = MockBackend.make();
      const deleted: Array<string> = [];

      yield* host.addProject(project, {
        backend: mock.backend,
        delete: (record) =>
          Effect.sync(() => {
            deleted.push(record.id);
          }),
      });

      for (const id of ["n1", "n2"]) {
        yield* host.registerNotebook({
          projectId,
          id: Schemas.NotebookId.make(id),
          name: id,
          cells: [cell("slow", "sleep 5000")],
          backend: mock.backend,
        });
        yield* host.start({ key: `start-${id}`, notebookId: id, body: {} });
      }

      yield* host.removeNotebook("n1", { store: true });
      yield* host.removeNotebook("n2");

      expect(deleted).toEqual(["n1"]);
      expect(host.record("n1")).toBeUndefined();
      expect(host.record("n2")).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.live.each(["removeNotebook", "notebook.delete"] as const)(
    "leaves a notebook registered under the id while %s's store deleted the old one",
    (entry) =>
      Effect.gen(function* () {
        const host = yield* Host.make();
        const mock = MockBackend.make();
        const deleting = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();

        yield* host.addProject(project, {
          backend: mock.backend,
          delete: () =>
            Deferred.succeed(deleting, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
        });

        const register = (name: string) =>
          host.registerNotebook({
            projectId,
            id: Schemas.NotebookId.make(n1),
            name,
            cells: [],
            backend: mock.backend,
          });

        yield* register("Old");

        const removing = yield* Effect.forkChild(
          entry === "removeNotebook"
            ? host.removeNotebook(n1, { store: true })
            : host.delete({ key: null, notebookId: n1, body: {} }),
        );

        yield* Deferred.await(deleting);
        // While the store works, the old notebook leaves another way and a new one takes
        // its id.
        yield* host.removeNotebook(n1);
        yield* register("New");
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(removing);

        expect(host.record(n1)?.name).toBe("New");
      }).pipe(Effect.scoped),
  );

  it.live(
    "deletes what its store holds once the store takes a deletion it refused",
    () =>
      Effect.gen(function* () {
        const host = yield* Host.make();
        const mock = MockBackend.make();
        const attempts: Array<string> = [];
        const deleted = yield* Deferred.make<void>();

        yield* host.addProject(project, {
          backend: mock.backend,
          // The store is busy twice, as a file another process holds is, then deletes it.
          delete: (record) =>
            Effect.suspend(() => {
              attempts.push(record.id);

              return attempts.length <= 2
                ? Effect.fail(
                    new Problems.InternalProblem({ detail: "The file is busy" }),
                  )
                : Deferred.succeed(deleted, undefined);
            }),
        });
        yield* host.registerNotebook({
          projectId,
          id: Schemas.NotebookId.make(n1),
          name: "Busy",
          cells: [cell("a", "let x = 1")],
          backend: mock.backend,
        });
        yield* host.removeNotebook(n1, { store: true });

        expect(host.record(n1)).toBeUndefined();
        expect(attempts).toEqual([n1]);

        yield* Deferred.await(deleted).pipe(Effect.timeout("3 seconds"));

        expect(attempts).toEqual([n1, n1, n1]);
      }).pipe(Effect.scoped),
  );
});

group("dispatch", () => {
  it.live(
    "cancels queued runs as soon as a stop is accepted and sends them nowhere",
    () =>
      Effect.gen(function* () {
        const { host, instance } = yield* setup({
          cells: [cell("a", "sleep 300"), cell("b", "show b")],
        });

        const stream = yield* startReady(host);

        const active = yield* host.run({
          key: "r1",
          notebookId: n1,
          body: { cells: [{ id: cellId("a") }] },
        });

        yield* stream.until((entry) => describe(entry) === "execution:running");

        const queued = yield* host.run({
          key: "r2",
          notebookId: n1,
          body: { cells: [{ id: cellId("b") }] },
        });

        yield* host.stop({ key: "stop", notebookId: n1, body: {} });

        const events = yield* stream.until(
          (entry) => describe(entry) === "runtime:ended:stopped",
        );

        const runs = events
          .filter((entry) => entry.event === "run")
          .map((entry) => [body<Protocol.Run>(entry).id, describe(entry)]);

        expect(runs).toEqual([
          [queued.id, "run:queued"],
          [queued.id, "run:completed:cancelled"],
          [active.id, "run:completed:cancelled"],
        ]);
        expect(instance.calls.filter((call) => call.startsWith("run "))).toEqual([
          "run a",
        ]);
      }).pipe(Effect.scoped),
  );

  it.live(
    "waits for a run the runtime scheduled before handing over the next one",
    () =>
      Effect.gen(function* () {
        const { host, instance } = yield* setup({
          cells: [cell("a", "let x = 1"), cell("b", "show b")],
        });

        const stream = yield* startReady(host);
        const running = new Set<string>();
        let overlap = 0;

        const track = (entries: ReadonlyArray<Records.Entry>) => {
          for (const entry of entries) {
            if (entry.event !== "run") {
              continue;
            }
            const run = body<Protocol.Run>(entry);

            if (run.state.status === "running") {
              running.add(run.id);
            } else {
              running.delete(run.id);
            }
            overlap = Math.max(overlap, running.size);
          }
        };

        const scheduled = Schemas.RunId.make("run-runtime");
        const execution = Schemas.ExecutionId.make("ex-runtime");
        yield* instance.report(
          Backend.Event.Scheduled({
            runtimeId: yield* liveRuntime(host),
            runId: scheduled,
            origin: { kind: "runtime" },
          }),
        );
        yield* instance.report(
          Backend.Event.Planned({
            runId: scheduled,
            executions: [
              {
                id: execution,
                cellId: cellId("a"),
                codeFingerprint: yield* fingerprintOf(host, "a"),
              },
            ],
          }),
        );
        yield* instance.report(Backend.Event.Started({ executionId: execution }));
        track(yield* stream.until((entry) => describe(entry) === "execution:running"));

        const client = yield* host.run({
          key: "r",
          notebookId: n1,
          body: { cells: [{ id: cellId("b") }] },
        });

        yield* Effect.sleep(100);
        expect(instance.calls.filter((call) => call.startsWith("run "))).toEqual([]);
        yield* instance.report(
          Backend.Event.Completed({
            executionId: execution,
            outcome: { kind: "succeeded" },
          }),
        );
        yield* instance.report(
          Backend.Event.RunDone({ runId: scheduled, outcome: "succeeded" }),
        );
        track(
          yield* stream.until(
            (entry) =>
              describe(entry) === "run:completed:succeeded" &&
              body<Protocol.Run>(entry).id === client.id,
          ),
        );
        expect(instance.calls.filter((call) => call.startsWith("run "))).toEqual([
          "run b",
        ]);
        expect(overlap).toBe(1);
      }).pipe(Effect.scoped),
  );
});

group("lineage", () => {
  it.live("records no dependency on bindings of a runtime that restarted", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const stream = yield* startReady(host);
      yield* host.run({
        key: "r1",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }, { id: cellId("b") }] },
      });

      const first = yield* stream.until(
        (entry) => describe(entry) === "run:completed:succeeded",
      );

      expect(completedOf(first, "b")?.state).toMatchObject({
        depends_on: { x: { update: 0 } },
      });
      const replacement = yield* host.restart({ key: "re", notebookId: n1, body: {} });
      yield* stream.until(
        (entry) =>
          describe(entry) === "runtime:ready" &&
          body<Protocol.Runtime>(entry).id === replacement.id,
      );
      yield* host.run({
        key: "r2",
        notebookId: n1,
        body: { cells: [{ id: cellId("b") }] },
      });

      const second = yield* stream.until(
        (entry) => describe(entry) === "run:completed:succeeded",
      );

      expect(completedOf(second, "b")?.state).toMatchObject({
        depends_on: { x: null },
      });
    }).pipe(Effect.scoped),
  );

  it.live("records the names its own source reads after a later edit", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({
        cells: [cell("a", "let x = 1"), cell("b", "use x\nsleep 300")],
      });

      const stream = yield* startReady(host);
      yield* host.run({
        key: "r1",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
      yield* host.run({
        key: "r2",
        notebookId: n1,
        body: { cells: [{ id: cellId("b") }] },
      });
      yield* stream.until((entry) => describe(entry) === "execution:running");

      const edited = yield* host.edit({
        key: "e",
        notebookId: n1,
        body: {
          changes: [
            {
              kind: "replace_cell",
              base_etag: "*",
              cell: cell("b", "use y\nsleep 300"),
            },
          ],
        },
      });

      yield* stream.until(
        (entry) =>
          entry.event === "analysis" &&
          body<Protocol.Analysis>(entry).document_etag === edited.document.etag,
      );

      const events = yield* stream.until(
        (entry) => describe(entry) === "run:completed:succeeded",
      );

      const state = completedOf(events, "b")?.state;
      expect(state).toMatchObject({ depends_on: { x: { update: 0 } } });
      expect(
        Object.keys(state?.status === "completed" ? state.depends_on : {}),
      ).toEqual(["x"]);
    }).pipe(Effect.scoped),
  );

  it.live("keeps a variable named __proto__ as a dependency key", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({
        cells: [cell("a", "let __proto__ = 1"), cell("b", "use __proto__")],
      });

      const stream = yield* startReady(host);
      yield* host.run({
        key: "r",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }, { id: cellId("b") }] },
      });

      const events = yield* stream.until(
        (entry) => describe(entry) === "run:completed:succeeded",
      );

      const state = completedOf(events, "b")?.state;
      const dependsOn = state?.status === "completed" ? state.depends_on : {};
      expect(Object.hasOwn(dependsOn, "__proto__")).toBe(true);
      expect(JSON.stringify(dependsOn)).toBe(
        JSON.stringify(
          Object.fromEntries([
            ["__proto__", { execution_id: completedOf(events, "a")?.id, update: 0 }],
          ]),
        ),
      );
    }).pipe(Effect.scoped),
  );
});

group("run outcomes", () => {
  it.live("fails a run whose member failed, even after the member was replaced", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup();
      const stream = yield* startReady(host);
      const fingerprint = yield* fingerprintOf(host, "a");
      const outcomes: Array<string> = [];

      for (const replaced of [false, true]) {
        const runId = Ids.run();
        const first = Ids.execution();
        yield* instance.report(
          Backend.Event.Scheduled({
            runtimeId: yield* liveRuntime(host),
            runId,
            origin: { kind: "runtime" },
          }),
        );
        yield* instance.report(
          Backend.Event.Planned({
            runId,
            executions: [
              { id: first, cellId: cellId("a"), codeFingerprint: fingerprint },
            ],
          }),
        );
        yield* instance.report(Backend.Event.Started({ executionId: first }));
        yield* instance.report(
          Backend.Event.Completed({ executionId: first, outcome: failure }),
        );

        if (replaced) {
          const second = Ids.execution();
          yield* instance.report(
            Backend.Event.Planned({
              runId,
              executions: [
                { id: second, cellId: cellId("a"), codeFingerprint: fingerprint },
              ],
            }),
          );
          yield* instance.report(Backend.Event.Started({ executionId: second }));
          yield* instance.report(
            Backend.Event.Completed({
              executionId: second,
              outcome: { kind: "succeeded" },
            }),
          );
        }

        yield* instance.report(Backend.Event.RunDone({ runId, outcome: "succeeded" }));

        const events = yield* stream.until(
          (entry) =>
            entry.event === "run" &&
            body<Protocol.Run>(entry).id === runId &&
            body<Protocol.Run>(entry).state.status === "completed",
        );

        outcomes.push(describe(events.at(-1)!));
      }

      expect(outcomes).toEqual(["run:completed:failed", "run:completed:failed"]);
    }).pipe(Effect.scoped),
  );

  it.live("cancels a replaced execution's pending input before removing it", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup({ cells: [cell("a", "ask name?")] });
      const stream = yield* startReady(host);
      yield* host.run({
        key: "r",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
      const asked = yield* stream.until((entry) => describe(entry) === "input:pending");
      const previous = body<Protocol.Input>(asked.at(-1)!).execution_id;
      const runId = Ids.run();
      yield* instance.report(
        Backend.Event.Scheduled({
          runtimeId: yield* liveRuntime(host),
          runId,
          origin: { kind: "runtime" },
        }),
      );
      yield* instance.report(
        Backend.Event.Planned({
          runId,
          executions: [
            {
              id: Ids.execution(),
              cellId: cellId("a"),
              codeFingerprint: yield* fingerprintOf(host, "a"),
            },
          ],
        }),
      );

      const events = yield* stream.until(
        (entry) => entry.event === "execution.removed" && entry.data.id === previous,
      );

      expect(names(events).filter((name) => name !== "run:queued")).toEqual([
        "input:cancelled",
        "execution:completed:cancelled",
        "execution.removed",
      ]);
    }).pipe(Effect.scoped),
  );
});

const upper = (state: Document.State) =>
  [...state.cells.values()].map((current) => ({
    id: current.id,
    code: current.code.toUpperCase(),
  }));

group("execution causes", () => {
  it.live(
    "records a cause a backend learns after planning, on an unfinished execution of the same run",
    () =>
      Effect.gen(function* () {
        const { host, instance } = yield* setup();
        const stream = yield* startReady(host);
        const runId = Ids.run();
        const other = Ids.run();
        const [a, b, c] = [Ids.execution(), Ids.execution(), Ids.execution()];
        const execution = (id: Protocol.ExecutionId) => ({
          id,
          cellId: cellId(id === c ? "b" : id === a ? "a" : "b"),
          codeFingerprint: "",
        });

        yield* instance.report(
          Backend.Event.Scheduled({
            runtimeId: yield* liveRuntime(host),
            runId,
            origin: { kind: "runtime" },
          }),
        );
        yield* instance.report(
          Backend.Event.Planned({
            runId,
            executions: [
              { ...execution(a), codeFingerprint: yield* fingerprintOf(host, "a") },
              { ...execution(b), codeFingerprint: yield* fingerprintOf(host, "b") },
            ],
          }),
        );
        yield* instance.report(Backend.Event.Caused({ executionId: b, causedById: a }));
        yield* instance.report(Backend.Event.Started({ executionId: a }));
        yield* instance.report(
          Backend.Event.Completed({ executionId: a, outcome: { kind: "succeeded" } }),
        );
        // A completed execution keeps the cause it completed with.
        yield* instance.report(Backend.Event.Caused({ executionId: a, causedById: b }));
        yield* instance.report(Backend.Event.Started({ executionId: b }));
        yield* instance.report(
          Backend.Event.Completed({ executionId: b, outcome: { kind: "succeeded" } }),
        );
        yield* instance.report(Backend.Event.RunDone({ runId, outcome: "succeeded" }));

        const first = yield* stream.until(
          (entry) =>
            entry.event === "run" &&
            body<Protocol.Run>(entry).id === runId &&
            body<Protocol.Run>(entry).state.status === "completed",
        );

        // A cause in another run is not this execution's.
        yield* instance.report(
          Backend.Event.Scheduled({
            runtimeId: yield* liveRuntime(host),
            runId: other,
            origin: { kind: "runtime" },
          }),
        );
        yield* instance.report(
          Backend.Event.Planned({
            runId: other,
            executions: [
              { ...execution(c), codeFingerprint: yield* fingerprintOf(host, "b") },
            ],
          }),
        );
        yield* instance.report(Backend.Event.Caused({ executionId: c, causedById: a }));
        yield* instance.report(
          Backend.Event.Completed({ executionId: c, outcome: { kind: "succeeded" } }),
        );
        yield* instance.report(
          Backend.Event.RunDone({ runId: other, outcome: "succeeded" }),
        );

        const events = [
          ...first,
          ...(yield* stream.until(
            (entry) =>
              entry.event === "run" &&
              body<Protocol.Run>(entry).id === other &&
              body<Protocol.Run>(entry).state.status === "completed",
          )),
        ];
        const causeOf = (id: Protocol.ExecutionId) => {
          const found = events.findLast(
            (entry) =>
              entry.event === "execution" && body<Protocol.Execution>(entry).id === id,
          );

          return found === undefined
            ? undefined
            : body<Protocol.Execution>(found).caused_by_id;
        };

        expect([causeOf(a), causeOf(b), causeOf(c)]).toEqual([null, a, null]);
      }).pipe(Effect.scoped),
  );
});

group("documents saved concurrently", () => {
  it.live("records the revision the store wrote while keeping a concurrent edit", () =>
    Effect.gen(function* () {
      const { host, notebook } = yield* setup({
        mock: {
          save: (state) =>
            Effect.sleep(150).pipe(
              Effect.as({ kind: "rewritten" as const, cells: upper(state) }),
            ),
        },
      });

      const before = yield* notebook.document;

      const saving = yield* Effect.forkChild(
        host.save({ key: "s", notebookId: n1, body: {} }),
      );

      yield* Effect.sleep(30);
      yield* host.edit({
        key: "e",
        notebookId: n1,
        body: {
          changes: [
            { kind: "replace_cell", base_etag: "*", cell: cell("b", "show new") },
          ],
        },
      });
      yield* Fiber.join(saving);
      const after = yield* notebook.document;
      expect(after.cells.get("b")?.code).toBe("show new");
      expect(after.savedEtag).toBe(
        Document.replace(before, { cells: upper(before) }).state.etag,
      );
      expect(after.savedEtag).not.toBe(before.etag);
    }).pipe(Effect.scoped),
  );
});

group("catalog races", () => {
  it.live("refuses a start while the store deletes the notebook, and recovers", () =>
    Effect.gen(function* () {
      const { host, mock } = yield* setup();
      const fail = true;
      yield* host.addProject(project, {
        backend: mock.backend,
        delete: () =>
          Effect.sleep(150).pipe(
            Effect.andThen(
              fail
                ? Effect.fail(new Problems.InternalProblem({ detail: "disk full" }))
                : Effect.void,
            ),
          ),
      });

      const failing = yield* Effect.forkChild(
        host.delete({ key: "d1", notebookId: n1, body: {} }),
      );

      yield* Effect.sleep(30);

      const refused = yield* host
        .start({ key: "s1", notebookId: n1, body: {} })
        .pipe(Effect.flip);

      expect(refused._tag).toBe("ConflictProblem");
      expect((yield* Effect.flip(Fiber.join(failing)))._tag).toBe("InternalProblem");
      const started = yield* host.start({ key: "s2", notebookId: n1, body: {} });
      expect(started.started).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("builds one backend for concurrent registrations of the same id", () =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const mock = MockBackend.make();
      let built = 0;

      const slow: Backend.Make = (context) =>
        Effect.sleep(50).pipe(
          Effect.andThen(Effect.sync(() => built++)),
          Effect.andThen(mock.backend(context)),
        );

      yield* host.addProject(project, { backend: slow });

      const register = host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("dup"),
        name: "Twice",
        backend: slow,
      });

      const exits = yield* Effect.all([Effect.exit(register), Effect.exit(register)], {
        concurrency: "unbounded",
      });

      expect(exits.filter(Exit.isSuccess)).toHaveLength(1);
      expect(built).toBe(1);
    }).pipe(Effect.scoped),
  );
});
