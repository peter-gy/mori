/**
 * The coordinator against its model in `specs/CompositeRuntime.tla.ts`: whatever the
 * engine does, a cancelled run ends, a stop goes through, and a runtime that ended leaves
 * no child runtime behind.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Deferred, Effect, Exit, Schema } from "effect";
import * as Child from "../src/Child.ts";
import * as Coordinator from "../src/Coordinator.ts";
import { Engines } from "../src/index.ts";
import * as Launched from "../src/internal/engines.ts";
import * as Spool from "../src/Spool.ts";
import * as Scripted from "./scripted.ts";

const notebookId = Protocol.Schemas.NotebookId.make("n1");
const cellId = Protocol.Schemas.CellId.make("a");
const at = new Date(0).toISOString();
const decodeRun = Schema.decodeUnknownSync(Protocol.Schemas.Run);
const decodeRuntime = Schema.decodeUnknownSync(Protocol.Schemas.Runtime);

const refused = (message: string) => Effect.fail(new Child.ChildError({ message }));

/**
 * An engine the test drives: a start waits until `ready`, a run until `finish`, and the
 * runtime can end on its own. It has one runtime and one run at a time, as an engine's
 * child does, whichever of its children the coordinator uses.
 */
const engine = () => {
  let runtime: Protocol.Runtime | null = null;
  let starting: Deferred.Deferred<Protocol.Runtime> | null = null;
  let run: Protocol.Run | null = null;
  let count = 0;
  let deliver: ((entry: Child.Entry) => void) | null = null;

  const complete = (kind: "succeeded" | "cancelled") => {
    if (run !== null) {
      const { id, notebook_id, runtime_id, origin, created_at } = run;

      run = null;
      deliver?.({
        event: "run",
        data: {
          run: {
            id,
            notebook_id,
            runtime_id,
            origin,
            created_at,
            state: {
              status: "completed",
              started_at: at,
              completed_at: at,
              outcome: { kind },
            },
          },
        },
      });
    }
  };
  const end = (kind: "stopped" | "failed") => {
    const ended = runtime;

    runtime = null;
    complete("cancelled");

    if (ended !== null) {
      deliver?.({
        event: "runtime",
        data: {
          runtime: {
            ...ended,
            state: {
              status: "ended",
              ended_at: at,
              outcome: kind === "failed" ? { kind, message: null } : { kind },
            },
          },
        },
      });
    }
  };

  return {
    calls:
      (name: string) =>
      (own: (entry: Child.Entry) => void): Partial<Child.Child> => ({
        edit: (changes) =>
          Effect.sync(() => {
            const written = Document.make({
              notebookId,
              cells: changes.flatMap((change) =>
                change.kind === "create_cell" ? [change.cell] : [],
              ),
            });

            return {
              document: Document.record(written),
              cells: Object.fromEntries(
                [...written.cells].map(([id, cell]) => [
                  id,
                  Document.cellRecord(written, cell),
                ]),
              ),
            };
          }),
        analysis: (etag) =>
          Effect.succeed({
            notebook_id: notebookId,
            document_etag: Protocol.Schemas.Etag.make(etag),
            cells: {},
          }),
        live: Effect.sync(() => runtime),
        start: Effect.suspend(() => {
          const waiting = Deferred.makeUnsafe<Protocol.Runtime>();

          deliver = own;
          starting = waiting;

          // The engine goes on starting though nobody waits for it, until it is stopped.
          return Deferred.await(waiting);
        }),
        stop: Effect.sync(() => {
          if (deliver === own) {
            starting = null;
            end("stopped");
          }
        }),
        run: () =>
          Effect.suspend(() => {
            if (runtime === null || run !== null) {
              return refused("No runtime, or another run");
            }
            run = decodeRun({
              id: `run-${name}-${++count}`,
              notebook_id: notebookId,
              runtime_id: runtime.id,
              origin: { kind: "cells", cell_ids: ["c-61"] },
              created_at: at,
              state: { status: "queued" },
            });

            return Effect.succeed(run);
          }),
        cancel: () => Effect.sync(() => complete("cancelled")),
      }),
    ready: () => {
      if (starting !== null) {
        runtime = decodeRuntime({
          id: `rt-child-${++count}`,
          notebook_id: notebookId,
          marimo_version: null,
          created_at: at,
          state: { status: "ready" },
        });
        Deferred.doneUnsafe(starting, Exit.succeed(runtime));
        starting = null;
      }
    },
    finish: () => complete("succeeded"),
    die: () => end("failed"),
    /** Delivers a record no protocol allows, which faults the composite runtime. */
    breaks: () => deliver?.({ event: "runtime", data: {} }),
    opened: () => deliver !== null,
    observe: () => ({
      child: runtime !== null ? "ready" : starting !== null ? "starting" : "none",
      childRun: run !== null,
    }),
  };
};

/** Lets every fiber run until it waits, the ones that read files included. */
const settle = Effect.promise(async () => {
  for (let round = 0; round < 12; round++) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
});

type Command =
  | "start"
  | "run"
  | "ready"
  | "finish"
  | "cancel"
  | "stop"
  | "die"
  | "break";

/** Picks one of the commands that apply at a step, so no step is lost on another. */
const choice = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 839 })),
);

const fresh = async () => {
  vi.resetModules();

  return import("../specs/CompositeRuntime.tla.ts");
};

describe("a composite runtime", () => {
  it.live.prop(
    "matches its model for every sequence of commands and engine events",
    { choices: Arbitrary.array(choice, { minLength: 12, maxLength: 24 }) },
    ({ choices }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(() => fresh());
        const directory = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-coordinator-")),
          ),
          (path) =>
            Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
        );
        const js = yield* Launched.embed(Engines.js);

        if (js === undefined || "hint" in js) {
          return yield* Effect.die(new Error("The JavaScript engine did not load"));
        }
        const driven = engine();
        const reports: Array<Backend.Event> = [];
        const document = Document.make({
          notebookId,
          cells: [{ id: cellId, code: "%%js\nconst a = 1;" }],
        });
        // The notebook begins empty, so a preparation starts no engine.
        const empty = Document.make({ notebookId, cells: [] });
        const backend = yield* Coordinator.make({
          languages: new Map([["js", "javascript"]]),
          engines: [
            {
              engine: js,
              connection: {
                operations: [],
                open: (options) =>
                  Scripted.child(options, js.forms, driven.calls(options.name)),
              },
            },
          ],
          spool: yield* Spool.make({ directory }),
          instance: "host-test",
          onCellChange: "autorun",
        })({
          notebookId,
          document: empty,
          report: (event) => Effect.sync(() => void reports.push(event)),
        });
        let runtimes = 0;
        let runs = 0;
        const runtimeId = () => Protocol.Schemas.RuntimeId.make(`rt-${runtimes}`);
        const runId = () => Protocol.Schemas.RunId.make(`run-${runtimes}-${runs}`);
        const observed = () => {
          const last = reports.findLast(
            (event) =>
              event._tag === "Running" ||
              event._tag === "Exited" ||
              event._tag === "Stopped",
          );

          return {
            live: last?._tag === "Running",
            ended: last?._tag === "Exited" || last?._tag === "Stopped",
            running: reports.filter((event) => event._tag === "RunDone").length < runs,
            ...driven.observe(),
          };
        };
        /** The steps the coordinator takes by itself, until none changes anything. */
        const coordinate = () => {
          for (let before = ""; before !== JSON.stringify(model.observe());) {
            before = JSON.stringify(model.observe());

            for (let step = 0; step < 3; step++) {
              model.ensures();
              model.givesUp();
              model.halts();
              model.admits();
              model.completes();
              model.cancelTakesLock();
              model.stopTakesLock();
              model.shutdownStops();
              model.shutdownEnds();
            }
          }
        };
        const taken: Array<string> = [];

        for (const choice of choices) {
          const { live, running, childRun, child } = model.observe();
          const applies: ReadonlyArray<readonly [Command, boolean]> = [
            ["start", !live && runtimes < 2],
            ["run", live && !running && runs < 2],
            ["ready", running && child === "starting"],
            ["finish", childRun],
            ["cancel", running],
            ["stop", live],
            ["die", child === "ready"],
            ["break", live && driven.opened()],
          ];
          const enabled = applies.flatMap(([name, can]) => (can ? [name] : []));
          const next = enabled[choice % enabled.length];

          switch (next) {
            case undefined:
              continue;
            case "start":
              runtimes += 1;
              runs = 0;
              reports.length = 0;
              yield* backend.start(runtimeId(), yield* backend.prepare(undefined));
              model.startsRuntime();
              break;
            case "run":
              runs += 1;
              yield* backend.runCells({ runId: runId(), document, cellIds: [cellId] });
              model.beginsRun();
              break;
            case "ready":
              driven.ready();
              model.becomesReady();
              break;
            case "finish":
              driven.finish();
              model.childRunEnds();
              break;
            case "cancel":
              yield* backend.cancel(runId());
              model.cancels();
              break;
            case "stop":
              yield* backend.stop(runtimeId());
              model.stop();
              break;
            case "die":
              driven.die();
              model.childDies();
              break;
            case "break":
              driven.breaks();
              model.otherEngineFaults();
          }
          taken.push(next);
          coordinate();
          yield* settle;

          expect({ taken, shows: observed() }).toEqual({
            taken,
            shows: model.observe(),
          });
        }
      }).pipe(Effect.scoped),
    { timeout: 60_000 },
  );
});
