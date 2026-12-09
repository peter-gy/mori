import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "@effect/vitest";
import { Format } from "../src/index.ts";

describe("R format", () => {
  it("parses and round-trips # @app and # @cell markers with options", () => {
    const source = [
      '# @app {"title":"Palmer Penguins","width":"medium"}',
      "",
      "# @cell setup",
      "library(ggplot2)",
      "",
      '# @cell model {"hide_code":true}',
      "fit <- lm(mpg ~ wt, data = mtcars)",
      "",
      "# @cell",
      "summary(fit)",
      "",
    ].join("\n");

    const parsed = Format.parse(source);

    expect(parsed.appConfig).toEqual({ title: "Palmer Penguins", width: "medium" });
    expect(parsed.cells).toHaveLength(3);
    expect(parsed.cells[0]?.id).toBe("setup");
    expect(parsed.cells[0]?.name).toBe("setup");
    expect(parsed.cells[1]?.config?.hide_code).toBe(true);
    expect(parsed.cells[2]?.id).toBe("cell-3");
    expect(parsed.cells[2]?.name).toBe("_");

    const serialized = Format.format({
      cells: parsed.cells.map((cell) => ({
        ...cell,
        id: Protocol.Schemas.CellId.make(cell.id),
      })),
      appConfig: parsed.appConfig,
    });

    expect(Format.parse(serialized)).toEqual(parsed);
  });

  it("recognizes # @cell markers and disambiguates repeated names", () => {
    const parsed = Format.parse("# @cell a\nx <- 1\n\n# @cell a\ny <- 2\n");

    expect(parsed.cells).toHaveLength(2);
    expect(parsed.cells[0]?.id).toBe("a");
    expect(parsed.cells[1]?.id).not.toBe("a");
    expect(Format.isMarker("# @cell plot")).toBe(true);
    expect(Format.isMarker("# regular comment")).toBe(false);
  });
});
