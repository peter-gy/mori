/** What the data views mount of a large document, and draw again for one event. */
import { HtmlLocator } from "effect/ui/html/testing";
import * as Relations from "@mori/protocol/Relations";
import { Schemas } from "@mori/protocol/Schemas";
import * as Sql from "@mori/protocol/Sql";
import * as Notebook from "@mori/view/Notebook";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { database, results, runs, variables } from "../src/views/registry.ts";
import { busy, following } from "./live.ts";
import { forecast } from "./notebooks.ts";

/** 200 cells that ran ten times, 2,000 executions. */
const large = busy(forecast(["current", "current", "current"]), 200, 10);
const total = (count: ReadonlyMap<string, number>, ...names: ReadonlyArray<string>) =>
  names.reduce((sum, name) => sum + (count.get(name) ?? 0), 0);

/** The document after the cell `id` ran once more and changed its value. */
const after = (id: string) => ({
  ...large,
  cells: large.cells.map((cell) =>
    cell.id === id
      ? { ...cell, output: { mimetype: "text/plain", data: "another value" } }
      : { ...cell },
  ),
  executions: large.executions.map((execution) =>
    execution.id === `r10-${id}`
      ? { ...execution, outcome: "failed" }
      : { ...execution },
  ),
  variables: large.variables.map((variable) =>
    variable.name === id ? { ...variable, preview: "2" } : { ...variable },
  ),
});

const runsOf = following(runs, large);
it.layer(runsOf.layer, { buildPerTest: true })("Runs of a large document", (it) => {
  it.effect("mounts a dozen lanes and draws again the one that changed", () =>
    Effect.gen(function* () {
      const { mounted, show, drawn } = yield* runsOf.open;
      assert.strictEqual((yield* mounted).get("RunLane"), 12);

      const event = yield* drawn(show(after("c3")));
      assert.deepStrictEqual(
        [total(event, "RunLane"), total(event, "RunCard"), total(event, "StaleRow")],
        [1, 1, 0],
      );
    }),
  );
});

const variablesOf = following(variables, large);
it.layer(variablesOf.layer, { buildPerTest: true })(
  "Variables of a large document",
  (it) => {
    it.effect("mounts the first names and draws again the one that changed", () =>
      Effect.gen(function* () {
        const { mounted, show, drawn } = yield* variablesOf.open;
        assert.isAtMost((yield* mounted).get("VariableRow") ?? 0, 24);

        const event = yield* drawn(show(after("c3")));
        assert.strictEqual(total(event, "VariableRow"), 1);
        assert.strictEqual(total(event, "SelectedCell"), 0);
        const hidden = yield* drawn(show(large));
        assert.strictEqual(total(hidden, "VariableRow"), 1);
      }),
    );
  },
);

const resultsOf = following(results, large, "c7");
it.layer(resultsOf.layer, { buildPerTest: true })(
  "Results of a large document",
  (it) => {
    it.effect("leaves the output on show alone when another cell ran", () =>
      Effect.gen(function* () {
        const { mounted, show, drawn } = yield* resultsOf.open;
        assert.strictEqual((yield* mounted).get("ResultOutput"), 1);
        const other = yield* drawn(show(after("c3")));
        assert.strictEqual(total(other, "ResultOutput", "ResultPicker"), 0);
        const own = yield* drawn(show(after("c7")));
        assert.strictEqual(total(own, "ResultOutput"), 1);
      }),
    );
  },
);

/** The result `c7` shows a table that its engine exports as `formats`. */
const exporting = (formats: ReadonlyArray<Relations.ExportFormat>) => ({
  ...large,
  operations: ["mori.relation.query", "mori.relation.export"],
  cells: large.cells.map((cell) =>
    cell.id === "c7"
      ? {
          ...cell,
          output: {
            mimetype: "text/plain",
            data: "",
            relation: {
              id: Schemas.ItemId.make("table"),
              execution_id: Schemas.ExecutionId.make("r10-c7"),
              revision: Relations.Revision.make("t1"),
              columns: [{ name: "n", type: "INTEGER" }],
              rows: 2,
              export: formats,
            },
          },
        }
      : cell,
  ),
});

for (const [formats, offered] of [
  [[], []],
  [["parquet"], ["Download Parquet"]],
  [
    ["parquet", "sql"],
    ["Download Parquet", "Selection SQL"],
  ],
] as const) {
  const tableOf = following(results, exporting(formats), "c7");
  it.layer(tableOf.layer, { buildPerTest: true })(
    `A table that exports as ${formats.join(" and ") || "nothing"}`,
    (it) => {
      it.effect("offers that in its menu, and no more", () =>
        Effect.gen(function* () {
          const { play } = yield* tableOf.open;

          yield* play.click(HtmlLocator.role("button", { name: "Table actions" }));
          for (const name of ["Download Parquet", "Selection SQL"]) {
            const item = play.expect(HtmlLocator.role("menuitem", { name }));

            yield* offered.some((each) => each === name)
              ? item.toExist()
              : item.toBeAbsent();
          }
        }),
      );
    },
  );
}

/** A catalog of 300 tables, each with a hundred columns. */
const catalog = Layer.mergeAll(
  Notebook.SqlCatalog.toLayer(() =>
    Effect.succeed({
      dialect: "duckdb",
      version: "1",
      schemas: ["main"],
      relations: Array.from({ length: 300 }, (_, index) => ({
        schema: "main",
        name: `t${index}`,
        kind: "table" as const,
        reference: `main.t${index}`,
        revision: Sql.Revision.make("1"),
        columns: Array.from({ length: 100 }, (_item, column) => ({
          name: `c${column}`,
          type: "INTEGER",
        })),
        definition: "",
        cell: null,
      })),
    }),
  ),
  Notebook.ScratchRun.toLayer(() => Stream.empty),
  Notebook.Execute.toLayer(() => Effect.never),
);
const operations = ["mori.sql.catalog", "mori.sql.catalog.query"];
const databaseOf = following(database, { ...large, operations });
it.layer(Layer.provideMerge(catalog, databaseOf.layer), { buildPerTest: true })(
  "Database of many relations",
  (it) => {
    it.effect("reads no rows until a relation is chosen, and leads back", () =>
      Effect.gen(function* () {
        const { play, mounted, show, drawn } = yield* databaseOf.open;
        const first = yield* mounted;
        assert.strictEqual(first.get("RelationTable"), undefined);
        const rows = first.get("RelationRow") ?? 0;
        assert.isTrue(rows > 2 && rows <= 20, `mounted ${rows} relations`);
        const event = yield* drawn(show({ ...after("c3"), operations }));
        assert.strictEqual(total(event, "RelationTree", "RelationRow"), 0);

        const opened = yield* drawn(
          play.click(HtmlLocator.role("button", { name: /^t2\s*table$/ })),
        );
        assert.strictEqual(opened.get("RelationTable"), 1);
        yield* play.click(HtmlLocator.role("button", { name: "All relations" }));
        yield* play.expect(HtmlLocator.role("heading", { name: "t2" })).toBeAbsent();
      }),
    );
  },
);
