import { expect, it } from "@effect/vitest";
import * as CellFile from "../src/CellFile.ts";
import * as Protocol from "../src/Protocol.ts";

const Format = CellFile.make("//");

const text = [
  '// @app {"width":"medium"}',
  "",
  "// @cell growth",
  "const growth = 0.08;",
  "",
  '// @cell {"hide_code":true}',
  "md`# Title`",
  "",
  '// @cell chart {"column":1,"disabled":true}',
  "chart.line(rows, { x, y });",
  "",
  "",
  "// @cell",
  "",
  "",
].join("\n");

it("reads cells, names, settings, and app config", () => {
  expect(Format.decode(text)).toEqual({
    appConfig: { width: "medium" },
    cells: [
      { id: "growth", name: "growth", code: "const growth = 0.08;", config: {} },
      { id: "cell-2", name: "_", code: "md`# Title`", config: { hide_code: true } },
      {
        id: "chart",
        name: "chart",
        code: "chart.line(rows, { x, y });\n",
        config: { column: 1, disabled: true },
      },
      { id: "cell-4", name: "_", code: "", config: {} },
    ],
  });
});

it("writes a file that reads back to the same text", () => {
  expect(Format.encode(Format.decode(text))).toBe(text);
});

it("reads a file without markers as one cell and numbers repeated names", () => {
  expect(Format.decode("\nconst a = 1;\n").cells).toEqual([
    { id: "cell-1", name: "_", code: "\nconst a = 1;", config: {} },
  ]);
  expect(
    Format.decode("// @cell a\n1\n\n// @cell a\n2\n").cells.map((cell) => cell.id),
  ).toEqual(["a", "cell-2"]);
});

it("writes names that are not single words as anonymous cells", () => {
  expect(
    Format.encode({
      appConfig: {},
      cells: [
        {
          id: Protocol.Schemas.CellId.make("x"),
          name: "two words",
          code: "1",
          config: { hide_code: false },
        },
      ],
    }),
  ).toBe("// @cell\n1\n");
});

it("rejects settings that are not cell settings", () => {
  expect(() => Format.decode('// @cell a {"disabled":"yes"}\n1\n')).toThrow();
});

it("escapes code lines that look like markers so a cell reads back whole", () => {
  const cells = [
    {
      id: Protocol.Schemas.CellId.make("doc"),
      name: "doc",
      code: "const doc = `\n// @cell inner\n// \\@cell {}\n// \\\\@cell\n`;",
      config: {},
    },
  ];
  const written = Format.encode({ appConfig: {}, cells });

  expect(written).toBe(
    "// @cell doc\nconst doc = `\n// \\@cell inner\n// \\\\@cell {}\n// \\\\\\@cell\n`;\n",
  );
  expect(Format.decode(written).cells).toEqual(cells);
});

it("writes a notebook without cells as an app marker", () => {
  const written = Format.encode({ appConfig: {}, cells: [] });

  expect(written).toBe("// @app {}\n\n");
  expect(Format.decode(written)).toEqual({ appConfig: {}, cells: [] });
});
