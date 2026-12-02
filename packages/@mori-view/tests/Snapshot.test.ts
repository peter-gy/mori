import { Schema } from "effect";
import { Schemas } from "@mori/protocol/Schemas";
import { describe, expect, it } from "@effect/vitest";
import * as Snapshot from "../src/Snapshot.ts";
import { bound, cell, ran, state } from "./fixtures.ts";

const growth = cell("growth", "growth = 0.08");
const forecast = cell("forecast", "forecast = [growth * month for month in range(12)]");
const summary = cell("summary", "summary = max(forecast)");

const graph = {
  growth: { defs: ["growth"], refs: [] },
  forecast: { defs: ["forecast"], refs: ["growth"] },
  summary: { defs: ["summary"], refs: ["forecast"] },
};

const settled = state({
  cells: [growth, forecast, summary],
  graph,
  executions: [
    ran("e1", growth),
    ran("e2", forecast, { growth: { execution_id: "e1", update: 0 } }),
    ran("e3", summary, { forecast: { execution_id: "e2", update: 0 } }),
  ],
  variables: [bound("growth", "e1"), bound("forecast", "e2"), bound("summary", "e3")],
});

const prompt = (id: string, execution: string) =>
  Schema.decodeUnknownSync(Schemas.Input)({
    id,
    execution_id: execution,
    seq: 0,
    status: "pending",
    prompt: "Enter a value",
    password: true,
  });

describe("Snapshot.fromState", () => {
  it("places cells in document order with their dependencies and current results", () => {
    const snapshot = Snapshot.fromState(settled);

    expect(snapshot.cells.map((item) => [item.label, item.layer, item.status])).toEqual(
      [
        ["growth", 0, "current"],
        ["forecast", 1, "current"],
        ["summary", 2, "current"],
      ],
    );
    expect(snapshot.cells[1]?.parents).toEqual(["growth"]);
    expect(snapshot.edges.map((edge) => [edge.from, edge.to, edge.names])).toEqual([
      ["growth", "forecast", ["growth"]],
      ["forecast", "summary", ["forecast"]],
    ]);
  });

  it("keeps live bindings and scratch prompts when the cell source is withheld", () => {
    const runtime = Schema.decodeUnknownSync(Schemas.Runtime)({
      id: "rt1",
      notebook_id: "n1",
      marimo_version: null,
      created_at: "2026-11-27T12:00:01.000Z",
      state: { status: "ready" },
    });
    const before = ran("previous", growth);
    const scratch = Schema.decodeUnknownSync(Schemas.Execution)({
      ...before,
      id: "scratch",
      cell_id: null,
      state: { status: "running", started_at: before.created_at },
    });
    const snapshot = Snapshot.fromState({
      ...state({
        cells: [{ ...growth, code: null }],
        graph,
        executions: [before, scratch],
        inputs: [prompt("old", before.id), prompt("new", scratch.id)],
      }),
      runtime,
      bindings: new Map([
        [
          "level",
          {
            id: "level",
            runtime_id: runtime.id,
            revision: 2,
            control: { kind: "boolean" },
            value: true,
          },
        ],
      ]),
    });

    expect(snapshot.cells[0]?.parameters).toEqual([]);
    expect(snapshot.bindings).toMatchObject([
      { id: "level", revision: 2, value: true },
    ]);
    expect(snapshot.prompts).toMatchObject([
      { cell: null, input: { id: "new", password: true } },
    ]);
  });

  it("marks every dependent of an edited cell outdated, naming the edit", () => {
    const edited = cell("growth", "growth = 0.09");
    const snapshot = Snapshot.fromState({
      ...settled,
      cells: new Map([...settled.cells, ["growth", edited]]),
    });

    expect(snapshot.cells.map((item) => [item.id, item.status, item.reason])).toEqual([
      ["growth", "outdated", "edited"],
      ["forecast", "outdated", "edited"],
      ["summary", "outdated", "edited"],
    ]);
    expect(snapshot.cells[2]?.detail).toContain("forecast comes from cell forecast");
    expect(Snapshot.stale(snapshot).map((item) => item.id)).toEqual([
      "growth",
      "forecast",
      "summary",
    ]);
  });

  it("updates a live projection when bindings and the document arrive independently", () => {
    const project = Snapshot.projector();
    expect(project(settled).cells[2]?.status).toBe("current");
    const changed = bound("growth", "e1", 1);
    const variables = new Map(settled.variables).set(changed.id, changed);
    const updated = project({ ...settled, variables });
    expect(updated.cells[2]?.reason).toBe("updated");
    expect(updated.variables.find((item) => item.name === "growth")?.update).toBe(1);

    const document = Schema.decodeUnknownSync(Schemas.Document)({
      ...settled.document,
      order: ["summary", "forecast", "growth"],
      etag: "next",
    });
    const reordered = project({ ...settled, document });
    expect(reordered.cells.map((item) => item.id)).toEqual([
      "summary",
      "forecast",
      "growth",
    ]);
    expect(reordered.edges).toEqual([]);
    expect(reordered.cells[0]?.status).toBe("current");
    expect(project(settled).edges).toHaveLength(2);
  });

  it("shows the host's retained output while its successor runs, even when the clock regresses", () => {
    const previous = ran("previous", growth, {});
    const successor = ran("next", growth, {}, "2026-11-27T11:59:00.000Z");
    const running = Schema.decodeUnknownSync(Schemas.Execution)({
      ...successor,
      state: { status: "running", started_at: successor.created_at },
    });
    const superseded = Schema.decodeUnknownSync(Schemas.Execution)({
      ...successor,
      state: {
        ...successor.state,
        outcome: {
          kind: "skipped",
          reason: "superseded",
          message: "The queued source changed",
          related: [],
        },
      },
    });
    const output = Schema.decodeUnknownSync(Schemas.Output)({
      id: "price",
      execution_id: previous.id,
      media: { mimetype: "text/plain", data: "120" },
    });
    const outputs = new Map([[output.id, output]]);
    const projected = (executions: ReadonlyArray<typeof previous>, records = outputs) =>
      Snapshot.fromState({
        ...state({ cells: [growth], graph: {}, executions }),
        outputs: records,
      }).cells[0];
    expect(projected([running, previous])).toMatchObject({
      execution: "next",
      status: "running",
      output: { data: "120" },
    });
    const clear = Schema.decodeUnknownSync(Schemas.Output)({
      id: "new-display",
      execution_id: running.id,
      media: null,
    });
    expect(
      projected([previous, running], new Map(outputs).set(clear.id, clear)),
    ).toMatchObject({
      execution: "next",
      status: "running",
      output: null,
    });
    expect(projected([previous, superseded])).toMatchObject({
      execution: "previous",
      output: { data: "120" },
    });
    expect(projected([previous, successor])).toMatchObject({
      execution: "next",
      output: null,
    });
    expect(projected([running], new Map())).toMatchObject({
      execution: "next",
      output: null,
    });
  });

  it("finds the cells upstream and downstream of a selection", () => {
    const snapshot = Snapshot.fromState(settled);

    expect([...Snapshot.upstream(snapshot, "summary")]).toEqual(["forecast", "growth"]);
    expect([...Snapshot.downstream(snapshot, "growth")]).toEqual([
      "forecast",
      "summary",
    ]);
  });

  it("labels a cell with collapsed source by name, definitions, or document position", () => {
    const hidden = { hide_code: true };
    const cells = [
      cell("cover", "draw()", "scene", hidden),
      cell("rates", "rate = sample()", "_", hidden),
      cell("annotation", "show(details)", "_", hidden),
      { ...cell("private", ""), code: null },
    ];
    const snapshot = Snapshot.fromState(
      state({ cells, graph: { rates: { defs: ["rate"], refs: [] } } }),
    );
    expect(snapshot.cells.map((item) => item.label)).toEqual([
      "scene",
      "rate",
      "Cell 3",
      "Cell 4",
    ]);
  });

  it("keeps each cell's settings", () => {
    const hidden = cell("hidden", "x = 1", "_", {
      disabled: true,
      hide_code: true,
      column: 2,
    });
    const snapshot = Snapshot.fromState(
      state({ cells: [hidden], graph: { hidden: { defs: ["x"], refs: [] } } }),
    );

    expect(snapshot.cells[0]?.config).toEqual({
      column: 2,
      disabled: true,
      hideCode: true,
      expandOutput: false,
    });
  });

  it("lists the inputs a running cell waits on beside its console, in seq order", () => {
    const ask = cell("ask", 'name = input("Name? ")');
    const running = Schema.decodeUnknownSync(Schemas.Execution)({
      id: "e1",
      run_id: "r1",
      runtime_id: "rt1",
      caused_by_id: null,
      cell_id: "ask",
      code_fingerprint: ask.code_fingerprint,
      created_at: "2026-11-27T12:00:00.000Z",
      state: { status: "running", started_at: "2026-11-27T12:00:00.000Z" },
    });
    const snapshot = Snapshot.fromState(
      state({
        cells: [ask],
        graph: { ask: { defs: ["name"], refs: [] } },
        executions: [running],
        consoles: [
          Schema.decodeUnknownSync(Schemas.Console)({
            id: "c2",
            execution_id: "e1",
            seq: 2,
            content: { kind: "text", stream: "stdout", text: "Hello\n" },
          }),
        ],
        inputs: [
          Schema.decodeUnknownSync(Schemas.Input)({
            id: "i3",
            execution_id: "e1",
            seq: 3,
            prompt: "Password: ",
            password: true,
            status: "pending",
          }),
          Schema.decodeUnknownSync(Schemas.Input)({
            id: "i1",
            execution_id: "e1",
            seq: 1,
            prompt: "Name? ",
            password: false,
            status: "answered",
          }),
        ],
      }),
    );
    const [asked] = snapshot.cells;

    expect(asked?.status).toBe("running");
    expect(
      asked?.inputs.map((input) => [input.seq, input.status, input.password]),
    ).toEqual([
      [1, "answered", false],
      [3, "pending", true],
    ]);
    expect(asked?.console.map((entry) => entry.seq)).toEqual([2]);
  });

  it("labels a Markdown cell by its first line of prose", () => {
    const intro = cell("intro", 'mo.md(r"""\n# Carbon budget\n\nA model.\n""")');
    const snapshot = Snapshot.fromState(
      state({ cells: [intro], graph: { intro: { defs: [], refs: ["mo"] } } }),
    );

    expect(snapshot.cells[0]?.label).toBe("Carbon budget");
  });
});

describe("Snapshot.results and Snapshot.ran", () => {
  it("report the cells whose result changed between two snapshots", () => {
    const before = Snapshot.results(Snapshot.fromState(settled));
    const after = Snapshot.results(
      Snapshot.fromState({
        ...settled,
        executions: new Map([
          ...settled.executions,
          ["e4", ran("e4", growth, {}, "2026-11-27T12:00:05.000Z")],
        ]),
      }),
    );

    expect(Snapshot.ran(before, after)).toEqual(new Map([["growth", "e4"]]));
    expect(Snapshot.ran(after, after)).toEqual(new Map());
  });

  it("treat a cell id that names an Object property as any other id", () => {
    const ids = ["constructor", "__proto__", "toString"];
    const cells = ids.map((id) => cell(id, `${id.replaceAll("_", "")}_ = 1`));
    const done = state({
      cells,
      graph: Object.fromEntries(ids.map((id) => [id, { defs: [], refs: [] }])),
      executions: cells.map((item, index) => ran(`e${index}`, item)),
    });
    const settled = Snapshot.results(Snapshot.fromState(done));

    expect([...settled]).toEqual([
      ["constructor", "e0"],
      ["__proto__", "e1"],
      ["toString", "e2"],
    ]);
    expect(Snapshot.ran(settled, settled)).toEqual(new Map());
    expect([...Snapshot.ran(new Map(), settled).keys()]).toEqual(ids);
  });
});

const numeric = (code: string) => {
  const [parameter] = Snapshot.parameters(code);
  if (parameter === undefined || !("integer" in parameter)) {
    throw new Error("Expected a numeric parameter");
  }
  return parameter;
};

describe("parameters", () => {
  it("reads numeric literals in Python, SQL, and JavaScript cells", () => {
    expect(Snapshot.parameters("start_year = 2026\nhorizon = 40")).toEqual([
      { name: "start_year", value: 2026, literal: "2026", integer: true },
      { name: "horizon", value: 40, literal: "40", integer: true },
    ]);
    expect(Snapshot.parameters("// Contacts per day.\nconst beta = 0.32;")).toEqual([
      { name: "beta", value: 0.32, literal: "0.32", integer: false },
    ]);
    expect(Snapshot.parameters("const population = 100_000;")[0]?.value).toBe(100_000);
  });

  it("reads the body of a cell with an engine marker and keeps the marker", () => {
    expect(Snapshot.parameters("%%sql\nthreshold = 500")).toEqual([
      { name: "threshold", value: 500, literal: "500", integer: true },
    ]);
    expect(Snapshot.withParameter("%%sql\nthreshold = 500", "threshold", 550)).toBe(
      "%%sql\nthreshold = 550",
    );
  });

  it("preserves SQL and JavaScript scalar syntax when editing text, booleans, and null", () => {
    expect(Snapshot.parameters("%%sql\r\nregion = 'A' # sales")).toEqual([
      { name: "region", literal: "'A'", value: "A" },
    ]);
    expect(
      Snapshot.withParameter("%%sql\nregion = 'A' # sales", "region", "O'Brien\nEU"),
    ).toBe("%%sql\nregion = 'O\\'Brien\\nEU' # sales");
    expect(Snapshot.withParameter("%%sql\nlimit = None", "limit", false)).toBe(
      "%%sql\nlimit = False",
    );
    expect(Snapshot.withParameter("%%js\nconst flag = null;", "flag", true)).toBe(
      "%%js\nconst flag = true;",
    );
    expect(Snapshot.withParameter("const rate = 2;", "rate", 3.125)).toBe(
      "const rate = 3.125;",
    );
    expect(Snapshot.withParameter("%%python\nrate = 0.5", "rate", 1)).toBe(
      "%%python\nrate = 1.0",
    );
  });

  it("finds none in a cell with any other statement", () => {
    expect(Snapshot.parameters("growth = 0.08\nprint(growth)")).toEqual([]);
    expect(Snapshot.parameters(null)).toEqual([]);
  });

  it("offers controls for unambiguous names with representable numeric literals", () => {
    expect(Snapshot.parameters("x = 2\nx = 8")).toEqual([]);
    expect(Snapshot.parameters("x = 9007199254740993")).toEqual([]);
    expect(Snapshot.parameters("x = 1e999")).toEqual([]);
  });

  it("rewrites one literal and keeps the rest of the cell", () => {
    expect(
      Snapshot.withParameter(
        "emissions_now = 41.6\nemissions_cut = 0.045",
        "emissions_cut",
        0.0495,
      ),
    ).toBe("emissions_now = 41.6\nemissions_cut = 0.0495");
    expect(
      Snapshot.withParameter("const growth = 0.08;", "growth", 0.088000000001),
    ).toBe("const growth = 0.088000000001;");
  });

  it("steps floats by a tenth and integers by a tenth or one", () => {
    const rate = numeric("growth = 0.08");
    const limit = numeric("limit = 10");
    const year = numeric("start_year = 2026");

    expect(Snapshot.step(rate, 1)).toBeCloseTo(0.088);
    expect(Snapshot.step(limit, -1)).toBe(9);
    expect(Snapshot.step(year, 1)).toBe(2027);
  });

  it("raises a negative value on increase and lowers it on decrease", () => {
    const rate = numeric("rate = -0.2");
    const offset = numeric("offset = -400");

    expect(Snapshot.step(rate, 1)).toBeCloseTo(-0.1818, 4);
    expect(Snapshot.step(rate, -1)).toBeCloseTo(-0.22);
    expect(Snapshot.step(offset, 1)).toBe(-360);
    expect(Snapshot.step(offset, -1)).toBe(-440);
  });

  it("features a rate before other parameters", () => {
    const featured = Snapshot.featured(
      Snapshot.fromState(
        state({
          cells: [
            cell("year", "start_year = 2026"),
            cell("cut", "emissions_now = 41.6\nemissions_cut = 0.045"),
          ],
          graph: {
            year: { defs: ["start_year"], refs: [] },
            cut: { defs: ["emissions_now", "emissions_cut"], refs: [] },
          },
        }),
      ),
    );

    expect(featured?.parameter.name).toBe("emissions_cut");
  });
});
