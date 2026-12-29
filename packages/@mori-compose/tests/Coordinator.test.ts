import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import * as Child from "../src/Child.ts";
import * as Coordinator from "../src/Coordinator.ts";
import { Engines } from "../src/index.ts";
import * as Launched from "../src/internal/engines.ts";
import * as Spool from "../src/Spool.ts";
import * as Scripted from "./scripted.ts";

const config = (disabled: boolean) => ({
  column: null,
  disabled,
  hide_code: false,
  expand_output: false,
});

/**
 * A coordinator for a document of one disabled and one shown Markdown cell, whose
 * report of the disabled cell's skip holds the step that rules it out, as a slow
 * scheduler would, until `pausing` settles. `paused` settles once the step holds.
 */
const markdownBackend = Effect.fnUntraced(function* () {
  const directory = yield* Effect.promise(() =>
    NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-coordinator-")),
  );

  yield* Effect.addFinalizer(() =>
    Effect.promise(() => NodeFs.rm(directory, { recursive: true, force: true })),
  );

  const spool = yield* Spool.make({ directory });
  const document = Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n1"),
    cells: [
      {
        id: Protocol.Schemas.CellId.make("off"),
        code: "%%md\n# Off",
        config: config(true),
      },
      {
        id: Protocol.Schemas.CellId.make("note"),
        code: "%%md\n# Note",
        config: config(false),
      },
    ],
  });
  const reports: Array<Backend.Event> = [];
  const pausing = yield* Deferred.make<void>();
  const paused = yield* Deferred.make<void>();
  const backend = yield* Coordinator.make({
    languages: new Map(),
    engines: [],
    spool,
    instance: "host-test",
    onCellChange: "autorun",
  })({
    notebookId: document.notebookId,
    document,
    report: (event) =>
      Effect.gen(function* () {
        reports.push(event);

        if (event._tag === "Completed" && event.outcome.kind === "skipped") {
          yield* Deferred.succeed(paused, undefined);
          yield* Deferred.await(pausing);
        }
      }),
  });
  const runId = Protocol.Schemas.RunId.make("run-1");

  yield* backend.start(
    Protocol.Schemas.RuntimeId.make("rt-1"),
    yield* backend.prepare(undefined),
  );
  yield* backend.runCells({
    runId,
    document,
    cellIds: [
      Protocol.Schemas.CellId.make("off"),
      Protocol.Schemas.CellId.make("note"),
    ],
  });
  yield* Deferred.await(paused);

  return { backend, reports, runId, release: Deferred.succeed(pausing, undefined) };
});

/** Waits until the run's end is reported. */
const done = (reports: ReadonlyArray<Backend.Event>) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (reports.some((event) => event._tag === "RunDone")) {
        return;
      }

      yield* Effect.sleep(10);
    }
  });

describe("the coordinator's Markdown steps", () => {
  it.live("starts no Markdown cell of a run whose cancellation came first", () =>
    Effect.gen(function* () {
      const { backend, reports, runId, release } = yield* markdownBackend();
      // The cancellation queues for the coordinator's lock while the step holds it.
      const cancelling = yield* Effect.forkChild(backend.cancel(runId));

      yield* Effect.sleep(50);
      yield* release;
      yield* Fiber.join(cancelling);
      yield* done(reports);

      expect(reports.find((event) => event._tag === "RunDone")).toMatchObject({
        outcome: "cancelled",
      });
      expect(reports.filter((event) => event._tag === "Started")).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

describe("the coordinator's preparation", () => {
  it.live("is interrupted while an engine opens without end", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() =>
          NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-coordinator-")),
        ),
        (path) =>
          Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
      );
      const opening = yield* Deferred.make<void>();
      const engine = yield* Launched.embed(Engines.js);

      if (engine === undefined || "hint" in engine) {
        return yield* Effect.die(new Error("The JavaScript engine did not load"));
      }
      const document = Document.make({
        notebookId: Protocol.Schemas.NotebookId.make("n1"),
        cells: [{ id: Protocol.Schemas.CellId.make("a"), code: "%%js\nconst a = 1;" }],
      });
      const backend = yield* Coordinator.make({
        languages: new Map([["js", "javascript"]]),
        engines: [
          {
            engine,
            connection: {
              operations: [],
              open: () =>
                Effect.andThen(Deferred.succeed(opening, undefined), Effect.never),
            },
          },
        ],
        spool: yield* Spool.make({ directory }),
        instance: "host-test",
        onCellChange: "autorun",
      })({ notebookId: document.notebookId, document, report: () => Effect.void });
      const preparing = yield* Effect.forkChild(
        Effect.scoped(backend.prepare(undefined)),
      );

      yield* Deferred.await(opening);
      yield* Fiber.interrupt(preparing).pipe(Effect.timeout(1000));
    }).pipe(Effect.scoped),
  );
});

/**
 * A coordinator of one JavaScript cell whose engine opens scripted children: each keeps
 * its document and a runtime, runs nothing, and takes its calls from `calls` when given.
 */
const scripted = Effect.fnUntraced(function* (
  calls: (opened: number) => Partial<Child.Child>,
  context: Partial<Backend.Context> = {},
) {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() =>
      NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-coordinator-")),
    ),
    (path) => Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
  );
  const engine = yield* Launched.embed(Engines.js);

  if (engine === undefined || "hint" in engine) {
    return yield* Effect.die(new Error("The JavaScript engine did not load"));
  }
  const document = Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n1"),
    cells: [
      {
        id: Protocol.Schemas.CellId.make("a"),
        code: "%%js\nconst a = mori.live(1, { min: 0, max: 2 });",
      },
    ],
  });
  const reports: Array<Backend.Event> = [];
  /** How many children the engine opened. */
  let opened = 0;
  /** What the engine's children can do for the composite. */
  const operations = ["mori.binding.commit", "mori.relation.query"];
  const open = (options: Child.Options) =>
    Effect.suspend(() => Scripted.child(options, engine.forms, calls(++opened)));
  const backend = yield* Coordinator.make({
    languages: new Map([["js", "javascript"]]),
    engines: [{ engine, connection: { operations, open } }],
    spool: yield* Spool.make({ directory }),
    instance: "host-test",
    onCellChange: "autorun",
  })({
    notebookId: document.notebookId,
    document,
    report: (event) => Effect.sync(() => void reports.push(event)),
    ...context,
  });

  return { backend, reports, opened: () => opened };
});

describe("a child between a preparation and its runtime", () => {
  const runtimeId = Protocol.Schemas.RuntimeId.make("rt-1");

  it.live("ends the runtime that would adopt it when the engine lost it before", () =>
    Effect.gen(function* () {
      let lost = false;
      const { backend, reports } = yield* scripted(() => ({ lost: () => lost }));
      const prepared = yield* backend.prepare(undefined);

      lost = true;
      yield* backend.start(runtimeId, prepared);

      expect(reports).toContainEqual({
        _tag: "Exited",
        runtimeId,
        reason: "The js engine's runtime ended",
      });
    }).pipe(Effect.scoped),
  );

  it.live("is replaced when it refused to stop with a preparation given up", () =>
    Effect.gen(function* () {
      const { backend, opened } = yield* scripted(() => ({
        stop: Effect.fail(new Child.ChildError({ message: "Refused" })),
      }));

      yield* Effect.scoped(backend.prepare(undefined));
      yield* backend.start(runtimeId, yield* backend.prepare(undefined));

      expect(opened()).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live("holds up no stop while the preparation writes its cells", () =>
    Effect.gen(function* () {
      const writing = yield* Deferred.make<void>();
      const { backend } = yield* scripted(() => ({
        bindings: Effect.succeed([]),
        edit: () => Effect.andThen(Deferred.succeed(writing, undefined), Effect.never),
      }));
      const scope = yield* Scope.make();
      const preparing = yield* Effect.forkChild(
        Effect.exit(backend.prepare(undefined).pipe(Scope.provide(scope))),
      );

      yield* Deferred.await(writing);
      yield* Fiber.interrupt(preparing).pipe(Effect.timeout(1000));
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.scoped),
  );
});

/** A document whose cell `b` reads the live value of `a`, at a version. */
const reading = (version: number) => ({
  ...Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n1"),
    cells: [
      { id: "a", code: "%%js\nconst a = mori.live(1, { min: 0, max: 2 });" },
      { id: "b", code: "%%js\nconst b = a;" },
    ].map(({ id, code }) => ({ id: Protocol.Schemas.CellId.make(id), code })),
  }),
  version,
});

describe("the readers of a committed value", () => {
  it.live("run though an edit and its undo meet the request for them", () =>
    Effect.gen(function* () {
      const childRuntime = Protocol.Schemas.RuntimeId.make("rt-child");
      const binding = {
        id: "a",
        notebook_id: Protocol.Schemas.NotebookId.make("child"),
        runtime_id: childRuntime,
        revision: 0,
        value: 1,
        control: { kind: "number" as const, min: 0, max: 2, step: 1 },
      };
      let current = reading(1);
      const asked: Array<number> = [];
      const { backend } = yield* scripted(
        () => ({
          bindings: Effect.succeed([binding]),
          live: Effect.succeed({
            id: childRuntime,
            notebook_id: binding.notebook_id,
            marimo_version: null,
            created_at: Protocol.Schemas.Timestamp.make(new Date(0).toISOString()),
            state: { status: "ready" as const },
          }),
          commitBinding: (_id, { value }) =>
            Effect.succeed({ ...binding, revision: 1, value }),
          edit: () => Effect.succeed({ document: Document.record(current), cells: {} }),
          // `c-61` and `c-62` are the private ids of `a` and `b`.
          analysis: (etag) =>
            Effect.succeed({
              notebook_id: binding.notebook_id,
              document_etag: Protocol.Schemas.Etag.make(etag),
              cells: {
                "c-61": { defs: ["a"], refs: [], parents: [], diagnostics: [] },
                "c-62": { defs: ["b"], refs: ["a"], parents: [], diagnostics: [] },
              },
            }),
        }),
        {
          currentDocument: () => current,
          // Both edits land once the readers were found and before the notebook takes the
          // request, which it declines, as it does for every version it replaced.
          schedule: (_runtime, version) =>
            Effect.sync(() => {
              asked.push(version);

              if (asked.length === 1) {
                current = reading(3);

                return null;
              }

              return {
                runId: Protocol.Schemas.RunId.make("run-1"),
                completed: Effect.void,
              };
            }),
        },
      );

      yield* backend.start(
        Protocol.Schemas.RuntimeId.make("rt-1"),
        yield* backend.prepare(undefined),
      );
      yield* backend.commitBinding?.("a", 2, null) ?? Effect.void;
      yield* Effect.sleep(100);

      expect(reading(3).etag).toBe(reading(1).etag);
      expect(asked).toEqual([1, 3]);
    }).pipe(Effect.scoped),
  );
});

EngineContract.runs(
  "composite",
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() =>
        NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-coordinator-")),
      ),
      (path) => Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
    );
    const cells = ["note", "aside"].map((id) => ({
      id: Protocol.Schemas.CellId.make(id),
      code: `%%md\n# ${id}`,
    }));

    return {
      make: Coordinator.make({
        languages: new Map(),
        engines: [],
        spool: yield* Spool.make({ directory }),
        instance: "host-test",
        onCellChange: "autorun",
      }),
      cells,
    };
  }),
);
