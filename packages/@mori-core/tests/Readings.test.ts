/**
 * The analysis a notebook publishes against its model in `specs/Readings.tla.ts`, while
 * edits, a run that imports a value, and a restart cross the readings of its engine.
 */
import { describe as group, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Deferred, Effect, Schema } from "effect";
import * as CellFile from "../src/CellFile.ts";
import * as Cells from "../src/Cells.ts";
import type * as Engine from "../src/Engine.ts";
import * as Host from "../src/Host.ts";
import { Schemas } from "../src/Protocol.ts";
import { cell, cellId, project, projectId } from "./fixtures.ts";

const n1 = "n1";

const engine: Engine.Engine = {
  kind: "words",
  name: "Words",
  description: "An import and its reader",
  language: "plaintext",
  logos: [],
  extensions: ["words"],
  guides: { host: { title: "Words", body: "" }, cells: "" },
  load: () => Promise.reject(new Error("The test holds the backend itself")),
};

/** Reads `load`, which imports `z`, `read`, which reads it, and cells that do neither. */
const parse = (code: string): Cells.Cell => ({
  defs: code === "load" ? ["z"] : [],
  reads: code === "read" ? ["z"] : [],
  error: null,
  form: code === "load" ? { kind: "load", name: "z", handle: "staged" } : null,
});

/** A step of the engine that waits until the test lets it end. */
type Gate = Deferred.Deferred<void>;

/** A notebook whose engine finds the reader of `z` wrong once its runtime holds `z`. */
const setup = Effect.gen(function* () {
  /** The readings under way, for the analysis worker and for the run. */
  const readings = new Map<"analysis" | "run", Gate>();
  let loading: Gate | null = null;
  /** Whom the next reading is for. The first reading of a run does not wait. */
  let next: "analysis" | "run" | "start" = "analysis";

  const reading =
    (holds: () => boolean) => (document: ReadonlyArray<Cells.Part<Cells.Cell>>) =>
      Effect.gen(function* () {
        const knows = holds();
        const reader = next;

        next = "analysis";
        if (reader !== "start") {
          const gate = Deferred.makeUnsafe<void>();

          readings.set(reader, gate);
          yield* Deferred.await(gate).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (readings.get(reader) === gate) {
                  readings.delete(reader);
                }
              }),
            ),
          );
        }

        return new Map(
          document.map(({ id, code, cell: read }) => [
            id,
            code !== "read" || !knows
              ? read
              : {
                  ...read,
                  error: {
                    source: engine.kind,
                    kind: "compile-error",
                    severity: "error" as const,
                    message: "z does not fit",
                    range: null,
                    related: [],
                  },
                },
          ]),
        );
      });

  const backend = Cells.backend(
    engine,
    {
      formats: [CellFile.make("#")],
      parse,
      open: () =>
        Effect.succeed({
          refine: reading(() => false),
          launch: () =>
            Effect.sync(() => {
              let holds = false;
              const done: Cells.Done = {
                updated: [],
                result: {
                  status: "succeeded",
                  output: null,
                  json: "1",
                  variables: [{ name: "z", type: "word", preview: "" }],
                },
              };

              return {
                refine: reading(() => holds),
                run: () => Effect.succeed({ ...done, variables: [] }),
                load: () =>
                  Effect.sync(() => {
                    holds = true;
                    next = "run";

                    return done;
                  }),
                forget: () => Effect.void,
                read: () => Effect.succeed(null),
              };
            }),
        }),
      forms: { accepts: () => false, load: () => "" },
    },
    {
      onCellChange: "autorun",
      spool: {
        load: () =>
          Effect.suspend(() => {
            loading = Deferred.makeUnsafe<void>();

            return Effect.as(Deferred.await(loading), "word");
          }),
      },
    },
  );
  const host = yield* Host.make();

  yield* host.addProject(project, { backend });
  const notebook = yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make(n1),
    name: "Words",
    cells: [cell("a", "load"), cell("b", "read"), cell("c", "one")],
    backend,
  });
  const first = (yield* notebook.document).etag;
  const { runtime } = yield* host.start({ key: null, notebookId: n1, body: {} });

  yield* notebook.awaitRuntime(runtime.id);

  const end = (gate: Gate | null | undefined) =>
    gate === null || gate === undefined
      ? Effect.void
      : Deferred.succeed(gate, undefined);

  return {
    edit: host.edit({
      key: null,
      notebookId: n1,
      body: {
        changes: [{ kind: "replace_cell", base_etag: "*", cell: cell("c", "two") }],
      },
    }),
    accept: Effect.suspend(() => {
      next = "start";

      return host.run({
        key: null,
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      });
    }),
    load: Effect.suspend(() => end(loading)),
    read: Effect.suspend(() => end(readings.get("run"))),
    analyzed: Effect.suspend(() => end(readings.get("analysis"))),
    analyzing: () => readings.has("analysis"),
    restart: host.restart({ key: null, notebookId: n1, body: {} }),
    /** What clients see: the version of the document, and whether `b` is found wrong. */
    published: Effect.map(notebook.analysis, (analysis) => ({
      document: analysis === null ? 0 : analysis.document_etag === first ? 1 : 2,
      knows: (analysis?.cells["b"]?.diagnostics.length ?? 0) > 0,
    })),
  };
});

/** Lets the notebook's fibers and its engine's run until nothing is left to do. */
const quiet = Effect.repeat(Effect.yieldNow, { times: 200 });

/** A copy of the model with fresh state, since a spec keeps its state in its module. */
const fresh = () => {
  vi.resetModules();

  return import("../specs/Readings.tla.ts");
};

const steps = ["edit", "accept", "load", "read", "analyzed", "restart"] as const;

group("the analysis of a document", () => {
  it.effect.prop(
    "is the reading its model publishes for every order of edits, runs and restarts",
    {
      order: Arbitrary.array(
        Arbitrary.schema(
          Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: steps.length - 1 })),
        ),
        { maxLength: 10 },
      ),
    },
    ({ order }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(fresh);
        const real = yield* setup;
        const settle = Effect.gen(function* () {
          yield* quiet;
          // The model takes these steps one by one, and the notebook at once.
          for (let turn = 0; turn < 4; turn += 1) {
            model.apply();
            model.analyze();

            // The engine still has the reading that an ended runtime takes nothing from.
            if (model.observe().analyzing && !real.analyzing()) {
              model.analyzed();
            }
          }
        });
        const taken: Array<string> = [];

        yield* settle;
        for (const at of order) {
          const before = model.observe().taken;
          // The model ignores a step that is not possible now, so the next one is taken.
          const step = [...steps.slice(at), ...steps.slice(0, at)].find((name) => {
            model[name === "restart" ? "end" : name]();

            return model.observe().taken !== before;
          });

          if (step === undefined) {
            break;
          }
          taken.push(step);
          yield* real[step];
          yield* settle;
          expect(yield* real.published, taken.join()).toEqual(
            model.observe().published,
          );
        }

        return true;
      }).pipe(Effect.scoped),
    { timeout: 60_000, arbitrary: { runs: 200, seed: 3 } },
  );
});
