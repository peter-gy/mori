/** Runs documents whose cells are a fixed chain, as an application's host does. */
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Schema, Scope } from "effect";
import type * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Protocol from "../src/Protocol.ts";
import * as Records from "../src/Records.ts";
import * as Steps from "../src/Steps.ts";
import { cell, cellId, project, projectId } from "./fixtures.ts";

class QueryError extends Schema.TaggedError<QueryError>()("QueryError", {
  message: Schema.String,
}) {}

/** A notebook on a host of its own, with every event of its stream. */
const open = Effect.fnUntraced(function* (
  backend: Backend.Make,
  cells: ReadonlyArray<Protocol.CellInput>,
  operations?: Host.Options["operations"],
) {
  const host = yield* Host.make({ operations });
  yield* host.addProject(project, { backend });
  const notebook = yield* host.registerNotebook({
    projectId,
    cells,
    name: "Chart",
    backend,
  });
  const seen: Array<Records.Written> = [];
  yield* host.follow(notebook.id, (written) => seen.push(written));
  const start = Effect.gen(function* () {
    const { runtime } = yield* notebook.start(null);
    return yield* notebook.awaitRuntime(runtime.id);
  });
  const queue = (...ids: ReadonlyArray<string>) =>
    Effect.map(
      notebook.runCells(
        ids.map((id) => ({ id: cellId(id) })),
        null,
      ),
      ({ id }) => id,
    );
  const edit = (id: string, code: string) =>
    notebook.edit(
      [
        {
          kind: "replace_cell",
          base_etag: Schemas.Etag.make("*"),
          cell: cell(id, code),
        },
      ],
      null,
    );
  /** How each cell's execution of a run ended, as the stream said. */
  const outcomes = (runId: string) =>
    Object.fromEntries(
      seen.flatMap((written) => {
        const execution = Records.recordOf("execution", written);
        return execution?.run_id === runId && execution.state.status === "completed"
          ? [[String(execution.cell_id), execution.state] as const]
          : [];
      }),
    );
  const shown = (kind: "output" | "variable" | "console") =>
    seen.flatMap((written) => Records.recordOf(kind, written) ?? []);

  return { host, notebook, seen, start, queue, edit, outcomes, shown };
});

const query = cell("query", "1 2");
const chart = cell("chart", "sum");

/** Rows and their sum, with the code each step was called with. */
const counting = () => {
  const calls: Array<string> = [];
  const { backend } = Steps.make(Effect.void)
    .step("query", {
      binds: "rows",
      run: ({ cells, print }) =>
        Effect.gen(function* () {
          calls.push(`query ${cells.query.code}`);
          yield* print("stdout", "reading");
          const rows = cells.query.code.split(" ").map(Number);
          return rows.some(Number.isNaN)
            ? yield* new QueryError({ message: "Not a number" })
            : rows;
        }),
      preview: (rows) => `${rows.length} rows`,
    })
    .step("chart", {
      run: ({ cells, values }) =>
        Effect.sync(() => {
          calls.push(`chart ${cells.query.code} ${cells.chart.code}`);
          return values.rows.reduce((total, value) => total + value, 0);
        }),
      media: (total) => ({ mimetype: "text/plain", data: String(total) }),
    });
  return { backend, calls };
};

describe("a run of a chain", () => {
  it.live("evaluates the cells in order, each from the values before it", () =>
    Effect.gen(function* () {
      const { backend, calls } = counting();
      const { notebook, start, queue, outcomes, shown } = yield* open(backend, [
        query,
        chart,
      ]);
      yield* start;
      const runId = yield* queue("chart");
      const run = yield* notebook.awaitRun(runId);

      expect(run?.state).toMatchObject({ outcome: { kind: "succeeded" } });
      expect(calls).toEqual(["query 1 2", "chart 1 2 sum"]);
      expect(shown("output")).toMatchObject([{ media: { data: "3" } }]);
      expect(shown("variable")).toMatchObject([{ name: "rows", preview: "2 rows" }]);
      expect(outcomes(runId)).toMatchObject({
        query: { outcome: { kind: "succeeded" }, depends_on: {} },
        chart: {
          outcome: { kind: "succeeded" },
          depends_on: { rows: { update: 0 } },
        },
      });
    }),
  );

  it.live("leaves out the cells after the last one it names", () =>
    Effect.gen(function* () {
      const { backend, calls } = counting();
      const { notebook, start, queue, outcomes } = yield* open(backend, [query, chart]);
      yield* start;
      yield* notebook.awaitRun(yield* queue("query", "chart"));
      calls.length = 0;
      const runId = yield* queue("query");
      yield* notebook.awaitRun(runId);

      expect(calls).toEqual(["query 1 2"]);
      expect(Object.keys(outcomes(runId))).toEqual(["query"]);
    }),
  );

  it.live("fails a cell with its error and skips the cells after it", () =>
    Effect.gen(function* () {
      const { backend, calls } = counting();
      const { notebook, start, queue, outcomes, shown } = yield* open(backend, [
        cell("query", "one"),
        chart,
      ]);
      yield* start;
      const runId = yield* queue("chart");
      const run = yield* notebook.awaitRun(runId);

      expect(run?.state).toMatchObject({ outcome: { kind: "failed" } });
      expect(calls).toEqual(["query one"]);
      expect(shown("console")).toMatchObject([{ content: { text: "reading" } }]);
      expect(outcomes(runId)).toMatchObject({
        query: {
          outcome: {
            kind: "failed",
            error: { name: "QueryError", message: "Not a number" },
          },
        },
        chart: {
          outcome: { kind: "skipped", reason: "upstream-failed" },
          depends_on: { rows: null },
        },
      });
    }),
  );

  it.live.each([
    ["run", { run: () => Effect.die(new Error("Broken")) }],
    [
      "preview",
      {
        binds: "rows",
        run: () => Effect.void,
        preview: () => {
          throw new Error("Broken");
        },
      },
    ],
    [
      "media",
      {
        run: () => Effect.void,
        media: () => {
          throw new Error("Broken");
        },
      },
    ],
  ] as const)("fails a cell whose %s throws and skips the cells after it", ([, step]) =>
    Effect.gen(function* () {
      const { backend } = Steps.make(Effect.void)
        .step("query", step)
        .step("chart", { run: () => Effect.void });
      const { notebook, start, queue, outcomes } = yield* open(backend, [query, chart]);
      yield* start;
      const runId = yield* queue("chart");
      const run = yield* notebook.awaitRun(runId);

      expect(run?.state).toMatchObject({ outcome: { kind: "failed" } });
      expect(outcomes(runId)).toMatchObject({
        query: { outcome: { kind: "failed", error: { message: "Broken" } } },
        chart: { outcome: { kind: "skipped", reason: "upstream-failed" } },
      });
    }),
  );

  it.live("skips a disabled cell and the cells after it", () =>
    Effect.gen(function* () {
      const { backend, calls } = counting();
      const { notebook, start, queue, outcomes } = yield* open(backend, [
        { ...query, config: { disabled: true } },
        chart,
      ]);
      yield* start;
      const runId = yield* queue("chart");
      yield* notebook.awaitRun(runId);

      expect(calls).toEqual([]);
      expect(outcomes(runId)).toMatchObject({
        query: { outcome: { kind: "skipped", reason: "disabled" } },
        chart: { outcome: { kind: "skipped", reason: "disabled" } },
      });
    }),
  );

  it.live("fails when the document and the chain have different cells", () =>
    Effect.gen(function* () {
      const { backend, calls } = counting();
      const { notebook, start, queue } = yield* open(backend, [
        chart,
        cell("note", ""),
      ]);
      yield* start;
      const reasons: Array<unknown> = [];
      for (const id of ["chart", "note"]) {
        const run = yield* notebook.awaitRun(yield* queue(id));
        reasons.push(run?.state);
      }

      expect(reasons).toMatchObject([
        { outcome: { kind: "failed", message: "The document has no cell query" } },
        { outcome: { kind: "failed", message: "No step evaluates cell note" } },
      ]);
      expect(calls).toEqual([]);
    }),
  );
});

/** A chain whose chart waits until it is released, with what happened in order. */
const waiting = Effect.gen(function* () {
  const events: Array<string> = [];
  const note = (event: string) => Effect.sync(() => events.push(event));
  const drawing = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const { backend } = Steps.make(
    Effect.acquireRelease(note("acquired"), () => note("released")),
  )
    .step("query", {
      binds: "sql",
      run: ({ cells }) => Effect.succeed(cells.query.code),
    })
    .step("chart", {
      run: ({ cells, values, runId }) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(drawing, undefined);
          yield* Deferred.await(release);
          yield* note(`drew ${values.sql} as ${cells.chart.code}`);
          return `${cells.query.etag} ${cells.chart.etag} ${runId}`;
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.andThen(Effect.sleep("20 millis"), note("recorded the attempt")),
          ),
        ),
      media: (data) => ({ mimetype: "text/plain", data }),
    });
  return { backend, events, note, drawing, release };
});

describe("a run at work", () => {
  it.live("reads the document it was accepted with, also after it waited", () =>
    Effect.gen(function* () {
      const { backend, events, drawing, release } = yield* waiting;
      const { notebook, start, queue, edit, shown } = yield* open(backend, [
        query,
        chart,
      ]);
      yield* start;
      const first = yield* queue("chart");
      yield* Deferred.await(drawing);
      yield* edit("query", "3");
      const second = yield* queue("chart");
      const { cells } = yield* notebook.document;
      yield* edit("query", "4");
      yield* Deferred.succeed(release, undefined);
      yield* notebook.awaitRun(first);
      yield* notebook.awaitRun(second);

      expect(events).toEqual(["acquired", "drew 1 2 as sum", "drew 3 as sum"]);
      expect(shown("output")[1]).toMatchObject({
        media: {
          data: `${cells.get("query")?.etag} ${cells.get("chart")?.etag} ${second}`,
        },
      });
    }),
  );

  it.live.each(["cancel", "interrupt", "stop"] as const)(
    "ends after the finalizers of its step on %s, and the journal has its end",
    (command) =>
      Effect.gen(function* () {
        const { backend, events, note, drawing } = yield* waiting;
        const scope = yield* Scope.make();
        const { host, notebook, seen, start, queue, outcomes } = yield* open(backend, [
          query,
          chart,
        ]).pipe(Scope.provide(scope));
        const stored: Array<Records.Written> = [];
        yield* host
          .journal(notebook.id, (written) =>
            Effect.andThen(
              Effect.sleep("1 millis"),
              Effect.sync(() => stored.push(written)),
            ),
          )
          .pipe(Scope.provide(scope));
        // An application whose record has to hold how the last run ended.
        yield* Scope.addFinalizer(scope, Effect.ignore(notebook.stop(null)));
        yield* start;
        const runId = yield* queue("chart");
        yield* Deferred.await(drawing);
        const ended = yield* notebook.awaitRun(runId).pipe(
          Effect.tap(() => note("run ended")),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* {
          cancel: notebook.cancel(runId, null),
          interrupt: notebook.interrupt(null),
          stop: notebook.stop(null),
        }[command];
        // The host stops before the step has finished its finalizers.
        yield* Scope.close(scope, Exit.void);

        expect(events.filter((event) => event !== "run ended")).toEqual([
          "acquired",
          "recorded the attempt",
          "released",
        ]);
        expect(events.indexOf("run ended")).toBeGreaterThan(
          events.indexOf("recorded the attempt"),
        );
        expect(ended.pollUnsafe()).toBeDefined();
        expect(outcomes(runId)).toMatchObject({
          query: { outcome: { kind: "succeeded" } },
          chart: { outcome: { kind: "cancelled" } },
        });
        expect(stored).toEqual(seen);
        expect(
          stored.flatMap((written) => Records.recordOf("run", written) ?? []).at(-1),
        ).toMatchObject({ state: { outcome: { kind: "cancelled" } } });
      }),
  );

  it.live.each(["the host closes", "the document is removed"] as const)(
    "ends before its resource is released when %s",
    (end) =>
      Effect.gen(function* () {
        const { backend, events, drawing } = yield* waiting;
        const scope = yield* Scope.make();
        const { host, notebook, start, queue } = yield* open(backend, [
          query,
          chart,
        ]).pipe(Scope.provide(scope));
        yield* start;
        yield* queue("chart");
        yield* Deferred.await(drawing);
        yield* {
          "the host closes": Scope.close(scope, Exit.void),
          "the document is removed": host.removeNotebook(notebook.id),
        }[end];
        yield* Scope.close(scope, Exit.void);

        expect(events).toEqual(["acquired", "recorded the attempt", "released"]);
      }),
  );
});

describe("what a runtime holds", () => {
  it.live("is acquired again for each runtime", () =>
    Effect.gen(function* () {
      const { backend, events } = yield* waiting;
      const { notebook, start } = yield* open(backend, [query, chart]);
      yield* start;
      const runtime = yield* notebook.restart(null);
      yield* notebook.awaitRuntime(runtime.id);
      yield* notebook.stop(null);
      yield* notebook.awaitEnded(runtime.id);
      yield* start;

      expect(events).toEqual([
        "acquired",
        "released",
        "acquired",
        "released",
        "acquired",
      ]);
    }),
  );

  it.live("fails the runtime with the reason it could not be acquired", () =>
    Effect.gen(function* () {
      const { backend } = Steps.make(
        Effect.fail(new QueryError({ message: "No container" })),
      ).step("query", { run: () => Effect.void });
      const { start, notebook } = yield* open(backend, [query]);
      yield* start;

      expect(yield* notebook.runtime).toMatchObject({
        state: {
          status: "ended",
          outcome: {
            kind: "failed",
            message: "The engine's prepare failed: No container",
          },
        },
      });
    }),
  );

  it.live("fails the runtime when acquiring it was interrupted", () =>
    Effect.gen(function* () {
      const { backend } = Steps.make(Effect.interrupt).step("query", {
        run: () => Effect.void,
      });
      const { start, notebook } = yield* open(backend, [query]);
      yield* Effect.timeout(start, "2 seconds");

      expect(yield* notebook.runtime).toMatchObject({
        state: { status: "ended", outcome: { kind: "failed" } },
      });
    }),
  );

  it.live("is given up by a stop that comes while it is acquired", () =>
    Effect.gen(function* () {
      const events: Array<string> = [];
      const acquiring = yield* Deferred.make<void>();
      const { backend } = Steps.make(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() => Effect.sync(() => events.push("released")));
          yield* Deferred.succeed(acquiring, undefined);
          return yield* Effect.never;
        }),
      ).step("query", { run: () => Effect.void });
      const { notebook } = yield* open(backend, [query]);
      yield* Effect.forkScoped(Effect.exit(notebook.start(null)));
      yield* Deferred.await(acquiring);
      yield* Effect.ignore(notebook.stop(null));
      yield* Effect.repeat(Effect.sleep("5 millis"), {
        until: () => events.length > 0,
      }).pipe(Effect.timeout("2 seconds"));

      expect(events).toEqual(["released"]);
    }),
  );
});

it("refuses two steps for one cell or one name", () => {
  const steps = Steps.make(Effect.void).step("query", {
    binds: "rows",
    run: () => Effect.void,
  });

  expect(() => steps.step("query", { run: () => Effect.void })).toThrow(
    "Two steps evaluate cell query",
  );
  expect(() => steps.step("chart", { binds: "rows", run: () => Effect.void })).toThrow(
    "Two steps bind rows",
  );
});
