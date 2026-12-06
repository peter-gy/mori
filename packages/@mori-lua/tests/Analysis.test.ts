import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "@effect/vitest";
import { Analysis } from "../src/index.ts";

const graph = (cells: Readonly<Record<string, string>>) =>
  Analysis.analyze(
    Document.make({
      notebookId: Protocol.Schemas.NotebookId.make("n1"),
      cells: Object.entries(cells).map(([id, code]) => ({
        id: Protocol.Schemas.CellId.make(id),
        code,
      })),
    }),
  ).cells;

describe("cell analysis", () => {
  it("defines top-level locals and globals and refers to the free names it reads", () => {
    const cell = Analysis.parseCell(
      [
        "local width, height = 4, size",
        "area = width * height",
        "local function grow(by) return area * by + scale end",
        "do local hidden = 1 end",
        "local _private = 2",
        "for i = 1, count do total = (total or 0) + i end",
      ].join("\n"),
    );

    expect(cell.defs).toEqual(["width", "height", "area", "grow", "total"]);
    expect([...cell.reads].sort()).toEqual(["count", "scale", "size"]);
    expect(cell.error).toBeNull();
  });

  it("leaves Lua's globals and the notebook helpers out of a cell's references", () => {
    expect(
      graph({ a: "local n = math.floor(#string.rep('x', 3)) print(n, draw, mori)" }).a,
    ).toMatchObject({ refs: [], parents: [] });
  });

  it("refers to a global another cell defines even when Lua also provides it", () => {
    expect(
      graph({ shadow: "print = 1", reader: "local p = print" }).reader,
    ).toMatchObject({ refs: ["print"], parents: ["shadow"] });
  });

  it("refuses a function that assigns a global the cell does not define", () => {
    expect(
      Analysis.parseCell("function bump() count = count + 1 end").error,
    ).toMatchObject({
      kind: "undeclared-assignment",
      range: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } },
    });
    expect(
      Analysis.parseCell("count = 0\nfunction bump() count = count + 1 end").error,
    ).toBeNull();
  });

  it("reports a syntax error at its position", () => {
    expect(Analysis.parseCell("local x = 1\nlocal y = = 2").error).toMatchObject({
      source: "lua",
      kind: "syntax-error",
      range: { start: { line: 1, character: 10 } },
    });
  });

  it("reads Lua 5.4 attributes on locals", () => {
    const cell = Analysis.parseCell(
      "local limit <const> = 10\nlocal twice = limit * 2",
    );

    expect(cell.defs).toEqual(["limit", "twice"]);
    expect(cell.error).toBeNull();
  });

  it("takes a trailing expression, a final call, or a return as the output", () => {
    expect(Analysis.parseCell("local a = 1\na + 1").ending).toMatchObject({
      values: "a + 1",
    });
    expect(Analysis.parseCell("local c = 2\nc").ending).toMatchObject({ values: "c" });
    expect(Analysis.parseCell("print('hi')").ending).toMatchObject({
      values: "print('hi')",
    });
    expect(Analysis.parseCell("return 1, 2").ending).toMatchObject({ values: "1, 2" });
    expect(Analysis.parseCell("local d = 1").ending).toBeNull();
  });

  it("reads import, export, and live forms", () => {
    expect(Analysis.parseCell('local plan = mori.load("sha256-1.json")').form).toEqual({
      kind: "load",
      name: "plan",
      handle: "sha256-1.json",
    });
    expect(Analysis.parseCell("mori.export(plan)").form).toEqual({
      kind: "export",
      name: "plan",
    });
    expect(
      Analysis.parseCell("local g = mori.live(9.8, { min = 0, max = 20, step = 0.1 })")
        .form,
    ).toEqual({
      kind: "live",
      name: "g",
      value: 9.8,
      control: { kind: "number", min: 0, max: 20, step: 0.1 },
      float: true,
      problem: null,
    });
    expect(
      Analysis.parseCell("local n = mori.live(10.0, { min = 0, max = 20, step = 1 })")
        .form,
    ).toMatchObject({ value: 10, float: true });
    expect(
      Analysis.parseCell("local n = mori.live(10, { min = 0, max = 20, step = 1 })")
        .form,
    ).toMatchObject({ value: 10, float: false });
    expect(Analysis.parseCell('local mode = mori.live("fast")').form).toMatchObject({
      control: { kind: "text" },
      problem: null,
    });
    expect(Analysis.parseCell("local speed = mori.live(3)").form).toMatchObject({
      problem: expect.stringContaining("min"),
    });
  });

  it("refuses imports and exports on a host without a spool", () => {
    expect(graph({ a: "mori.export(x)" }).a?.diagnostics).toEqual([
      expect.objectContaining({ kind: "spool-unavailable" }),
    ]);
  });

  it("reports names two cells define and cells that read each other", () => {
    const cells = graph({
      one: "local x = 1",
      two: "local x = 2",
      a: "local a = b",
      b: "local b = a",
    });

    expect(cells.one?.diagnostics.map((item) => item.kind)).toEqual([
      "multiple-definitions",
    ]);
    expect(cells.a?.diagnostics.map((item) => item.kind)).toEqual([
      "cycle-dependencies",
    ]);
    expect(cells.b?.parents).toEqual(["a"]);
  });
});

describe("cell syntax", () => {
  it("declares each literal of a cell that only assigns literals", () => {
    expect(
      Analysis.describe(
        "local floor = 160\nlocal label, on = 'shaft', true\nrate = -0.5",
      ),
    ).toEqual({
      language: "lua",
      manual: false,
      sql: null,
      parameters: [
        {
          name: "floor",
          range: { start: { line: 0, character: 14 }, end: { line: 0, character: 17 } },
          literal: { kind: "number", value: 160, integer: true },
        },
        {
          name: "label",
          range: { start: { line: 1, character: 18 }, end: { line: 1, character: 25 } },
          literal: { kind: "text", value: "shaft", quote: "'" },
        },
        {
          name: "on",
          range: { start: { line: 1, character: 27 }, end: { line: 1, character: 31 } },
          literal: { kind: "boolean", value: true, spelling: ["false", "true"] },
        },
        {
          name: "rate",
          range: { start: { line: 2, character: 7 }, end: { line: 2, character: 11 } },
          literal: { kind: "number", value: -0.5, integer: false },
        },
      ],
    });
  });

  it("declares nothing for a cell that also computes", () => {
    expect(Analysis.describe("local a = 1\nlocal b = a + 1").parameters).toEqual([]);
    expect(
      Analysis.describe("local g = mori.live(1, {min=0,max=2,step=1})").parameters,
    ).toEqual([]);
  });
});

describe("Lua strings", () => {
  it("decodes the escapes of a quoted literal and the body of a long string", () => {
    expect(Analysis.stringValue(String.raw`"a\tb\"c\65\x42\u{2603}"`)).toBe(
      'a\tb"cAB☃',
    );
    expect(Analysis.stringValue("[==[\nline]]\n]==]")).toBe("line]]\n");
    expect(Analysis.quote('say "hi"\n\u0001')).toBe(String.raw`"say \"hi\"\n\001"`);
  });
});
