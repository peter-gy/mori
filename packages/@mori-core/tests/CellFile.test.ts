import { expect, it } from "@effect/vitest";
import * as CellFile from "../src/CellFile.ts";
import * as Protocol from "../src/Protocol.ts";

const format = CellFile.make("//");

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
  expect(format.decode(text)).toEqual({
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
  expect(format.encode(format.decode(text))).toBe(text);
});

it("reads a file without markers as one cell and numbers repeated names", () => {
  expect(format.decode("\nconst a = 1;\n").cells).toEqual([
    { id: "cell-1", name: "_", code: "\nconst a = 1;", config: {} },
  ]);
  expect(
    format.decode("// @cell a\n1\n\n// @cell a\n2\n").cells.map((cell) => cell.id),
  ).toEqual(["a", "cell-2"]);
});

it("writes names that are not single words as anonymous cells", () => {
  expect(
    format.encode({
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
  expect(() => format.decode('// @cell a {"disabled":"yes"}\n1\n')).toThrow();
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
  const written = format.encode({ appConfig: {}, cells });

  expect(written).toBe(
    "// @cell doc\nconst doc = `\n// \\@cell inner\n// \\\\@cell {}\n// \\\\\\@cell\n`;\n",
  );
  expect(format.decode(written).cells).toEqual(cells);
});

it("writes a notebook without cells as an app marker", () => {
  const written = format.encode({ appConfig: {}, cells: [] });

  expect(written).toBe("// @app {}\n\n");
  expect(format.decode(written)).toEqual({ appConfig: {}, cells: [] });
});

it("marks cells with the comment syntax of the language", () => {
  const lua = CellFile.make("--");
  const cells = [
    {
      id: Protocol.Schemas.CellId.make("doc"),
      name: "doc",
      code: "local doc = [[\n-- @cell inner\n-- \\@cell {}\n]]",
      config: {},
    },
  ];
  const written = lua.encode({ appConfig: {}, cells });

  expect(written).toBe(
    "-- @cell doc\nlocal doc = [[\n-- \\@cell inner\n-- \\\\@cell {}\n]]\n",
  );
  expect(lua.decode(written).cells).toEqual(cells);
  expect(lua.isDocument(written)).toBe(true);
  expect(format.isDocument(written)).toBe(false);
  expect(lua.encode({ appConfig: {}, cells: [] })).toBe("-- @app {}\n\n");
});

it("reads the marker lines of a hash comment syntax", () => {
  const r = CellFile.make("#");
  const text =
    '# @app {"width":"medium"}\n\n# @cell setup\nlibrary(ggplot2)\n\n# @cell\nsummary(fit)\n';

  expect(r.decode(text)).toEqual({
    appConfig: { width: "medium" },
    cells: [
      { id: "setup", name: "setup", code: "library(ggplot2)", config: {} },
      { id: "cell-2", name: "_", code: "summary(fit)", config: {} },
    ],
  });
  expect(r.encode(r.decode(text))).toBe(text);
  expect(r.isDocument("# regular comment")).toBe(false);
});

it("keeps app config and settings that hold a line separator", () => {
  const appConfig = { "mori.guide": "first\u2028second\u2029third" };
  const cells = [
    { id: Protocol.Schemas.CellId.make("a"), name: "a", code: "1", config: {} },
  ];

  expect(format.decode(format.encode({ appConfig, cells }))).toEqual({
    appConfig,
    cells,
  });
});

it("reads a file that starts with a byte order mark", () => {
  const marked = "\uFEFF// @cell a\r\n1\r\n";

  expect(format.isDocument(marked)).toBe(true);
  expect(format.decode(marked)).toEqual(format.decode("// @cell a\n1\n"));
});

it("reads back every cell of a few lines", () => {
  const lines = [
    "",
    "x",
    "// @cell",
    String.raw`// \@cell a`,
    "// @app {}",
    "// @cell {",
  ];
  const codes = lines.flatMap((a) => [
    a,
    ...lines.flatMap((b) => [`${a}\n${b}`, ...lines.map((c) => `${a}\n${b}\n${c}`)]),
  ]);
  const lost = codes.filter((code) => {
    const written = format.encode({
      appConfig: {},
      cells: [code, "next"].map((text, index) => ({
        id: Protocol.Schemas.CellId.make(`c${index}`),
        code: text,
      })),
    });

    return (
      JSON.stringify(format.decode(written).cells.map((cell) => cell.code)) !==
      JSON.stringify([code, "next"])
    );
  });

  expect(lost).toEqual([]);
});
