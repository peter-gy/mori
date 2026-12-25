import * as Chart from "@mori/design/Chart";
import { describe, expect, it } from "@effect/vitest";
import * as Query from "@mori/relations/Query";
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
      "<polyline points='10,20 100,20' style='stroke-width: 0.5; stroke: #E6EBE6;' />",
      "<text x='10' y='15' style='font-size: 12px; fill: #0F2A23; font-family: \"Arial\";'>Title</text>",
      "<circle cx='50' cy='50' r='3' style='fill: #009172; stroke: #009172;' />",
      "</g></svg>",
    ].join("\n");

    const themed = Media.themeSvg(sample, "Scatter plot of speed vs distance");

    expect(themed.startsWith("<svg")).toBe(true);
    expect(themed).toContain('width="504"');
    expect(themed).toContain('height="288"');
    expect(themed).toContain("<title>Scatter plot of speed vs distance</title>");
    expect(themed).toContain(Chart.stylesheet);
    expect(themed).toContain('stroke="#e6ebe6"');
    expect(themed).toContain('fill="#0f2a23"');
    expect(themed).toContain('fill="#009172"');
    expect(themed).not.toContain("stroke: #E6EBE6");
    expect(themed).not.toContain("fill: #0F2A23");
  });

  it("renders relation snapshots and HTML fallback tables", () => {
    const species = Buffer.from('["NaN","Adelie",null,"Gentoo"]');
    const mass = Buffer.from(new Float64Array([Number.NaN, 3700, 0, 5000.5]).buffer);
    // R's NA is the NaN whose low word is 1954.
    mass.writeUInt32LE(1954, 16);
    mass.writeUInt32LE(0x7f_f0_00_00, 20);
    const year = Buffer.from(new Int32Array([2007, 2008, 2009, -(2 ** 31)]).buffer);
    const built = Media.relation(
      {
        rows: 4,
        path: "unused",
        columns: [
          { name: "species", kind: "json", bytes: species.length, numeric: false },
          { name: "mass_g", kind: "double", bytes: mass.length, numeric: true },
          { name: "year", kind: "integer", bytes: year.length, numeric: true },
        ],
      },
      Buffer.concat([species, mass, year]),
    );

    expect(built.output.mimetype).toBe("text/html");
    expect(built.output.data).toContain("Adelie");
    expect(built.output.data).toContain("4 rows × 3 columns");
    expect(built.rows?.columns).toEqual([
      { name: "species", type: "string" },
      { name: "mass_g", type: "number" },
      { name: "year", type: "number" },
    ]);
    expect(
      built.rows && Query.query(built.rows, { kind: "page", offset: 0, limit: 10 }),
    ).toMatchObject({
      rows: [
        ["NaN", "NaN", "2007"],
        ["Adelie", "3700", "2008"],
        [null, null, "2009"],
        ["Gentoo", "5000.5", null],
      ],
    });
  });

  it("draws the first rows of a table too large to page, and says why", () => {
    const n = Buffer.from(new Int32Array([1, 2]).buffer);
    const { output, rows } = Media.relation(
      {
        rows: 2_000_000,
        path: "unused",
        columns: [{ name: "n", kind: "integer", bytes: n.length, numeric: true }],
      },
      n,
    );

    expect(rows).toBeUndefined();
    expect(output.data).toContain("2,000,000 rows × 1 column, showing the first 50");
    expect(output.data).toContain("The table has more than 1,000,000 rows, so");
  });
});
