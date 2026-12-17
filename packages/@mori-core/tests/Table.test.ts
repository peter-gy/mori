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
    { stamp: "2255-06-05T23:47:34.740993Z" },
    { stamp: null },
    { stamp: "1969-12-31T23:59:59.999999Z" },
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
    Result.fail("Cast the column to a string or a finite numeric type"),
  );
});
