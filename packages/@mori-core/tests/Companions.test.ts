/**
 * Companion records against their model in `specs/Companions.tla.ts`: the stream carries
 * a table's `mori.relation` before the output it describes, and a revision's
 * `mori.syntax` before the cell it describes, so a client that draws after every event
 * never draws a table output without its table or a parameter cell without its controls.
 */
import { describe as group, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Ids from "../src/Ids.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as StreamLog from "../src/StreamLog.ts";
import { body, cell, cellId, project, projectId } from "./fixtures.ts";

const n1 = "n1";
const columns = [{ name: "n", type: "BIGINT" }];

/**
 * A backend for one cell. Its first run displays table `r1` and finishes. A later run
 * starts and then waits while the test displays tables or media and finishes it. It
 * displays a table without media and media without a table.
 */
const scripted = () => {
  let report: ((event: Backend.Event) => Effect.Effect<void>) | null = null;
  let held: {
    readonly run: Protocol.RunId;
    readonly execution: Protocol.ExecutionId;
  } | null = null;
  let runs = 0;
  const emit = (event: Backend.Event) =>
    Effect.suspend(() =>
      report === null ? Effect.die(new Error("No backend was made")) : report(event),
    );

  const make: Backend.Make = (context) => {
    report = context.report;

    return Effect.succeed({
      prepare: () => Effect.void,
      start: (runtimeId) => emit(Backend.Event.Running({ runtimeId })),
      stop: (runtimeId) => emit(Backend.Event.Stopped({ runtimeId })),
      runCells: ({ runId, document, cellIds }) =>
        Effect.gen(function* () {
          const source = document.cells.get(cellIds[0])!;
          const executionId = Ids.execution();
          runs += 1;
          yield* emit(
            Backend.Event.Planned({
              runId,
              executions: [
                {
                  id: executionId,
                  cellId: source.id,
                  codeFingerprint: source.code_fingerprint,
                },
              ],
            }),
          );
          yield* emit(Backend.Event.Started({ executionId }));

          if (runs > 1) {
            held = { run: runId, execution: executionId };
            return;
          }
          yield* emit(
            Backend.Event.OutputDisplayed({
              executionId,
              relation: { revision: "r1", columns, rows: 1 },
            }),
          );
          yield* emit(
            Backend.Event.Completed({ executionId, outcome: { kind: "succeeded" } }),
          );
          yield* emit(Backend.Event.RunDone({ runId, outcome: "succeeded" }));
        }),
      cancel: () => Effect.void,
      interrupt: Effect.void,
      replyInput: () => Effect.void,
      forget: () => Effect.void,
      syntax: {
        language: "mock",
        describe: () => ({ language: "mock", parameters: [], sql: null }),
      },
    });
  };

  const rerun = () => {
    if (held === null) {
      throw new Error("The rerun has not started");
    }
    return held;
  };

  return {
    make,
    /** Displays table `revision` for the rerun. */
    table: (revision: string) =>
      emit(
        Backend.Event.OutputDisplayed({
          executionId: rerun().execution,
          relation: { revision, columns, rows: 1 },
        }),
      ),
    /** Displays plain text for the rerun. */
    media: () =>
      emit(
        Backend.Event.OutputDisplayed({
          executionId: rerun().execution,
          media: { mimetype: "text/plain", data: "plain" },
        }),
      ),
    /** Finishes the rerun, which retires the first execution. */
    finish: () =>
      Effect.suspend(() => {
        const { run, execution } = rerun();
        return Effect.andThen(
          emit(
            Backend.Event.Completed({
              executionId: execution,
              outcome: { kind: "succeeded" },
            }),
          ),
          emit(Backend.Event.RunDone({ runId: run, outcome: "succeeded" })),
        );
      }),
  };
};

/** The name `map` gives `id`, which takes `next` when it has none yet. */
const named = (map: Map<string, string>, id: string, next: string) => {
  if (!map.has(id)) {
    map.set(id, next);
  }
  return map.get(id)!;
};

/** The id a removal event names. */
const removed = (entry: StreamLog.Entry) => String(entry.data["id"]);

/** Lets the notebook's fibers run until `done` holds, or for at most `turns` turns. */
const until = (done: () => boolean, turns = 500) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < turns && !done(); turn += 1) {
      yield* Effect.yieldNow;
    }
  });

/**
 * The companion events of `entries` from `from` on, named as the model names them: the
 * first execution `x1`, the rerun `x2`, and the edited cell's etag `e2`.
 */
const companions = (
  entries: ReadonlyArray<StreamLog.Entry>,
  first: string,
  from: number,
) => {
  const executions = new Map<string, string>([[first, "x1"]]);
  const outputs = new Map<string, string>();
  const etags = new Map<string, string>();
  const execution = (id: string) => named(executions, id, `x${executions.size + 1}`);
  const etag = (id: string) => named(etags, id, `e${etags.size + 2}`);
  const events: Array<unknown> = [];

  for (const [index, entry] of entries.entries()) {
    const shown = index >= from;
    switch (entry.event) {
      case "execution": {
        const { id } = body<Protocol.Execution>(entry);
        if (!executions.has(id) && shown) {
          events.push({ kind: "execution", execution: execution(id) });
        }
        execution(id);
        break;
      }
      case "execution.removed":
        if (shown) {
          events.push({
            kind: "execution.removed",
            execution: execution(removed(entry)),
          });
        }
        break;
      case "mori.relation": {
        const relation = body<{ id: string; execution_id: string; revision: string }>(
          entry,
        );
        outputs.set(relation.id, execution(relation.execution_id));
        if (shown) {
          events.push({
            kind: "mori.relation",
            execution: execution(relation.execution_id),
            revision: relation.revision,
          });
        }
        break;
      }
      case "mori.relation.removed":
        if (shown) {
          events.push({
            kind: "mori.relation.removed",
            execution: outputs.get(removed(entry)),
          });
        }
        break;
      case "output": {
        const output = body<Protocol.Output>(entry);
        outputs.set(output.id, execution(output.execution_id));
        if (shown) {
          events.push({
            kind: "output",
            execution: execution(output.execution_id),
            display: output.media === null ? "table" : "media",
          });
        }
        break;
      }
      case "mori.syntax":
        if (shown) {
          const { cells } = body<{ cells: Record<string, { etag: string }> }>(entry);
          events.push({ kind: "mori.syntax", etag: etag(cells.p.etag) });
        }
        break;
      case "cell":
        if (shown) {
          events.push({ kind: "cell", etag: etag(body<Protocol.Cell>(entry).etag) });
        }
        break;
      default:
        break;
    }
  }
  return events;
};

/** A host whose notebook ran its one cell to table `r1`, with its stream so far. */
const ready = Effect.fnUntraced(function* (backend: Backend.Make) {
  const host = yield* Host.make();

  yield* host.addProject(project, { backend });
  yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make(n1),
    name: "Companions",
    cells: [cell("p", "let months = 6")],
    backend,
  });

  const entries: Array<StreamLog.Entry> = [];
  yield* host.follow(n1, (entry) => {
    entries.push(entry);
  });
  yield* host.start({ key: null, notebookId: n1, body: {} });
  yield* until(() =>
    entries.some(
      (entry) =>
        entry.event === "runtime" &&
        body<Protocol.Runtime>(entry).state.status === "ready",
    ),
  );
  yield* host.run({
    key: null,
    notebookId: n1,
    body: { cells: [{ id: cellId("p") }] },
  });
  yield* until(() => entries.some((entry) => entry.event === "mori.relation"));
  const first = body<{ execution_id: string }>(
    entries.find((entry) => entry.event === "mori.relation")!,
  ).execution_id;
  yield* until(() => false, 50);

  return { host, entries, first, from: entries.length };
});

group("companion records", () => {
  type Command =
    | { readonly _tag: "Edit" }
    | { readonly _tag: "Rerun" }
    | { readonly _tag: "Table"; readonly revision: "r2" | "r3" }
    | { readonly _tag: "Media" }
    | { readonly _tag: "Retire" };

  const deck: ReadonlyArray<Command> = [
    { _tag: "Edit" },
    { _tag: "Rerun" },
    { _tag: "Rerun" },
    { _tag: "Table", revision: "r2" },
    { _tag: "Table", revision: "r3" },
    { _tag: "Media" },
    { _tag: "Retire" },
  ];
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: deck.length - 1 })),
    ),
    (index) => deck[index] ?? { _tag: "Edit" },
  );

  it.effect.prop(
    "publishes what its model publishes for every sequence of edits and displays",
    { commands: Arbitrary.array(command, { maxLength: 10 }) },
    ({ commands }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(() => fresh());
        const backend = scripted();
        const { host, entries, first, from } = yield* ready(backend.make);
        const observed = () => companions(entries, first, from);
        const matches = () =>
          JSON.stringify(observed()) === JSON.stringify(model.observe().log);

        for (const command of commands) {
          // The model ignores a command its bounds rule out, and so does the notebook.
          const before = model.observe().log.length;
          switch (command._tag) {
            case "Edit":
              model.edit();
              break;
            case "Rerun":
              model.rerun();
              break;
            case "Table":
              model.displayTable(command.revision);
              break;
            case "Media":
              model.displayMedia();
              break;
            case "Retire":
              model.retire();
              break;
          }
          if (model.observe().log.length === before) {
            continue;
          }
          switch (command._tag) {
            case "Edit":
              yield* host.edit({
                key: null,
                notebookId: n1,
                body: {
                  changes: [
                    {
                      kind: "replace_cell",
                      base_etag: "*",
                      cell: { id: cellId("p"), code: "let months = 7" },
                    },
                  ],
                },
              });
              break;
            case "Rerun":
              yield* host.run({
                key: null,
                notebookId: n1,
                body: { cells: [{ id: cellId("p") }] },
              });
              break;
            case "Table":
              yield* backend.table(command.revision);
              break;
            case "Media":
              yield* backend.media();
              break;
            case "Retire":
              yield* backend.finish();
              break;
          }
          yield* until(matches);

          if (!matches()) {
            return yield* Effect.die(
              new Error(
                `After ${JSON.stringify(command)} the notebook published ` +
                  `${JSON.stringify(observed())} and the model ${JSON.stringify(model.observe().log)}`,
              ),
            );
          }
        }
        expect(matches()).toBe(true);
        return true;
      }).pipe(Effect.scoped),
    { timeout: 60_000, arbitrary: { runs: 100, seed: 11 } },
  );
});

/** A copy of the model with fresh state, since a spec keeps its state in its module. */
const fresh = () => {
  vi.resetModules();

  return import("../specs/Companions.tla.ts");
};
