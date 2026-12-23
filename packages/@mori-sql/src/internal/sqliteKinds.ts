/**
 * Gives each SQLite column one type, from the storage classes its rows hold.
 *
 * SQLite does not enforce a declared type, so a `DATE` column may hold text and a
 * `DECIMAL` column reals. Value reads and Parquet exports both type columns here, so
 * both carry the same values.
 *
 * @module
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type * as Relations from "@mori/protocol/Relations";
import { field } from "./relationQuery.ts";
import type { Parameter } from "./relationQuery.ts";
import { prepare } from "./sqliteRelations.ts";

/**
 * A column of one storage class has that class. Integers and reals together are `real`
 * while a real holds each integer exactly. Every other mixture is `mixed`, whose values
 * each keep their own class.
 */
export type Kind = "integer" | "real" | "text" | "blob" | "mixed";

/** The class SQLite prefers for a declaration, for a column without a value. */
function declared(type: string): Kind {
  if (/INT/i.test(type)) {
    return "integer";
  }
  if (/CHAR|CLOB|TEXT/i.test(type)) {
    return "text";
  }
  if (/BLOB/i.test(type)) {
    return "blob";
  }
  return /REAL|FLOA|DOUB/i.test(type) ? "real" : "text";
}

const single = new Map<string, Kind>([
  ["integer:integer:0", "integer"],
  ["integer:integer:1", "integer"],
  ["real:real:0", "real"],
  ["integer:real:0", "real"],
  ["text:text:0", "text"],
  ["blob:blob:0", "blob"],
]);

/** Types the named ordinals of the `data` table for the rows `where` selects. */
export function columnKinds(
  db: DatabaseSync,
  columns: ReadonlyArray<Relations.Column>,
  ordinals: ReadonlyArray<number>,
  where = "",
  values: ReadonlyArray<Parameter> = [],
): Array<Kind> {
  const summaries = ordinals.map((ordinal) => {
    const name = field(ordinal);
    const held = `nullif(typeof(${name}), 'null')`;
    // Doubles hold every integer up to 2^53 exactly.
    const wide = `typeof(${name}) = 'integer' AND ${name} NOT BETWEEN -9007199254740992 AND 9007199254740992`;
    return `min(${held}) || ':' || max(${held}) || ':' || max(${wide})`;
  });
  const row = prepare(db, `SELECT ${summaries.join(", ")} FROM data${where}`).get(
    ...values,
  );
  if (!row) {
    throw new Error("Could not determine SQLite column types");
  }
  return Object.values(row).map((summary, i) =>
    summary === null
      ? declared(columns[ordinals[i]].type)
      : (single.get(String(summary)) ?? "mixed"),
  );
}

/** A value of a `mixed` column, in the field of its storage class. */
export type Mixed = {
  readonly integer: bigint | null;
  readonly real: number | null;
  readonly text: string | null;
  readonly blob: Uint8Array | null;
};

/** Converts a value of a column to the column's kind. */
export function convert(
  value: SQLOutputValue,
  kind: Kind,
): null | bigint | number | string | Uint8Array | Mixed {
  if (value === null) {
    return null;
  }
  if (kind === "mixed") {
    return {
      integer: typeof value === "bigint" ? value : null,
      real: typeof value === "number" ? value : null,
      text: typeof value === "string" ? value : null,
      blob: typeof value === "object" ? value : null,
    };
  }
  return kind === "real" ? Number(value) : value;
}
