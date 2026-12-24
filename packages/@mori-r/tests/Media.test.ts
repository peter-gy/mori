import * as Chart from "@mori/design/Chart";
import { describe, expect, it } from "@effect/vitest";
import * as Media from "../src/internal/media.ts";

describe("R media", () => {
  it("normalizes svglite SVG inline styles into Chart.style-compatible attributes", () => {
    const sample = [
      "<?xml version='1.0' encoding='UTF-8' ?>",
      "<svg xmlns='http://www.w3.org/2000/svg' class='svglite' width='504.00pt' height='288.00pt' viewBox='0 0 504.00 288.00'>",
      "<defs><style type='text/css'><![CDATA[",
      "  .svglite line, .svglite polyline, .svglite polygon, .svglite path, .svglite rect, .svglite circle {",
      "    fill: none;",
      "    stroke: #000000;",
      "    stroke-linecap: round;",
      "  }",
      "]]></style></defs>",
      "<g class='svglite'>",
      "<polyline points='10,20 100,20' style='stroke-width: 0.5; stroke: #E9EAEE;' />",
      "<text x='10' y='15' style='font-size: 12px; fill: #111A4A; font-family: \"Arial\";'>Title</text>",
      "<circle cx='50' cy='50' r='3' style='fill: #009172; stroke: #009172;' />",
      "</g></svg>",
    ].join("\n");

    const themed = Media.themeSvg(sample, "Scatter plot of speed vs distance");

    expect(themed.startsWith("<svg")).toBe(true);
    expect(themed).toContain('width="504"');
    expect(themed).toContain('height="288"');
    expect(themed).toContain("<title>Scatter plot of speed vs distance</title>");
    expect(themed).toContain(Chart.stylesheet);
    expect(themed).toContain('stroke="#e9eaee"');
    expect(themed).toContain('fill="#111a4a"');
    expect(themed).toContain('fill="#009172"');
    expect(themed).not.toContain("stroke: #E9EAEE");
    expect(themed).not.toContain("fill: #111A4A");
  });

  it("renders relation snapshots and HTML fallback tables", () => {
    const built = Media.relation({
      columns: ["species", "mass_g"],
      numeric: ["mass_g"],
      rows: [
        { species: "NaN", mass_g: "NaN" },
        { species: "Adelie", mass_g: 3700 },
      ],
    });

    expect(built.output.mimetype).toBe("text/html");
    expect(built.output.data).toContain("Adelie");
    expect(built.output.data).toContain("2 rows × 2 columns");
    expect(built.rows?.columns.map((c) => c.name)).toEqual(["species", "mass_g"]);
    expect(built.rows?.columns.map((c) => c.type)).toEqual(["string", "number"]);
    expect(built.rows?.data).toEqual([
      ["NaN", "NaN"],
      ["Adelie", "3700"],
    ]);
  });
});
