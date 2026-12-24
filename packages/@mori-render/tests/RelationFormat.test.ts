import { describe, expect, it } from "@effect/vitest";
import { bars, caption } from "../src/relation/distribution.ts";
import { chips } from "../src/relation/filters.ts";
import {
  columnKind,
  columnLayout,
  display,
  fit,
  fullValue,
} from "../src/relation/format.ts";

const empty = {
  kind: "profile",
  column: 0,
  total: 0,
  distinct: 0,
  nulls: 0,
  min: null,
  max: null,
  top: [],
} as const;

describe("relation column kinds", () => {
  it.each([
    // DuckDB, and Malloy through DuckDB
    ["BIGINT", "integer"],
    ["UHUGEINT", "integer"],
    ["DECIMAL(38,1)", "decimal"],
    ["DOUBLE", "float"],
    ["TIMESTAMP WITH TIME ZONE", "time"],
    ["DATE", "date"],
    ["VARCHAR", "text"],
    ["INTEGER[]", "text"],
    // SQLite
    ["INTEGER", "integer"],
    ["REAL", "float"],
    ["NUMERIC", "decimal"],
    ["MIXED", "text"],
    // Arrow from JavaScript and Lua
    ["Int32", "integer"],
    ["Uint64", "integer"],
    ["Float64", "float"],
    ["Decimal[10e+2]", "decimal"],
    ["Bool", "boolean"],
    ["Date32<DAY>", "date"],
    ["Timestamp<MILLISECOND>", "time"],
    ["Dictionary<Int32, Utf8>", "text"],
    ["Dictionary<Int8, Float64>", "float"],
    // JavaScript, Lua, Malloy and Python values
    ["number", "float"],
    ["integer", "integer"],
    ["boolean", "boolean"],
    ["string", "text"],
    ["datetime", "time"],
  ])("reads %s as %s", (type, kind) => {
    expect(columnKind(type)).toBe(kind);
  });
});

describe("relation cell display", () => {
  it("groups integers digit by digit, beyond the safe integer range", () => {
    expect(display("9007199254740993", "integer", "orders").text).toBe(
      "9,007,199,254,740,993",
    );
    expect(display("-1200", "integer", "balance").text).toBe("-1,200");
  });

  it("keeps identifiers and years ungrouped", () => {
    expect(display("115067", "integer", "order_id").text).toBe("115067");
    expect(display("2024", "integer", "year").text).toBe("2024");
  });

  it("keeps a decimal's scale as the host sent it", () => {
    expect(display("5130.20", "decimal", "net_revenue").text).toBe("5,130.20");
  });

  it("rounds floats to readable digits", () => {
    expect(display("15.333333333333334", "float", "minute").text).toBe("15.333");
    expect(display("0.0464128", "float", "share").text).toBe("0.0464");
    expect(display("2.5e-9", "float", "error").text).toBe("2.500e-9");
  });

  it("rounds a JavaScript, Lua or Python number column", () => {
    const { kinds } = columnLayout(
      [{ name: "trajectory", type: "number" }],
      ["trajectory"],
      [["0.9999210431647912"], ["5.026548245743669"]],
      [0],
    );
    expect(display("0.9999210431647912", kinds[0], "trajectory").text).toBe("1");
    expect(display("5.026548245743669", kinds[0], "trajectory").text).toBe("5.027");
  });

  it("tells null, the empty string and booleans apart", () => {
    expect(display(null, "text", "note")).toEqual({ text: "null", tone: "null" });
    expect(display("", "text", "note")).toEqual({ text: '""', tone: "empty" });
    expect(display("true", "boolean", "returned")).toEqual({
      text: "true",
      tone: "true",
    });
  });

  it("draws line breaks on one line", () => {
    expect(display("first\nsecond", "text", "note").text).toBe("first↵second");
  });
});

describe("relation column layout", () => {
  const columns = [
    { name: "month", type: "TIMESTAMP" },
    { name: "placed_at", type: "TIMESTAMP" },
  ];

  it("reads a timestamp column of midnights as dates", () => {
    const { kinds } = columnLayout(
      columns,
      ["month", "placed_at"],
      [
        ["2024-01-01 00:00:00", "2024-01-01 15:43:15.669"],
        ["2024-02-01 00:00:00", "2024-01-02 03:50:16.55"],
      ],
      [0, 1],
    );
    expect(kinds).toEqual(["date", "time"]);
  });

  it("reads a number column of whole values as integers", () => {
    const { kinds } = columnLayout(
      [
        { name: "bounces", type: "number" },
        { name: "speed", type: "number" },
        { name: "ratio", type: "DOUBLE" },
      ],
      ["bounces", "speed", "ratio"],
      [
        ["3", "1.5", "2"],
        [null, "12", "4"],
      ],
      [0, 1, 2],
    );
    expect(kinds).toEqual(["integer", "float", "float"]);
  });

  it("fits a column to its longest first value within bounds", () => {
    const { widths } = columnLayout(
      [{ name: "note", type: "VARCHAR" }],
      ["note"],
      [["a"], ["x".repeat(200)]],
      [0],
    );
    expect(widths).toEqual([28]);
  });
});

describe("relation column fit", () => {
  it("widens a column past the fitted bound to its widest visible value", () => {
    const title = "Out-of-Distribution Detection: A Gentle Survey";
    expect(fit([title, "Short"], "text", "title", 120)).toBe(title.length + 1);
    expect(fit(["x".repeat(400)], "text", "title", 120)).toBe(120);
  });

  it("keeps room for the header's glyph, sort arrow and chevron", () => {
    expect(fit(["1"], "integer", "customers", 120)).toBe("customers".length + 8);
  });
});

describe("relation header caption", () => {
  const profile = {
    kind: "profile" as const,
    column: 0,
    total: 41_747,
    distinct: 24_050,
    nulls: 0,
    min: "100003",
    max: "124052",
    top: [],
  };

  it("abbreviates a large measure's range", () => {
    expect(caption(profile, "integer", "revenue")).toBe("100K – 124.1K");
  });

  it("writes an identifier's range as its cells show it", () => {
    expect(caption(profile, "integer", "order_id")).toBe("100003 – 124052");
  });

  it("counts text whose every value is different as unique", () => {
    const emails = {
      ...profile,
      total: 6000,
      distinct: 6000,
      min: null,
      max: null,
      top: [{ value: "ada@example.com", count: 1 }],
    };
    expect(caption(emails, "text", "email")).toBe("6,000 unique");
    expect(bars(emails, 0, "text", "email", 12)).toEqual([]);
  });
});

describe("relation filter chips", () => {
  it("reads a histogram bar's bounds as one range", () => {
    expect(
      chips(
        [
          { column: 0, op: "eq", value: "Apparel" },
          { column: 1, op: "gte", value: "850" },
          { column: 1, op: "lt", value: "1000" },
        ],
        ["department", "metric"],
      ),
    ).toEqual([
      { label: "department = Apparel", indices: [0] },
      { label: "metric 850 – 1000", indices: [1, 2] },
    ]);
  });
});

describe("values a shorter form would change", () => {
  it("reads whole in the row's detail where the grid rounds it", () => {
    expect(display("1234.5678", "float", "price").text).toBe("1,234.57");
    expect(fullValue("1234.5678")).toBe("1234.5678");
  });

  it("shows a JSON value with the digits it has", () => {
    expect(fullValue('{"id":12345678901234567890,"x":1.10}')).toBe(
      '{\n  "id": 12345678901234567890,\n  "x": 1.10\n}',
    );
  });

  it("shows a date past the year 9999 or before the common era whole", () => {
    expect(display("2024-01-05T00:00:00Z", "date", "day").text).toBe("2024-01-05");
    for (const day of ["12024-01-05", "0044-03-15 (BC)", "infinity"]) {
      expect(display(day, "date", "day").text).toBe(day);
    }
    const dates = { ...empty, total: 2, distinct: 2, min: "2024-01-05" };

    expect(caption({ ...dates, max: "12024-02-01" }, "date", "day")).toBe(
      "2024-01-05 – 12024-02-01",
    );
  });

  it("never rounds a share of nulls to all of the values", () => {
    const shares = [1, 5, 995, 1000].map((nulls) =>
      caption({ ...empty, total: 1000, nulls, distinct: 1 }, "text", "name"),
    );

    expect(shares).toEqual([
      "1 value · <1% null",
      "1 value · <1% null",
      "1 value · >99% null",
      "1 value · 100% null",
    ]);
  });
});
