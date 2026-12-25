/** What an agent reads of outputs and values. */
import * as Table from "@mori/core/Table";
import { expect, it } from "@effect/vitest";
import * as Relations from "@mori/protocol/Relations";
import * as Digest from "../src/Digest.ts";
import * as Arrows from "../src/internal/arrow.ts";

/** A decimal's unscaled value as Arrow holds it. */
const words = (value: bigint) =>
  new Uint32Array(BigInt64Array.of(value, value < 0n ? -1n : 0n).buffer);

it("reads each value of a table as the notebook shows it", () => {
  const builder = new Table.Builder([
    { name: "price", type: Table.sqlType("DECIMAL(10,2)") },
    { name: "day", type: Table.sqlType("DATE") },
    { name: "at", type: Table.sqlType("TIMESTAMP") },
    { name: "id", type: "integer" },
    { name: "constructor", type: "text" },
    { name: "bytes", type: "binary" },
    { name: "rate", type: "float" },
  ]);
  builder.append([
    words(1234n),
    Date.UTC(2024, 0, 5),
    1_704_448_800_123_456n,
    9_007_199_254_740_993n,
    "x",
    new Uint8Array(3),
    0.5,
  ]);
  builder.append([words(-5n), null, null, 2n, null, null, null]);
  const read = Arrows.page(Buffer.concat(builder.finish().chunks), 0, 10);

  expect(read.count).toBe(2);
  expect(read.rows).toEqual([
    {
      price: "12.34",
      day: "2024-01-05",
      at: "2024-01-05 10:00:00.123456",
      id: "9007199254740993",
      constructor: "x",
      bytes: "0x000000",
      rate: 0.5,
    },
    {
      price: "-0.05",
      day: null,
      at: null,
      id: 2,
      constructor: null,
      bytes: null,
      rate: null,
    },
  ]);
});

it("reads lists and structs as JSON, a page at a time", () => {
  const { chunks } = Table.records([
    { tags: [1, 2], at: { x: 1 } },
    { tags: [], at: { x: 2 } },
    { tags: [3], at: null },
  ]);
  const bytes = Buffer.concat(chunks);

  expect(Arrows.page(bytes, 1, 1).rows).toEqual([{ tags: [], at: { x: 2 } }]);
  expect(Arrows.page(bytes, 2, 5).rows).toEqual([{ tags: [3], at: null }]);
  expect(Arrows.page(bytes, 9, 5).rows).toEqual([]);
});

it("cuts text between characters and reads the entities of HTML", () => {
  for (const limit of [4, 5, 6]) {
    const text = Digest.media(
      { mimetype: "text/plain", data: "ab😀😀😀" },
      limit,
    )?.text;

    expect(text?.isWellFormed()).toBe(true);
    expect(text?.endsWith("…")).toBe(true);
  }
  expect(
    Digest.media({
      mimetype: "text/html",
      data: "<p>it&#x27;s &#39;&lt;b&gt;&#39; &amp;lt; &#8364;5 &#x110000;</p>",
    })?.text,
  ).toBe("it's '<b>' &lt; €5 &#x110000;");
});

it("tells in one line that a table changed since its run", () => {
  const table = {
    revision: Relations.Revision.make("r1"),
    columns: [{ name: "x", type: "INTEGER" }],
    rows: 1,
  };
  expect(Digest.tableLine(table)).toBe("table: 1 row × 1 column (x)");
  expect(Digest.tableLine({ ...table, since_run: "changed" })).toBe(
    "table: 1 row × 1 column (x), has changed since this run",
  );
});
