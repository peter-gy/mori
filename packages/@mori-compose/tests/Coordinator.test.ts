import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import * as Coordinator from "../src/Coordinator.ts";
import { Engines } from "../src/index.ts";
import * as Launched from "../src/internal/engines.ts";
import * as Spool from "../src/Spool.ts";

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

      if (engine === undefined) {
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
