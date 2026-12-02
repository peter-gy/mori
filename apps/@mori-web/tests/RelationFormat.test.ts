import { describe, expect, it } from "@effect/vitest";
import { chips } from "../src/components/relation/filters.ts";
import { columnLayout, display } from "../src/components/relation/format.ts";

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
