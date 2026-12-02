import { expect, it } from "@effect/vitest";
import * as Protocol from "@mori/core/Protocol";
import { Format } from "../src/index.ts";

const text = [
  '-- @app {"width":"medium"}',
  "",
  "-- @cell growth",
  "local growth = 0.08",
  "",
  '-- @cell {"hide_code":true}',
  'mori.md("# Title")',
  "",
  '-- @cell chart {"column":1,"disabled":true}',
  "draw.canvas(10, 10)",
  "",
  "",
  "-- @cell",
  "",
  "",
].join("\n");

it("reads cells, names, settings, and app config", () => {
  expect(Format.parse(text)).toEqual({
    appConfig: { width: "medium" },
    cells: [
      { id: "growth", name: "growth", code: "local growth = 0.08", config: {} },
      {
        id: "cell-2",
        name: "_",
        code: 'mori.md("# Title")',
        config: { hide_code: true },
      },
      {
        id: "chart",
        name: "chart",
        code: "draw.canvas(10, 10)\n",
        config: { column: 1, disabled: true },
      },
      { id: "cell-4", name: "_", code: "", config: {} },
    ],
  });
});

it("writes a file that reads back to the same text", () => {
  expect(Format.format(Format.parse(text))).toBe(text);
});

it("escapes a code line that looks like a marker and reads it back unescaped", () => {
  const cells = [
    {
      id: Protocol.Schemas.CellId.make("doc"),
      name: "doc",
      code: "local doc = [[\n-- @cell inner\n-- \\@cell {}\n]]",
      config: {},
    },
  ];
  const written = Format.format({ appConfig: {}, cells });

  expect(written).toBe(
    "-- @cell doc\nlocal doc = [[\n-- \\@cell inner\n-- \\\\@cell {}\n]]\n",
  );
  expect(Format.parse(written).cells).toEqual(cells);
});

it("writes a notebook without cells as its app line", () => {
  expect(Format.format({ appConfig: {}, cells: [] })).toBe("-- @app {}\n\n");
  expect(Format.parse("-- @app {}\n\n").cells).toEqual([]);
});
