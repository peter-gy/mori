import { expect, it } from "@effect/vitest";
import * as Rows from "@mori/relations";
import { Effect } from "effect";
import * as Ids from "../src/Ids.ts";
import * as Retained from "../src/Retained.ts";
import { cellId } from "./fixtures.ts";

const rows = Rows.fromRecords([{ x: 1 }, { x: 2 }]);
const media = { mimetype: "text/html", data: "<table></table>" };
const query = { kind: "page", offset: 0, limit: 10 } as const;

it("keeps a table until its cell shows another result or its run is released", () => {
  const tables = Retained.make();
  const [first, second] = [Ids.execution(), Ids.execution()];
  const [runId, later] = [Ids.run(), Ids.run()];
  const cell = cellId("a");
  const read = (id: typeof first, revision: string = id) => {
    const page = Effect.runSync(tables.query(id, revision, query));

    return page?.kind === "page" ? page.rows.length : undefined;
  };

  expect(
    tables.show({ executionId: first, runId, cellId: cell, media, rows }).relation,
  ).toMatchObject({ revision: first, rows: 2 });
  expect(read(first)).toBe(2);
  expect(read(first, "another")).toBeUndefined();

  tables.show({ executionId: second, runId: later, cellId: cell, media, rows });
  tables.completed(cell, second);
  expect(read(first)).toBeUndefined();
  expect(read(second)).toBe(2);

  Effect.runSync(tables.forget(later));
  expect(read(second)).toBeUndefined();
});

it("shows a table past the document's limit without rows and says so", () => {
  const tables = Retained.make(Retained.sizeOf(rows));
  const show = (cell: string) =>
    tables.show({
      executionId: Ids.execution(),
      runId: Ids.run(),
      cellId: cellId(cell),
      media,
      rows,
    });

  expect(show("a").relation).toBeDefined();
  const refused = show("b");

  expect(refused.relation).toBeUndefined();
  expect(refused.media?.data).toMatch(/^<table><\/table>.*so this table has no viewer/);
  // A cell's new table takes the place of its old one.
  expect(show("a").relation).toBeDefined();
});
