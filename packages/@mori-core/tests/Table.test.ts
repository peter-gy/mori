import * as Arrow from "apache-arrow";
import { Result } from "effect";
import { expect, it } from "vite-plus/test";
import * as Table from "../src/Table.ts";

it("transfers nested fields, nulls, and absent columns as nullable Arrow records", () => {
  const capture = Table.records([{ a: { x: "v" }, b: [1, null] }, { a: null }]);
  expect(JSON.parse(Table.toRecords(capture.chunks, 1024))).toEqual([
    { a: { x: "v" }, b: [1, null] },
    { a: null, b: null },
  ]);
});
it("keeps a signed int64 in IPC and names the column when records conversion would round it", () => {
  const capture = Table.records([{ n: 9_007_199_254_740_993n }]);
  expect(Arrow.tableFromIPC(capture.chunks).getChild("n")?.get(0)).toBe(
    9_007_199_254_740_993n,
  );
  expect(() => Table.toRecords(capture.chunks, 1024)).toThrow(/n to DOUBLE or VARCHAR/);
});
it("preserves all six timestamp digits for records outside the safe integer range in microseconds", () => {
  const b = new Table.Builder([{ name: "stamp", type: Table.sqlType("TIMESTAMP") }]);
  b.append([9_007_199_254_740_993n]);
  b.append([null]);
  b.append([-1n]);
  expect(JSON.parse(Table.toRecords(b.finish().chunks, 512))).toEqual([
    { stamp: "2255-06-05 23:47:34.740993" },
    { stamp: null },
    { stamp: "1969-12-31 23:59:59.999999" },
  ]);
});
it("bounds Arrow output and the JSON representation of a table independently", () => {
  expect(() => Table.records([{ x: "a".repeat(128) }], 64)).toThrow("64 byte limit");
  const capture = Table.records([{ x: "hello" }]);
  expect(() => Table.toRecords(capture.chunks, 8)).toThrow();
  expect(() => Table.validate(capture.chunks.slice(0, -1))).toThrow(
    "Incomplete Arrow IPC stream",
  );
});
it("samples records as Arrow and other values as JSON, and names a declined encoding without its bytes", () => {
  const rows = [{ x: 1 }];
  const arrow = Table.sample(rows, undefined);
  expect(arrow).toMatchObject({ encoding: "arrow", mode: "sample" });
  expect("chunks" in arrow && Arrow.tableFromIPC(arrow.chunks).numRows).toBe(1);
  const json = Table.sample({ x: 1 }, "application/json");
  expect("chunks" in json && new TextDecoder().decode(json.chunks[0])).toBe('{"x":1}');
  expect(Table.sample(rows, "application/json")).toEqual({
    encoding: "arrow",
    mode: "sample",
  });
  const refused = { f: () => 1 };
  expect(Table.sample(refused, "application/vnd.apache.arrow.stream")).toEqual({
    encoding: "json",
    mode: "sample",
  });
  expect(() => Table.sample(refused, undefined)).toThrow();
});
it("encodes an exported value as Arrow records or bounded JSON, and explains a refusal", () => {
  const arrow = Table.encode([{ x: "hello" }], 1);
  expect(Result.isSuccess(arrow) && "arrow" in arrow.success).toBe(true);
  expect(Table.encode([{ x: 1 }], 64, "json")).toEqual(
    Result.succeed({ json: '[{"x":1}]' }),
  );
  expect(Table.encode({ x: 1 }, 64)).toEqual(Result.succeed({ json: '{"x":1}' }));
  expect(Result.isFailure(Table.encode("a".repeat(64), 8))).toBe(true);
  expect(Table.encode([{ x: () => 1 }], 64)).toEqual(
    Result.fail("Cast the column to a string, a number, or a valid Date"),
  );
});
it("keeps the order of columns whose names are numbers", () => {
  const b = new Table.Builder([
    { name: "city", type: "text" },
    { name: "2023", type: "float" },
    { name: "2022", type: "float" },
  ]);
  b.append(["Vienna", 1, 2]);
  const { chunks } = b.finish();
  const names = Arrow.tableFromIPC(chunks).schema.fields.map(({ name }) => name);
  expect(names).toEqual(["city", "2023", "2022"]);
  expect(Table.sqlRelation(chunks, 1024, "duckdb").sql).toContain("('Vienna',1,2)");
});
it.each([
  ["DATE", Date.UTC(-43, 2, 15), Date.UTC(12_000, 0, 1)],
  ["TIMESTAMP", BigInt(Date.UTC(-43, 2, 15)) * 1000n, 9_223_372_036_854_775_807n],
])("refuses a %s outside the years 1 to 9999 by name", (type, early, late) => {
  const table = (value: number | bigint) => {
    const b = new Table.Builder([{ name: "day", type: Table.sqlType(type) }]);
    b.append([value]);
    return b.finish().chunks;
  };
  const year = Date.UTC(2024, 1, 29);
  expect(
    Table.toRecords(table(type === "DATE" ? year : BigInt(year) * 1000n), 1024),
  ).toContain("2024-02-29");
  for (const value of [early, late]) {
    const refusal = /day .*years 1 to 9999.*VARCHAR/;
    expect(() => Table.toRecords(table(value), 1024)).toThrow(refusal);
    expect(() => Table.sqlRelation(table(value), 1024, "duckdb")).toThrow(refusal);
    expect(() => Table.sqlRelation(table(value), 1024, "sqlite")).toThrow(refusal);
  }
});

it("keeps nanosecond timestamps in a list within their millisecond", () => {
  const time = new Arrow.TimestampNanosecond("UTC");
  const list = Arrow.vectorFromArray(
    [[Date.UTC(2024, 0, 1) + 123]],
    new Arrow.List(new Arrow.Field("item", time, true)),
  );
  const nanoseconds: unknown = list.data[0]?.children[0]?.values;

  expect(nanoseconds).toBeInstanceOf(BigInt64Array);
  Object.assign(nanoseconds ?? [], {
    0: BigInt(Date.UTC(2024, 0, 1) + 123) * 1_000_000n + 999_750n,
  });
  const bytes = Arrow.tableToIPC(new Arrow.Table({ seen: list }), "stream");

  expect(Table.toRecords([bytes], 1024)).toBe(
    '[{"seen":["2024-01-01T00:00:00.12399975Z"]}]',
  );
});

it("holds numbers that are not finite, which a record of JSON refuses by name", () => {
  const { chunks } = Table.records([
    { n: Infinity, all: [Number.NaN, 1] },
    { n: -Infinity, all: [] },
    { n: Number.NaN, all: null },
    { n: null, all: null },
    { n: 2.5, all: null },
  ]);
  const table = Arrow.tableFromIPC(chunks);

  expect([...(table.getChild("n") ?? [])]).toEqual([
    Infinity,
    -Infinity,
    Number.NaN,
    null,
    2.5,
  ]);
  expect(() => Table.toRecords(chunks, 1024)).toThrow(/n holds Infinity.*VARCHAR/);
  const flat = Table.records([{ n: Number.NaN }]).chunks;
  expect(() => Table.sqlRelation(flat, 1024, "duckdb")).toThrow(/n holds NaN/);
});

it("carries the dates of records as instants, also inside lists", () => {
  const at = new Date("2026-01-02T03:04:05.678Z");
  const { chunks } = Table.records([
    { at, all: [at, null] },
    { at: null, all: [] },
  ]);

  expect(JSON.parse(Table.toRecords(chunks, 1024))).toEqual([
    { at: "2026-01-02T03:04:05.678Z", all: ["2026-01-02T03:04:05.678Z", null] },
    { at: null, all: [] },
  ]);
  expect(() => Table.records([{ at: new Date(Number.NaN) }])).toThrow("a valid Date");
  expect(() => Table.records([{ at }, { at: "soon" }])).toThrow("one Arrow type");
});
