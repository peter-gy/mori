import { expect, it } from "vite-plus/test";
import * as Inline from "../src/Inline.ts";

const page = { kind: "page", offset: 0, limit: 10 } as const;

it("pages typed inline data resources with exact numbers, nulls, and field order", () => {
  const media = {
    mimetype: "application/vnd.dataresource+json; charset=utf-8",
    data: `{"schema":{"fields":[{"name":"id","type":"integer"},{"name":"label","type":"string"},{"name":"amount","type":"number"}]},
      "data":[{"id":9007199254740993,"label":null,"amount":1.23999999999999999999},
        {"id":9007199254740992,"label":"","amount":1.24000000000000000001},
        {"id":2,"label":"West","amount":-4.25}]}`,
  };
  const table = Inline.decode(media);
  expect(table?.columns).toEqual([
    { name: "id", type: "integer" },
    { name: "label", type: "string" },
    { name: "amount", type: "number" },
  ]);
  expect(
    table?.query({
      ...page,
      columns: [0, 1],
      filters: [{ column: 2, op: "lt", value: "1.24" }],
      sort: [{ column: 0, direction: "desc" }],
    }),
  ).toEqual({
    kind: "page",
    offset: 0,
    total: 2,
    rows: [
      ["9007199254740993", null],
      ["2", "West"],
    ],
  });
  expect(table?.query({ kind: "profile", column: 1 })).toMatchObject({
    total: 3,
    distinct: 2,
    nulls: 1,
    min: "",
    max: "West",
  });
  expect(Inline.decode({ ...media })?.revision).toBe(table?.revision);
  expect(
    Inline.decode({ ...media, data: media.data.replace("West", "East") })?.revision,
  ).not.toBe(table?.revision);
});

it("infers record columns across all rows and orders mixed display values as text", () => {
  const table = Inline.decode({
    mimetype: "application/json",
    data: '[{"label":"a","mixed":"1","nested":{"exact":9007199254740993}},{"mixed":2,"late":true},{"mixed":"11","label":null}]',
  });
  expect(table?.columns).toEqual([
    { name: "label", type: "string" },
    { name: "mixed", type: "mixed" },
    { name: "nested", type: "json" },
    { name: "late", type: "boolean" },
  ]);
  expect(table?.query({ ...page, sort: [{ column: 1, direction: "asc" }] })).toEqual({
    kind: "page",
    offset: 0,
    total: 3,
    rows: [
      ["a", "1", '{"exact":9007199254740993}', null],
      [null, "11", null, null],
      [null, "2", null, "true"],
    ],
  });
});

it("reads typed JSON cells in selection order and escapes reserved object fields", () => {
  const table = Inline.decode({
    mimetype: "application/json",
    data: '[{"value":"1","nested":[true,null]},{"value":1,"nested":{"$mori":"integer","value":"2"}},{"value":9007199254740993,"nested":1.234567890123456789}]',
  });
  expect(table?.query({ ...page, encoding: "json", columns: [1, 0] })).toEqual({
    kind: "page",
    encoding: "json",
    offset: 0,
    total: 3,
    rows: [
      ["[true,null]", '"1"'],
      ['{"$mori":"object","value":[["$mori","integer"],["value","2"]]}', "1"],
      ["1.234567890123456789", '{"$mori":"integer","value":"9007199254740993"}'],
    ],
  });
});

it("preserves ordinal data for typed tuples with repeated field names", () => {
  const table = Inline.decode({
    mimetype: "application/vnd.dataresource+json",
    data: '{"schema":{"fields":[{"name":"label","type":"string"},{"name":"label","type":"string"}]},"data":[["first","second"]]}',
  });
  expect(table?.columns.map(({ name }) => name)).toEqual(["label", "label"]);
  expect(table?.query({ ...page, columns: [1, 0] })).toMatchObject({
    rows: [["second", "first"]],
  });
});

it("keeps HTML and external resources in their ordinary media renderers", () => {
  expect(
    Inline.decode({
      mimetype: "text/html",
      data: "<table><tr><td>1</td></tr></table>",
    }),
  ).toBeNull();
  expect(
    Inline.decode({
      mimetype: "application/vnd.dataresource+json",
      data: '{"schema":{"fields":[{"name":"x","type":"integer"}]},"path":"https://example.invalid/rows.json"}',
    }),
  ).toBeNull();
});

it("ends a page at the byte budget and resumes at the next offset", () => {
  const cell = "x".repeat(500_000);
  const table = Inline.decode({
    mimetype: "application/json",
    data: JSON.stringify(Array.from({ length: 10 }, () => ({ cell }))),
  });
  if (!table) {
    throw new Error("The inline table was not decoded");
  }
  const first = table.query(page);
  expect(first).toMatchObject({ kind: "page", offset: 0, total: 10 });
  const read = first.kind === "page" ? first.rows.length : 0;
  expect(read).toBe(8);
  expect(table.query({ ...page, offset: read })).toMatchObject({
    offset: 8,
    total: 10,
    rows: [[cell], [cell]],
  });
  expect(() => table.query({ ...page, limit: 1001 })).toThrow(/bounded table query/);
});

it("answers a row larger than the byte budget on its own page", () => {
  const cell = "y".repeat(900_000);
  const table = Inline.decode({
    mimetype: "application/json",
    data: JSON.stringify([
      { a: cell, b: cell, c: cell, d: cell, e: cell },
      { a: "z", b: "z", c: "z", d: "z", e: "z" },
    ]),
  });
  const result = table?.query(page);
  expect(result).toMatchObject({ total: 2 });
  expect(result?.kind === "page" && result.rows.length).toBe(1);
});

it("uses numeric comparison and groups equivalent JSON number representations", () => {
  const table = Inline.decode({
    mimetype: "application/json",
    data: '[{"n":10.5},{"n":2},{"n":2.0},{"n":2e0}]',
  });
  expect(table?.columns).toEqual([{ name: "n", type: "number" }]);
  expect(
    table?.query({ ...page, sort: [{ column: 0, direction: "asc" }] }),
  ).toMatchObject({
    rows: [["2"], ["2.0"], ["2e0"], ["10.5"]],
  });
  expect(
    table?.query({
      ...page,
      filters: [{ column: 0, op: "lt", value: "not a number" }],
    }),
  ).toMatchObject({ total: 0, rows: [] });
  expect(table?.query({ kind: "profile", column: 0 })).toMatchObject({
    min: "2",
    max: "10.5",
    distinct: 2,
    top: [
      { value: "2", count: 3 },
      { value: "10.5", count: 1 },
    ],
  });
});

it("splits a decimal range into histogram bins with readable edges", () => {
  const table = Inline.decode({
    mimetype: "application/vnd.dataresource+json; charset=utf-8",
    data: JSON.stringify({
      schema: { fields: [{ name: "minutes", type: "number" }] },
      data: [{ minutes: 2 }, { minutes: 40.13 }, { minutes: 129.1 }],
    }),
  });
  const profile = table?.query({ kind: "profile", column: 0 });
  const bins = profile?.kind === "profile" ? (profile.bins ?? []) : [];
  expect(bins.map(({ low }) => low)).toEqual([
    "2",
    "14.71",
    "27.42",
    "40.13",
    "52.84",
    "65.55",
    "78.26",
    "90.97",
    "103.68",
    "116.39",
  ]);
  expect(bins.at(-1)?.high).toBe("129.1");
  expect(bins.reduce((sum, { count }) => sum + count, 0)).toBe(3);
});

it("reads the scalars marimo's JSON output keeps typed as strings", () => {
  const table = Inline.decode({
    mimetype: "application/json",
    data: '[{"tills":1,"busy":"text/plain+float:0.5","wait":"text/plain+float:inf","open":"text/plain+bool:True","note":"text/plain+none:"},{"tills":2,"busy":"text/plain+float:0.25","wait":"text/plain+float:1.5","open":"text/plain+bool:False","note":"text/plain+str:text/plain+int:3"}]',
  });
  expect(table?.columns).toEqual([
    { name: "tills", type: "number" },
    { name: "busy", type: "number" },
    { name: "wait", type: "mixed" },
    { name: "open", type: "boolean" },
    { name: "note", type: "string" },
  ]);
  expect(
    table?.query({ ...page, sort: [{ column: 1, direction: "asc" }] }),
  ).toMatchObject({
    rows: [
      ["2", "0.25", "1.5", "false", "text/plain+int:3"],
      ["1", "0.5", "inf", "true", null],
    ],
  });
});

it("counts in each bin the rows that filtering by its edges selects", () => {
  const columns = [
    Array.from({ length: 11 }, (_, i) => i / 10),
    Array.from({ length: 40 }, (_, i) => i * 0.07 - 1),
    [1, 2, 3, 5, 8, 13, 21, 34, 55],
    [0.1 + 0.2, 0.3, 1.2],
  ];

  for (const values of columns) {
    const table = Inline.decode({
      mimetype: "application/json",
      data: JSON.stringify(values.map((x) => ({ x }))),
    });
    const profile = table?.query({ kind: "profile", column: 0 });
    const bins = profile?.kind === "profile" ? (profile.bins ?? []) : [];

    expect(bins).toHaveLength(10);
    expect(bins.map(({ count }) => count)).toEqual(
      bins.map(({ low, high }, index) => {
        const filtered = table?.query({
          ...page,
          filters: [
            { column: 0, op: "gte", value: low },
            { column: 0, op: index === 9 ? "lte" : "lt", value: high },
          ],
        });

        return filtered?.kind === "page" ? filtered.total : undefined;
      }),
    );
  }
});
