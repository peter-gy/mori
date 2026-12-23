/** Reads every row of a SQLite statement into one Arrow stream. @module */
import { DatabaseSync } from "node:sqlite";
import type { StatementSync } from "node:sqlite";
import * as Arrow from "apache-arrow";
import * as Table from "@mori/core/Table";
import { arrowLimit } from "@mori/core/Value";
import type { Capture } from "@mori/core/Value";
import { columnKinds, convert } from "./sqliteKinds.ts";
import type { Kind } from "./sqliteKinds.ts";
import { prepare, stage } from "./sqliteRelations.ts";

const plain = {
  integer: new Arrow.Int64(),
  real: new Arrow.Float64(),
  text: new Arrow.Utf8(),
  blob: new Arrow.Binary(),
};
const types: Record<Kind, Arrow.DataType> = {
  ...plain,
  mixed: new Arrow.Struct(
    Object.entries(plain).map(([name, type]) => new Arrow.Field(name, type, true)),
  ),
};

/**
 * Captures the rows of `statement`. A column's type depends on all of its rows, so they
 * are staged in a temporary database that SQLite deletes when it closes. The read ends
 * soon after `abandoned` answers true.
 */
export async function capture(
  statement: StatementSync,
  abandoned: () => boolean,
): Promise<Capture> {
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  const columns = statement
    .columns()
    .map((column) => ({ name: column.name, type: column.type ?? "" }));
  using db = new DatabaseSync("");
  const staged = stage(db, columns.length);
  let bytes = 0;
  let rows = 0;
  // Lets the process hear that the caller went away.
  const listen = async () => {
    await new Promise(setImmediate);
    if (abandoned()) {
      throw new Error("Nobody waits for this read");
    }
  };

  for (const row of statement.iterate()) {
    bytes += staged.append(Object.values(row));
    if (bytes > arrowLimit) {
      throw new Error("Arrow value exceeds the " + arrowLimit + " byte limit");
    }
    rows += 1;
    if (rows % 4096 === 0) {
      await listen();
    }
  }
  staged.commit();

  const kinds = columnKinds(
    db,
    columns,
    columns.map((_, i) => i),
  );
  const table = new Table.Builder(
    columns.map(({ name }, i) => ({ name, type: types[kinds[i]] })),
  );
  for (const row of prepare(db, "SELECT * FROM data ORDER BY rowid").iterate()) {
    table.append(Object.values(row).map((value, i) => convert(value, kinds[i])));
    rows += 1;
    if (rows % 4096 === 0) {
      await listen();
    }
  }
  return table.finish();
}
