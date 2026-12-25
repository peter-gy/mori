/** Reads Arrow tables for an agent, which loads only once a value is one. @module */
import * as ArrowRows from "@mori/relations/Arrow";
import * as Text from "@mori/relations/Text";
import * as Arrow from "apache-arrow";
import type { Schema } from "effect";

const isList = (value: ArrowRows.Value): value is ReadonlyArray<ArrowRows.Value> =>
  Array.isArray(value);

/** A value of an Arrow table as JSON: a number only when JSON holds it exactly. */
const cellJson = (value: ArrowRows.Value): Schema.Json => {
  const special = Text.special(value);
  if (special !== undefined) {
    return special;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  return isList(value)
    ? value.map(cellJson)
    : Object.fromEntries(
        Object.entries(value).map(([name, field]) => [name, cellJson(field)]),
      );
};

/** A page of an Arrow IPC stream's rows as JSON objects, with its columns and row count. */
export function page(bytes: Uint8Array, offset: number, limit: number) {
  const table = Arrow.tableFromIPC(bytes);
  const { fields } = table.schema;
  const columns = fields.map((field, index) => {
    const vector = table.getChildAt<Arrow.DataType>(index);
    const read = vector === null ? () => null : ArrowRows.vectorReader(vector);
    return (row: number): readonly [string, Schema.Json] => [
      field.name,
      cellJson(read(row)),
    ];
  });
  const end = Math.max(offset, Math.min(table.numRows, offset + limit));
  return {
    columns: fields.map((field) => `${field.name}: ${String(field.type)}`),
    count: table.numRows,
    rows: Array.from({ length: end - offset }, (_, index) =>
      Object.fromEntries(columns.map((column) => column(offset + index))),
    ),
  };
}
