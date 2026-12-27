/** A SQL backend driven without a notebook, and what its events tell a client. */
import * as Arrow from "apache-arrow";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { Context, Effect } from "effect";
import * as DuckDb from "../src/DuckDbBackend.ts";
import { SqlEngine } from "../src/Features.ts";
import * as Sqlite from "../src/SqliteBackend.ts";
import { makeRuntime, seed } from "../src/internal/runtime.ts";
import type { Driver } from "../src/internal/driver.ts";
import type { Options } from "../src/internal/session.ts";

const arrow = "application/vnd.apache.arrow.stream";
const cellId = (id: string) => Protocol.Schemas.CellId.make(id);
const runtimeId = Protocol.Schemas.RuntimeId.make("rt");

type Codes = Readonly<Record<string, string>>;

const documentOf = (codes: Codes) =>
  Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("db"),
    cells: Object.entries(codes).map(([id, code]) => ({
      id: cellId(id),
      name: id,
      code,
    })),
  });

const same = (a: Protocol.Revision | null, b: Protocol.Revision | null) =>
  a?.execution_id === b?.execution_id && a?.update === b?.update;

/** Starts a backend over a document whose cells are named by their ids. */
export const start = Effect.fnUntraced(function* (
  engine: "duckdb" | "sqlite",
  codes: Codes,
  {
    path = ":memory:",
    reported = () => Effect.void,
    wrap = (driver) => driver,
    ...options
  }: Options & {
    readonly path?: string;
    /** Runs after an event was recorded and before the backend goes on. */
    readonly reported?: (event: Backend.Event) => Effect.Effect<void>;
    /** Stands between the runtime and the engine's driver. */
    readonly wrap?: (driver: Driver) => Driver;
  } = {},
) {
  const driver = wrap(yield* (engine === "duckdb" ? DuckDb : Sqlite).open(path, true));
  let document = documentOf(codes);
  const events: Array<Backend.Event> = [];
  const waiting = new Set<() => void>();
  const { relations } = seed(driver.catalog);
  const { backend, checkExternalChanges } = yield* makeRuntime(
    driver,
    {
      notebookId: document.notebookId,
      document,
      report: (event) =>
        Effect.sync(() => {
          events.push(event);
          for (const check of waiting) {
            check();
          }
        }).pipe(Effect.andThen(Effect.suspend(() => reported(event)))),
    },
    relations,
    { pollIntervalMs: 0, readWrite: true, ...options },
    undefined,
  );
  yield* backend.start(runtimeId);

  /** Waits for the first event `find` answers for. */
  const awaited = <A>(find: (event: Backend.Event) => A | undefined) =>
    Effect.callback<A>((resume) => {
      const check = () => {
        for (const event of events) {
          const found = find(event);
          if (found !== undefined) {
            waiting.delete(check);
            resume(Effect.succeed(found));
            return;
          }
        }
      };
      waiting.add(check);
      check();
      return Effect.sync(() => waiting.delete(check));
    });
  let runs = 0;
  const submit = Effect.fnUntraced(function* (...ids: ReadonlyArray<string>) {
    runs += 1;
    const runId = Protocol.Schemas.RunId.make(`r${runs}`);
    yield* backend.runCells({ runId, document, cellIds: ids.map(cellId) });
    return {
      runId,
      done: awaited((event) =>
        event._tag === "RunDone" && event.runId === runId ? event.outcome : undefined,
      ),
      started: awaited((event) =>
        event._tag === "Planned" && event.runId === runId
          ? events.find(
              (other) =>
                other._tag === "Started" &&
                event.executions.some(({ id }) => id === other.executionId),
            )
          : undefined,
      ),
    };
  });
  /** Runs cells and answers the outcome with the ids of the cells it evaluated. */
  const run = Effect.fnUntraced(function* (...ids: ReadonlyArray<string>) {
    const { runId, done } = yield* submit(...ids);
    const outcome = yield* done;
    const cells = events.flatMap((event) =>
      event._tag === "Planned" && event.runId === runId
        ? event.executions.map(({ cellId }) => cellId)
        : [],
    );
    return { outcome, cells };
  });
  /** Reads a binding at the revision it was last reported with. */
  const read = Effect.fnUntraced(function* (name: string) {
    const bound = events.findLast(
      (event) => event._tag === "VariableBound" && event.name === name,
    );
    if (bound?._tag !== "VariableBound") {
      return yield* Effect.die(new Error(`Nothing bound ${name}`));
    }
    const value = yield* backend.readValue(
      name,
      { execution_id: bound.executionId, update: 0 },
      arrow,
    );
    if (value !== null && "refused" in value) {
      return yield* Effect.fail(new Error(value.refused));
    }
    if (value === null || !("chunks" in value)) {
      return null;
    }
    const table = Arrow.tableFromIPC([...value.chunks]);
    const first: unknown = table.getChildAt(0)?.get(0);
    return { rows: table.numRows, first: String(first) };
  });
  const unbound = () =>
    events.flatMap((event) => (event._tag === "VariableUnbound" ? [event.name] : []));

  /** Waits for a scratch run and answers its execution. */
  const finished = Effect.fnUntraced(function* (runId: Protocol.RunId) {
    const outcome = yield* awaited((event) =>
      event._tag === "RunDone" && event.runId === runId ? event.outcome : undefined,
    );
    const executionId = events.flatMap((event) =>
      event._tag === "Planned" && event.runId === runId
        ? event.executions.map(({ id }) => id)
        : [],
    )[0];
    const media = events.flatMap((event) =>
      event._tag === "OutputDisplayed" && event.executionId === executionId
        ? [event.media?.data ?? ""]
        : [],
    );
    return { outcome, media: media.join("") };
  });

  /** Runs scratch code and answers how it ended. */
  const execute = Effect.fnUntraced(function* (code: string) {
    runs += 1;
    const runId = Protocol.Schemas.RunId.make(`s${runs}`);
    yield* backend.execute({ runId, code });
    return yield* finished(runId);
  });

  /**
   * Whether a client reads a cell's result as current, as the protocol defines it: its
   * last execution succeeded, every name it depends on holds the revision it read, and
   * the results that bound those names are current themselves.
   */
  const current = (id: string) => {
    const revisions = new Map<string, Protocol.Revision>();
    const cells = new Map<string, string>();
    const depends = new Map<
      string,
      Readonly<Record<string, Protocol.Revision | null>>
    >();
    for (const event of events) {
      switch (event._tag) {
        case "Planned":
          for (const { id: execution, cellId } of event.executions) {
            for (const [name, held] of revisions) {
              if (held.execution_id === cells.get(cellId ?? "")) {
                revisions.delete(name);
              }
            }
            cells.set(cellId ?? "", execution);
          }
          break;
        case "VariableBound":
          revisions.set(event.name, { execution_id: event.executionId, update: 0 });
          break;
        case "VariableUnbound":
          revisions.delete(event.name);
          break;
        case "VariableUpdated": {
          const held = revisions.get(event.name);
          if (held === undefined) {
            break;
          }
          const next = { ...held, update: held.update + 1 };
          revisions.set(event.name, next);
          const own = depends.get(cells.get(event.exemptCell ?? "") ?? "");
          if (own !== undefined && same(own[event.name] ?? null, held)) {
            depends.set(cells.get(event.exemptCell ?? "") ?? "", {
              ...own,
              [event.name]: next,
            });
          }
          break;
        }
        case "Completed":
          if (event.outcome.kind === "succeeded") {
            depends.set(event.executionId, event.dependsOn ?? {});
          }
          break;
        default:
      }
    }
    const owners = new Map([...cells].map(([cell, execution]) => [execution, cell]));
    const seen = new Set<string>();
    const holds = (cell: string): boolean => {
      if (seen.has(cell)) {
        return true;
      }
      seen.add(cell);
      const read = depends.get(cells.get(cell) ?? "");
      return (
        read !== undefined &&
        Object.entries(read).every(
          ([name, revision]) =>
            same(revisions.get(name) ?? null, revision) &&
            (revision === null || holds(owners.get(revision.execution_id) ?? "")),
        )
      );
    };
    return holds(id);
  };
  /** Replaces the document's cells, as an edit does, without running any. */
  const edit = (next: Codes) => {
    document = documentOf(next);
  };

  const service = Context.get(backend.services, SqlEngine);
  const { catalog, queryCatalog } = service;
  if (catalog === undefined || queryCatalog === undefined) {
    return yield* Effect.die(new Error("The backend serves no catalog"));
  }

  return {
    /** The catalog as the Database pane reads it. */
    sql: { queryCatalog },
    relation: (name: string) =>
      Effect.flatMap(catalog(document), ({ relations }) => {
        const found = relations.find((relation) => relation.name === name);
        return found
          ? Effect.succeed(found)
          : Effect.die(new Error(`The catalog lists no ${name}`));
      }),
    awaited,
    backend,
    checkExternalChanges,
    current,
    driver,
    edit,
    events,
    execute,
    finished,
    read,
    run,
    /** The run submitted last. */
    runId: () => Protocol.Schemas.RunId.make(`r${runs}`),
    submit,
    unbound,
  };
});
