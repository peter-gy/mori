import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { notebookFile, open, result } from "./host.ts";

/** Opens one notebook of `cells`, starts it, runs every cell, and returns the state. */
async function ran(cells: Readonly<Record<string, string>>) {
  const s = await open({ "cells.lua": notebookFile(cells) });

  try {
    const notebook = await s.notebook("cells.lua");

    await notebook.start();
    await notebook.run(...Object.keys(cells));

    return await notebook.state();
  } finally {
    await s.close();
  }
}

describe("outputs", () => {
  it("shows a trailing expression, a final call's value, or a returned value", async () => {
    const state = await ran({
      base: "local base = 40",
      expression: "base + 2",
      call: "string.format('%d%%', base)",
      returned: "if base > 10 then end\nreturn 'large'",
      silent: "local quiet = base",
    });

    expect(result(state, "expression").output).toEqual({
      mimetype: "text/plain",
      data: "42",
    });
    expect(result(state, "call").output?.data).toBe("40%");
    expect(result(state, "returned").output?.data).toBe("large");
    expect(result(state, "silent").output).toBeNull();
  });

  it("shows tables as JSON and marks Markdown and HTML", async () => {
    const state = await ran({
      json: "return { 1, 2.5, { name = 'x' } }",
      md: "mori.md('# Title')",
      html: "mori.html('<b>bold</b>')",
    });

    expect(result(state, "json").output).toEqual({
      mimetype: "application/json",
      data: '[1,2.5,{"name":"x"}]',
    });
    expect(result(state, "md").output).toEqual({
      mimetype: "text/markdown",
      data: "# Title",
    });
    expect(result(state, "html").output?.mimetype).toBe("text/html");
  });

  it("binds each defined name with its type and a preview", async () => {
    const state = await ran({
      values:
        "local count, ratio, label = 3, 0.5, 'north'\nlocal point = { x = 1, y = 2 }\nfunction area(r) return r * r end",
    });

    expect(
      result(state, "values").variables.map(({ name, type, preview }) => ({
        name,
        type,
        preview,
      })),
    ).toEqual([
      { name: "count", type: "integer", preview: "3" },
      { name: "ratio", type: "float", preview: "0.5" },
      { name: "label", type: "string", preview: '"north"' },
      { name: "point", type: "table", preview: "{x = 1, y = 2}" },
      { name: "area", type: "function", preview: "function" },
    ]);
  });

  it("writes print and io.write to the console of the execution", async () => {
    const state = await ran({ talk: "print('a', 1)\nio.write('b', 2.5)" });

    expect(result(state, "talk").console).toBe("a\t1\nb2.5");
  });

  it("fails with the error's message, its line, and the cell frames", async () => {
    const state = await ran({
      helper: "function explode(n)\n  error('too far: ' .. n)\nend",
      caller: "local x = 1\nexplode(x + 1)",
    });

    expect(result(state, "caller").outcome).toMatchObject({
      kind: "failed",
      error: {
        kind: "exception",
        source: "lua",
        message: "too far: 2",
        range: { start: { line: 1 } },
        traceback: {
          data: "LuaError: too far: 2\n    at helper, line 2 in explode\n    at caller, line 2",
        },
      },
    });
  });

  it("shows a list of records as a relation the table viewer pages", async () => {
    const s = await open({
      "rows.lua": notebookFile({
        rows: [
          "local rows = {}",
          "for i = 1, 120 do rows[i] = { id = i, square = i * i, even = i % 2 == 0 } end",
          "mori.records(rows, { 'id', 'square', 'even' })",
        ].join("\n"),
      }),
    });

    try {
      const notebook = await s.notebook("rows.lua");

      await notebook.start();
      await notebook.run("rows");
      const state = await notebook.state();
      const execution = result(state, "rows").execution!.id;

      expect(result(state, "rows").output?.data).toContain("120 rows × 3 columns");
      const page = await Effect.runPromise(
        s.host.queryRelation(
          Protocol.Schemas.NotebookId.make(notebook.id),
          execution,
          execution,
          {
            kind: "page",
            offset: 0,
            limit: 2,
            sort: [{ column: 1, direction: "desc" }],
          },
        ),
      );

      expect(page).toMatchObject({
        kind: "page",
        total: 120,
        rows: [
          ["120", "14400", "true"],
          ["119", "14161", "false"],
        ],
      });
    } finally {
      await s.close();
    }
  });
});

describe("drawing", () => {
  it("renders a canvas as labelled SVG with shapes, text, and axes", async () => {
    const state = await ran({
      plot: [
        "local c = draw.canvas(320, 200, { title = 'Squares', description = 'x against x²' })",
        "local x, y = draw.scale(0, 10, 40, 300), draw.scale(0, 100, 170, 20)",
        "c:axes(x, y, { x = 'x', y = 'x²', grid = true })",
        "local points = {}",
        "for i = 0, 10 do points[#points + 1] = { x(i), y(i * i) } end",
        "c:path(points, { stroke = draw.palette[1], width = 2 })",
        "c:circle(x(5), y(25), 4):text(10, 14, 'a < b')",
        "c",
      ].join("\n"),
    });
    const svg = result(state, "plot").output;

    expect(svg?.mimetype).toBe("image/svg+xml");
    expect(svg?.data).toMatch(/^<svg [^>]*viewBox="0 0 320 200"/);
    expect(svg?.data).toContain("<title>Squares</title><desc>x against x²</desc>");
    expect(svg?.data).toContain('<polyline points="40,170 66,168.5 92,164');
    expect(svg?.data).toContain(">a &lt; b</text>");
    expect(svg?.data).toContain(">100</text>");
  });

  it("plays the frames a canvas starts after its background", async () => {
    const state = await ran({
      orbit: [
        "local c = draw.canvas(100, 100, { fps = 20 })",
        "c:rect(0, 90, 100, 10)",
        "for t = 1, 40 do",
        "  c:frame()",
        "  c:circle(50 + 30 * math.cos(t / 6), 50 + 30 * math.sin(t / 6), 5)",
        "end",
        "c",
      ].join("\n"),
    });
    const svg = result(state, "orbit").output?.data ?? "";

    expect(svg).toContain(".strip{animation:play 2.0000s steps(40) infinite}");
    expect(svg).toContain("translateX(-4000px)");
    expect(svg.match(/clip-path="url\(#frame\)"/g)).toHaveLength(40);
    expect(svg.indexOf('<rect x="0" y="90"')).toBeLessThan(
      svg.indexOf('<g class="strip">'),
    );
  });

  it("draws pixels as an embedded PNG", async () => {
    const state = await ran({
      field: [
        "local c = draw.canvas(64, 32)",
        "c:pixels(0, 0, 64, 32, 8, 4, function(col, row)",
        "  if row == 1 then return '#ff0000' end",
        "  if row == 2 then return 0, 128, 255 end",
        "  return (col - 1) / 7",
        "end)",
        "c",
      ].join("\n"),
    });
    const svg = result(state, "field").output?.data ?? "";
    const encoded = /href="data:image\/png;base64,([^"]+)"/.exec(svg)?.[1] ?? "";
    const png = Buffer.from(encoded, "base64");

    expect(svg).toContain('style="image-rendering:pixelated"');
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(8);
    expect(png.readUInt32BE(20)).toBe(4);
  });

  it("refuses a pixel color it cannot read", async () => {
    const state = await ran({
      bad: "local c = draw.canvas(4, 4)\nc:pixels(0, 0, 4, 4, 2, 2, function() return 'red' end)",
    });

    expect(result(state, "bad").outcome).toMatchObject({
      kind: "failed",
      error: { message: expect.stringContaining("#rrggbb") },
    });
  });
});
