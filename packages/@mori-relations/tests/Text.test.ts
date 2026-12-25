/** The one rule for how a value reads, over the values that broke it before. */
import * as Arrow from "apache-arrow";
import { describe, expect, it } from "vite-plus/test";
import * as ArrowRows from "../src/Arrow.ts";
import { renderTable } from "../src/Html.ts";
import * as Rows from "../src/Rows.ts";
import * as Text from "../src/Text.ts";

/** The cells of a drawn table. */
const drawn = (row: Parameters<typeof renderTable>[0][number]) =>
  [...renderTable([row]).matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) =>
    match[1]?.replaceAll(/<[^>]+>/g, ""),
  );

describe("a value's text", () => {
  it("keeps every digit of a number, and reads back as it", () => {
    for (const value of [
      1999.99,
      1234.5678,
      0.1 + 0.2,
      1e-7,
      1e21,
      2024,
      1_234_567,
      -0,
    ]) {
      expect(Object.is(Number(Text.number(value)), value)).toBe(true);
      expect(drawn({ value })).toEqual([Text.number(value)]);
    }
    expect(
      [0.1, 1 / 3, 16_777_216, 1e10, 3.4e38].map((n) => Text.single(Math.fround(n))),
    ).toEqual([0.1, 0.33333334, 16_777_216, 1e10, 3.4e38]);
  });

  it("gives a zone only to an instant", () => {
    const millis = Date.UTC(2026, 0, 2, 3, 4, 5, 678);

    expect(Text.moment(BigInt(millis), 1000, false)).toBe("2026-01-02 03:04:05.678");
    expect(Text.moment(BigInt(millis), 1000, true)).toBe("2026-01-02T03:04:05.678Z");
    expect(Text.instant(new Date(0))).toBe("1970-01-01T00:00:00Z");
    expect(Text.moment(-1n, 1_000_000_000, false)).toBe(
      "1969-12-31 23:59:59.999999999",
    );
    expect(Text.moment(-62_135_596_801n, 1, false)).toBe("0001-12-31 (BC) 23:59:59");
    expect(Text.moment(2n ** 63n - 1n, 1_000_000, true)).toBe("infinity");
  });

  it("is the same inside a list, in a drawn table, and from Arrow", () => {
    const at = new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 678));
    const bytes = Uint8Array.of(97, 255);

    expect(
      Rows.cell({ at, bytes, big: 9_007_199_254_740_993n, small: 2n, n: Number.NaN }),
    ).toBe(
      '{"at":"2026-01-02T03:04:05.678Z","bytes":"0x61ff","big":"9007199254740993","small":2,"n":"NaN"}',
    );
    expect(drawn({ at, bytes, none: null, empty: "" })).toEqual([
      "2026-01-02T03:04:05.678Z",
      "0x61ff",
      "null",
      "",
    ]);
    const table = new Arrow.Table({
      clock: Arrow.vectorFromArray([at], new Arrow.TimestampMillisecond()),
      instant: Arrow.vectorFromArray(
        [at],
        new Arrow.TimestampMillisecond("Europe/Vienna"),
      ),
      day: Arrow.vectorFromArray([at], new Arrow.DateDay()),
      time: Arrow.vectorFromArray([3_723_500_000n], new Arrow.TimeMicrosecond()),
      single: Arrow.vectorFromArray([0.1], new Arrow.Float32()),
      bytes: Arrow.vectorFromArray([bytes], new Arrow.Binary()),
    });

    const captured = ArrowRows.capture(Arrow.tableFromIPC(Arrow.tableToIPC(table)));

    expect(captured.values.map((column) => Rows.textAt(column, 0))).toEqual([
      "2026-01-02 03:04:05.678",
      "2026-01-02T03:04:05.678Z",
      "2026-01-02",
      "01:02:03.5",
      "0.1",
      "0x61ff",
    ]);
  });

  it("is whole except in a drawn table, which says where it stops", () => {
    const long = "é😀".repeat(200);

    expect(Rows.cell(long)).toBe(long);
    expect(Text.clip(long).isWellFormed()).toBe(true);
    expect(drawn({ long })[0]).toBe(Text.clip(long));
    expect(Text.clip(long).endsWith("…")).toBe(true);
  });
});
