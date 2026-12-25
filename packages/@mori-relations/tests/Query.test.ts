/** The same queries over a column of numbers and over its values as text. */
import { expect, it } from "@effect/vitest";
import type * as Relations from "@mori/protocol/Relations";
import * as Query from "../src/Query.ts";
import * as Rows from "../src/Rows.ts";

const numbers = [
  3,
  0,
  -0,
  2.5,
  1e21,
  0.1 + 0.2,
  0.3,
  Number.NaN,
  null,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  9_007_199_254_740_991,
  -17,
  3,
  1e-7,
];
const table = Rows.fromColumns([{ name: "n", values: numbers }], numbers.length);
/** The table as an engine without typed columns hands it over. */
const spelled: Rows.Snapshot = {
  columns: table.columns,
  rows: table.rows,
  values: table.values.map((column) => ({
    kind: "spelled",
    values: numbers.map((_, row) => Rows.textAt(column, row)),
    json: numbers.map((_, row) => Rows.jsonAt(column, row)),
  })),
};
const page = { kind: "page", offset: 0, limit: 100 } as const;

it("keeps numbers as numbers", () => {
  expect(table.values[0]?.kind).toBe("numbers");
  expect(table.columns).toEqual([{ name: "n", type: "number" }]);
});

it("filters, searches, sorts and profiles numbers as it does their text", () => {
  const literals = ["0", "0.3", "0.30000000000000004", "0.3000000000000000400001"];
  const queries: Array<Relations.Query> = [
    page,
    { ...page, encoding: "json" },
    { kind: "profile", column: 0 },
    ...["3", "E", "nan", "inf", "x", "-", "3x"].map((search) => ({ ...page, search })),
    ...(["asc", "desc"] as const).map((direction) => ({
      ...page,
      sort: [{ column: 0, direction }],
    })),
    ...(["is_null", "not_null"] as const).map((op) => ({
      ...page,
      filters: [{ column: 0, op }],
    })),
    ...[...literals, "NaN", "Infinity", "-Infinity", "none", "1e21", ""].flatMap(
      (value) =>
        (["eq", "ne", "lt", "lte", "gt", "gte", "contains"] as const).map((op) => ({
          ...page,
          filters: [{ column: 0, op, value }],
        })),
    ),
  ];

  for (const query of queries) {
    expect(Query.query(table, query), JSON.stringify(query)).toEqual(
      Query.query(spelled, query),
    );
  }
});

it("names a zero of either sign 0 in a profile", () => {
  const zeros = Rows.fromColumns([{ name: "n", values: [0, -0, 0] }], 3);

  expect(Query.query(zeros, { kind: "profile", column: 0 })).toMatchObject({
    min: "0",
    max: "0",
    top: [{ value: "0", count: 3 }],
  });
});

it("spells a column whose numbers a double cannot hold", () => {
  const wide = Rows.fromRecords([
    { id: 1n, code: new Rows.NumberText("2.50") },
    { id: 9_007_199_254_740_993n, code: 3 },
  ]);

  expect(wide.values.map(({ kind }) => kind)).toEqual(["spelled", "spelled"]);
  expect(Query.query(wide, { ...page, encoding: "json" })).toMatchObject({
    rows: [
      ["1", "2.50"],
      ['{"$mori":"integer","value":"9007199254740993"}', "3"],
    ],
  });
});

it("pages one selection without making it again", () => {
  const rows = 20_000;
  const values = Array.from({ length: rows }, (_, i) => String((i * 7919) % rows));
  let read = 0;
  const counted = Object.defineProperties(
    Array.from<string>({ length: rows }),
    Object.fromEntries(
      values.map((value, row) => [
        row,
        {
          get: () => {
            read += 1;
            return value;
          },
        },
      ]),
    ),
  );
  const texts: Rows.Snapshot = {
    columns: [{ name: "t", type: "string" }],
    rows,
    values: [{ kind: "texts", values: counted }],
  };
  const sorted = { ...page, sort: [{ column: 0, direction: "asc" as const }] };

  Query.query(texts, sorted);
  const first = read;
  Query.query(texts, { ...sorted, offset: 100 });

  expect(first).toBeGreaterThan(rows);
  expect(read - first).toBe(100);
});

it("holds a million rows and refuses a table past its limits", () => {
  const values = Array.from({ length: Rows.maxRows }, (_, i) => i);
  const held = Rows.fromColumns(
    ["a", "b", "c"].map((name) => ({ name, values })),
    Rows.maxRows,
  );

  expect(Rows.sizeOf(held)).toBe(3 * 8 * Rows.maxRows);
  expect(Rows.buffers(held)).toHaveLength(3);
  expect(Rows.refusal(Rows.maxRows + 1, 1)).toBe(
    "The table has more than 1,000,000 rows",
  );
  expect(Rows.refusal(1, 2049)).toBe("The table has more than 2,048 columns");
  expect(Rows.refusal(Rows.maxRows, 17)).toBe("The table takes more than 128 MiB");
  expect(() => Rows.fromRecords([{ text: "x".repeat(1024 * 1024 + 1) }])).toThrow(
    "Table value exceeds 1 MiB",
  );
});
