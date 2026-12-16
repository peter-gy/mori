import { expect, it } from "@effect/vitest";
import * as Analysis from "../src/Analysis.ts";
import { cellFile, open } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

const analyzed = async (cells: Readonly<Record<string, string>>) => {
  const s = await open(implementation, { "graph.js": notebookFile(cells) });

  try {
    const notebook = await s.notebook("graph.js");
    const state = await notebook.state();

    if (state.analysis === undefined) {
      throw new Error("No analysis published");
    }

    return state.analysis.cells;
  } finally {
    await s.close();
  }
};

it("reads definitions and the free names other cells define", async () => {
  const cells = await analyzed({
    rate: "const rate = 0.1;\nconst _scratch = 2;",
    years: "let years = 5;",
    grow: [
      "function grow(value, rate = 0) {",
      "  const local = value * (1 + rate);",
      "  return local;",
      "}",
      "const { total, ...rest } = { total: grow(100, rate) * years, other: 1 };",
      "for (const years of [1]) years;",
      "label = `x ${Math.max(total, unknownGlobal)}`;",
    ].join("\n"),
    report: "const _rate = rate;\nconsole.log(label, total, rest.other, _scratch);",
  });

  expect(cells.rate).toEqual({
    defs: ["rate"],
    refs: [],
    parents: [],
    diagnostics: [],
  });
  expect(cells.grow).toMatchObject({
    defs: ["grow", "total", "rest", "label"],
    refs: ["rate", "years", "unknownGlobal"],
    parents: ["rate", "years"],
  });
  expect(cells.report).toMatchObject({
    defs: [],
    refs: ["rate", "label", "total", "rest"],
    parents: ["rate", "grow"],
  });
});

it("reports competing definitions on every definer at its definition", async () => {
  const cells = await analyzed({
    a: "const shared = 1;",
    b: "let x;\nshared = 2;",
    c: "shared",
  });

  expect(cells.a?.diagnostics).toEqual([
    {
      source: "js",
      kind: "multiple-definitions",
      severity: "error",
      message: "Multiple cells define shared",
      range: { start: { line: 0, character: 6 }, end: { line: 0, character: 12 } },
      related: [
        {
          cell_id: "a",
          range: { start: { line: 0, character: 6 }, end: { line: 0, character: 12 } },
          message: "Defines shared",
        },
        {
          cell_id: "b",
          range: { start: { line: 1, character: 0 }, end: { line: 1, character: 6 } },
          message: "Defines shared",
        },
      ],
    },
  ]);
  expect(cells.b?.diagnostics[0]?.range?.start).toEqual({ line: 1, character: 0 });
  expect(cells.c?.parents).toEqual(["a", "b"]);
});

it("reports cycles on every cell in them and syntax errors where they occur", async () => {
  const cells = await analyzed({
    first: "const first = second + 1;",
    second: "const second = first + 1;",
    broken: "const ok = 1;\nconst = 2;",
  });

  for (const id of ["first", "second"]) {
    expect(cells[id]?.diagnostics).toMatchObject([
      {
        kind: "cycle-dependencies",
        severity: "error",
        related: [
          { cell_id: "first", message: "Depends on second through second" },
          { cell_id: "second", message: "Depends on first through first" },
        ],
      },
    ]);
  }

  expect(cells.broken).toMatchObject({
    defs: [],
    diagnostics: [
      {
        kind: "syntax-error",
        severity: "error",
        range: { start: { line: 1, character: 6 }, end: { line: 1, character: 7 } },
      },
    ],
  });
});

it("fails a cell with an analysis error instead of running it", async () => {
  const s = await open(implementation, {
    "conflict.js": notebookFile({ a: "const x = 1;", b: "const x = 2;" }),
  });

  try {
    const notebook = await s.notebook("conflict.js");

    await notebook.start();
    const run = await notebook.run("a");
    const state = await notebook.state();

    expect(run.state).toMatchObject({ outcome: { kind: "failed" } });
    expect(state.executions[0]?.state).toMatchObject({
      outcome: { kind: "failed", error: { kind: "multiple-definitions", name: null } },
    });
    expect(state.variables).toEqual([]);
  } finally {
    await s.close();
  }
});

it("describes each literal of a cell that only assigns literals", () => {
  expect(
    Analysis.describe(
      "// Contacts per day.\nconst beta = 0.32, label = 'flu';\nready = true;",
    ),
  ).toEqual({
    language: "javascript",
    manual: false,
    parameters: [
      {
        name: "beta",
        range: { start: { line: 1, character: 13 }, end: { line: 1, character: 17 } },
        literal: { kind: "number", value: 0.32, integer: false },
      },
      {
        name: "label",
        range: { start: { line: 1, character: 27 }, end: { line: 1, character: 32 } },
        literal: { kind: "text", value: "flu", quote: "'" },
      },
      {
        name: "ready",
        range: { start: { line: 2, character: 8 }, end: { line: 2, character: 12 } },
        literal: { kind: "boolean", value: true, spelling: ["false", "true"] },
      },
    ],
    sql: null,
  });
  expect(
    Analysis.describe("const population = -100_000;").parameters[0]?.literal,
  ).toEqual({ kind: "number", value: -100_000, integer: true });
});

it("describes no parameters for computed values and live values", () => {
  expect(Analysis.describe("const total = price * 2;").parameters).toEqual([]);
  expect(
    Analysis.describe("const g = mori.live(9.8, { min: 0, max: 20, step: 0.1 });")
      .parameters,
  ).toEqual([]);
});
