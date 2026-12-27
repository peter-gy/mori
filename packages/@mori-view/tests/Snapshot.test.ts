import { Schema } from "effect";
import { Schemas } from "@mori/protocol/Schemas";
import { describe, expect, it } from "@effect/vitest";
import * as Syntax from "@mori/protocol/Syntax";
import * as Snapshot from "../src/Snapshot.ts";
import { bound, cell, live, ran, state } from "./fixtures.ts";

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
  runtime: live,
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

const line = (id: string, execution: string, text: string) =>
  Schema.decodeUnknownSync(Schemas.Console)({
    id,
    execution_id: execution,
    seq: 0,
    content: { kind: "text", stream: "stdout", text },
  });

/** `execution`, ended with `settled` instead of succeeding. */
const outcome = (execution: ReturnType<typeof ran>, settled: unknown) =>
  Schema.decodeUnknownSync(Schemas.Execution)({
    ...execution,
    state: { ...execution.state, outcome: settled },
  });

/** A Python syntax record for `cells` that marks the cell `manual` as manual. */
const manualSyntax = (
  cells: ReadonlyArray<ReturnType<typeof cell>>,
  manual: string,
  parameters: (typeof Syntax.Syntax.Encoded)["cells"][string]["parameters"] = [],
) =>
  ({
    notebook_id: "n1",
    document_etag: "doc-1",
    engine: "python",
    language: "python",
    cells: Object.fromEntries(
      cells.map((item) => [
        item.id,
        {
          etag: item.etag,
          engine: "python",
          language: "python",
          parameters: item.id === manual ? parameters : [],
          sql: null,
          manual: item.id === manual,
        },
      ]),
    ),
  }) satisfies typeof Syntax.Syntax.Encoded;

/** An execution skipped because `growth` failed, relating the cells involved. */
const skipped = (id: string) => ({
  kind: "skipped",
  reason: "upstream-failed",
  message: "A cell this one reads from did not complete.",
  related: [
    { cell_id: "growth", range: null, message: "raised ValueError" },
    { cell_id: id, range: null, message: "skipped" },
  ],
});

const literal = (at: number) => ({ kind: "number", value: at, integer: true }) as const;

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
    const runtime = live;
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

  it("leaves the cells a manual cell holds out of Run stale, with their results", () => {
    const edited = cell("growth", "growth = 0.09");
    const snapshot = Snapshot.fromState({
      ...settled,
      cells: new Map([...settled.cells, ["growth", edited]]),
      syntax: Schema.decodeUnknownSync(Syntax.Syntax)(
        manualSyntax([edited, forecast, summary], "forecast"),
      ),
    });

    expect(
      snapshot.cells.map((item) => [item.id, item.status, item.manual, item.waitsFor]),
    ).toEqual([
      ["growth", "outdated", false, null],
      ["forecast", "outdated", true, null],
      ["summary", "outdated", false, "forecast"],
    ]);
    expect(snapshot.cells[2]?.execution).toBe("e3");
    expect(Snapshot.stale(snapshot).map((item) => item.id)).toEqual(["growth"]);
  });

  it("keeps every result of a runtime that ended current, needing a run until it runs again", () => {
    const restarted = Schema.decodeUnknownSync(Schemas.Runtime)({
      ...live,
      id: "rt2",
      state: { status: "ready" },
    });
    const snapshot = Snapshot.fromState({ ...settled, runtime: restarted });

    expect(
      snapshot.cells.map((item) => [
        item.id,
        item.status,
        item.reason,
        item.residency,
        item.needsRun,
      ]),
    ).toEqual([
      ["growth", "current", null, "ended", true],
      ["forecast", "current", null, "ended", true],
      ["summary", "current", null, "ended", true],
    ]);
    expect(Snapshot.stale(snapshot).map((item) => item.id)).toEqual([
      "growth",
      "forecast",
      "summary",
    ]);
  });

  it("tells results a notebook opened with apart from results of a runtime that ended", () => {
    const opened = Snapshot.fromState({ ...settled, runtime: null });
    expect(
      opened.cells.map((item) => [
        item.id,
        item.status,
        item.reason,
        item.residency,
        item.needsRun,
      ]),
    ).toEqual([
      ["growth", "current", null, "restored", true],
      ["forecast", "current", null, "restored", true],
      ["summary", "current", null, "restored", true],
    ]);
    expect(Snapshot.stale(opened)).toHaveLength(3);

    const stopped = Schema.decodeUnknownSync(Schemas.Runtime)({
      ...live,
      state: {
        status: "ended",
        ended_at: "2026-11-27T12:05:00.000Z",
        outcome: { kind: "stopped" },
      },
    });
    expect(
      Snapshot.fromState({ ...settled, runtime: stopped }).cells.map(
        (item) => item.residency,
      ),
    ).toEqual(["ended", "ended", "ended"]);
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

  it("keeps the identity of every part an event left alone", () => {
    const project = Snapshot.projector();
    const before = project(settled);

    expect(project({ ...settled, cells: new Map(settled.cells) })).toBe(before);

    const written = project({
      ...settled,
      consoles: new Map([["l1", line("l1", "e3", "done")]]),
    });
    expect(written.cells[2]?.console.map((entry) => entry.text)).toEqual(["done"]);
    expect(written.cells[2]).not.toBe(before.cells[2]);
    expect(written.cells[0]).toBe(before.cells[0]);
    expect(written.cells[1]).toBe(before.cells[1]);
    expect(written.edges).toBe(before.edges);

    const appended = project({
      ...settled,
      consoles: new Map([
        ["l1", line("l1", "e3", "done")],
        ["l2", line("l2", "e3", "again")],
      ]),
    });
    expect(appended.cells[2]?.console[0]).toBe(written.cells[2]?.console[0]);
  });

  it("tells a cancelled run apart from a current result, and has the cell run again", () => {
    const before = ran("e1", growth, {});
    const cancelled = (started_at: string | null) =>
      Snapshot.fromState({
        ...state({
          cells: [growth],
          graph: {},
          executions: [
            Schema.decodeUnknownSync(Schemas.Execution)({
              ...before,
              runtime_id: live.id,
              state: { ...before.state, started_at, outcome: { kind: "cancelled" } },
            }),
          ],
        }),
        runtime: live,
      });

    const interrupted = cancelled(before.created_at);
    expect(interrupted.cells[0]).toMatchObject({
      status: "cancelled",
      detail: "It was cancelled before it finished",
      needsRun: true,
    });
    expect(Snapshot.stale(interrupted).map(({ id }) => id)).toEqual(["growth"]);
    expect(cancelled(null).cells[0]?.detail).toBe("It was cancelled before it started");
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

  it("keeps the preceding console and error until a pending rerun writes its own", () => {
    const failed = Schema.decodeUnknownSync(Schemas.Execution)({
      ...ran("previous", growth),
      state: {
        ...ran("previous", growth).state,
        outcome: {
          kind: "failed",
          error: {
            source: "user",
            kind: "exception",
            severity: "error",
            name: "ValueError",
            message: "bad",
            range: null,
            related: [],
            traceback: null,
          },
        },
      },
    });
    const queued = Schema.decodeUnknownSync(Schemas.Execution)({
      ...ran("next", growth, {}, "2026-11-27T12:00:02.000Z"),
      state: { status: "queued" },
    });
    const project = (consoles: ReadonlyArray<ReturnType<typeof line>>) =>
      Snapshot.fromState(
        state({ cells: [growth], graph: {}, executions: [failed, queued], consoles }),
      ).cells[0];

    expect(project([line("c1", "previous", "warming up\n")])).toMatchObject({
      execution: "next",
      console: [{ text: "warming up\n" }],
      error: { name: "ValueError", message: "bad" },
    });
    expect(
      project([line("c1", "previous", "warming up\n"), line("c2", "next", "again\n")]),
    ).toMatchObject({ console: [{ text: "again\n" }] });
  });

  it("names the failed cell upstream of a skipped one, and its error", () => {
    const snapshot = Snapshot.fromState(
      state({
        cells: [growth, forecast, summary],
        graph,
        executions: [
          outcome(ran("e1", growth), {
            kind: "failed",
            error: {
              source: "user",
              kind: "exception",
              severity: "error",
              name: "ValueError",
              message: "no growth",
              range: null,
              related: [],
              traceback: null,
            },
          }),
          outcome(ran("e2", forecast), skipped("forecast")),
          outcome(ran("e3", summary), { ...skipped("summary"), related: [] }),
        ],
        runtime: live,
      }),
    );

    expect(
      snapshot.cells.map((item) => [item.label, item.status, item.detail]),
    ).toEqual([
      ["growth", "failed", null],
      ["forecast", "skipped", "growth failed upstream with ValueError: no growth"],
      ["summary", "skipped", "growth failed upstream with ValueError: no growth"],
    ]);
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

const only = (snapshot: Snapshot.Snapshot) => {
  const [first] = snapshot.cells;
  if (first === undefined) {
    throw new Error("Expected a cell");
  }
  return first;
};

const numeric = (code: string) => {
  const [parameter] = only(
    Snapshot.fromState(state({ cells: [cell("c", code)], graph: {} })),
  ).parameters;
  if (parameter?.literal.kind !== "number") {
    throw new Error("Expected a numeric parameter");
  }
  return parameter.literal;
};

const at = (line: number, start: number, end: number) => ({
  start: { line, character: start },
  end: { line, character: end },
});

const rewrite = (
  target: Snapshot.Cell | undefined,
  index: number,
  value: string | number | boolean,
) => {
  const parameter = target?.parameters[index];

  return target?.code === null || target === undefined || parameter === undefined
    ? undefined
    : Snapshot.withParameter(target.code, parameter, value);
};

describe("cell syntax", () => {
  it("reads each cell as the host's syntax record describes it at its etag", () => {
    const scene = cell("scene", "local gravity = 9.8");
    const snapshot = Snapshot.fromState(
      state({
        cells: [scene],
        graph: {},
        syntax: {
          notebook_id: "n1",
          document_etag: "doc-1",
          engine: "lua",
          language: "lua",
          cells: {
            scene: {
              etag: scene.etag,
              engine: "lua",
              language: "lua",
              parameters: [
                {
                  name: "gravity",
                  range: at(0, 16, 19),
                  literal: { kind: "number", value: 9.8, integer: false },
                },
              ],
              sql: null,
              manual: false,
            },
          },
        },
      }),
    );

    expect(snapshot.language).toBe("lua");
    expect(only(snapshot)).toMatchObject({
      language: "lua",
      parameters: [{ name: "gravity", literal: { value: 9.8 } }],
      sql: null,
    });
  });

  it("reads a cell the host has not described at its etag in the notebook's language", () => {
    const query = cell("query", "SELECT 1");
    const snapshot = Snapshot.fromState(
      state({
        cells: [query],
        graph: {},
        syntax: {
          notebook_id: "n1",
          document_etag: "doc-0",
          engine: "sql",
          language: "sql",
          cells: {},
        },
      }),
    );

    expect(only(snapshot)).toMatchObject({
      language: "sql",
      parameters: [],
      sql: { range: at(0, 0, 8), quoted: null },
    });
  });

  it("reads cells by the marimo convention when the host publishes no syntax", () => {
    const snapshot = Snapshot.fromState(
      state({
        cells: [
          cell("rate", "growth = 0.08"),
          cell("query", 'df = mo.sql(f"SELECT {growth}")'),
          cell("compute", "growth = 0.08\nprint(growth)"),
        ],
        graph: {},
      }),
    );

    expect(snapshot.cells.map(({ language }) => language)).toEqual([
      "python",
      "python",
      "python",
    ]);
    expect(snapshot.cells[0]?.parameters).toEqual([
      {
        name: "growth",
        range: at(0, 9, 13),
        literal: { kind: "number", value: 0.08, integer: false },
      },
    ]);
    expect(snapshot.cells[1]?.sql).toEqual({
      range: at(0, 14, 29),
      quoted: { quote: '"', escapes: true, braces: true },
    });
    expect(snapshot.cells[2]?.parameters).toEqual([]);
  });

  it("names no engine of a stock marimo notebook, whatever its cells and its file say", () => {
    const stock = state({
      cells: [cell("timed", "%%time\nslow()"), cell("plain", "a = 1")],
      graph: {},
    });
    const snapshot = Snapshot.fromState({
      ...stock,
      notebook: stock.notebook && { ...stock.notebook, path: "model.mori" },
    });

    expect(snapshot.composite).toBe(false);
    expect(snapshot.cells.map(({ engine }) => engine)).toEqual([null, null]);
  });

  it("names the engines of a composite notebook whose source is withheld", () => {
    const cells = [cell("query", "%%sql\nSELECT 1"), cell("total", "total = 1")].map(
      (item) => ({ ...item, code: null }),
    );
    const snapshot = Snapshot.fromState(
      state({ cells, graph: {}, engines: { query: "sql", total: "python" } }),
    );

    expect(snapshot.composite).toBe(true);
    expect(snapshot.cells.map(({ engine }) => engine)).toEqual(["sql", "python"]);
  });

  it("names the one engine of a notebook whose cells share it, which is no composite", () => {
    const query = cell("query", "%%sql\nSELECT 1");
    const snapshot = Snapshot.fromState(
      state({
        cells: [query],
        graph: {},
        syntax: {
          notebook_id: "n1",
          document_etag: "doc-1",
          engine: "js",
          language: "javascript",
          cells: {},
        },
      }),
    );

    expect(snapshot).toMatchObject({ composite: false, engine: "js" });
    expect(only(snapshot).engine).toBe("js");
    // Its cells hold plain code, so a new one beside it takes no marker.
    expect(Snapshot.codeBeside(snapshot, "query", "1 + 1")).toBe("1 + 1");
  });

  it("follows the SQL span of a draft that keeps the code around it", () => {
    const query = only(
      Snapshot.fromState(
        state({ cells: [cell("q", 'df = mo.sql(f"""SELECT 1""")')], graph: {} }),
      ),
    );
    const frame = Snapshot.sqlFrame(query);

    expect(frame).toEqual({
      head: 'df = mo.sql(f"""',
      tail: '""")',
      quoted: { quote: '"""', escapes: true, braces: true },
    });
    expect(Snapshot.sqlSpan(frame!, 'df = mo.sql(f"""SELECT 1 + 2""")')).toEqual({
      start: 16,
      end: 28,
    });
    expect(Snapshot.sqlSpan(frame!, "SELECT 1")).toBeUndefined();
  });

  it("rewrites one literal in the spelling its declaration gives", () => {
    const snapshot = Snapshot.fromState(
      state({
        cells: [
          cell("cut", "emissions_now = 41.6\nemissions_cut = 0.045"),
          cell("rate", "rate = 0.5"),
          cell("flag", "enabled = False"),
          cell("region", "region = 'A'  # sales"),
        ],
        graph: {},
      }),
    );
    const [cut, rate, flag, region] = snapshot.cells;
    expect(rewrite(cut, 1, 0.0495)).toBe(
      "emissions_now = 41.6\nemissions_cut = 0.0495",
    );
    expect(rewrite(rate, 0, 1)).toBe("rate = 1.0");
    expect(rewrite(flag, 0, true)).toBe("enabled = True");
    expect(rewrite(region, 0, "O'Brien\nEU")).toBe(
      String.raw`region = 'O\'Brien\nEU'  # sales`,
    );
    expect(rewrite(rate, 0, "fast")).toBeUndefined();
  });

  it("steps floats by a tenth and integers by a tenth or one", () => {
    const rate = numeric("growth = 0.08");
    const limit = numeric("limit = 10");
    const year = numeric("start_year = 2026");

    expect(Snapshot.step(rate, 1)).toBeCloseTo(0.088);
    expect(Snapshot.step(limit, -1)).toBe(9);
    expect(Snapshot.step(year, 1)).toBe(2027);
  });

  it("goes back to an integer it left, on either side of zero", () => {
    const wrong = Array.from({ length: 179 }, (_, at) => at - 89).filter((value) => {
      const away = value < 0 ? -1 : 1;
      const next = Snapshot.step(literal(value), away);

      return (
        (next - value) * away <= 0 ||
        Snapshot.step(literal(next), away === 1 ? -1 : 1) !== value
      );
    });

    expect(wrong).toEqual([]);
  });

  it("raises a negative value on increase and lowers it on decrease", () => {
    const rate = numeric("rate = -0.2");
    const offset = numeric("offset = -400");

    expect(Snapshot.step(rate, 1)).toBeCloseTo(-0.1818, 4);
    expect(Snapshot.step(rate, -1)).toBeCloseTo(-0.22);
    expect(Snapshot.step(offset, 1)).toBe(-360);
    expect(Snapshot.step(offset, -1)).toBe(-440);
  });

  it("features no parameter of a manual cell, which an edit does not run", () => {
    const order = cell("order", "quantity = 3");
    const snapshot = Snapshot.fromState(
      state({
        cells: [order],
        graph: { order: { defs: ["quantity"], refs: [] } },
        syntax: manualSyntax([order], "order", [
          {
            name: "quantity",
            range: at(0, 11, 12),
            literal: { kind: "number", value: 3, integer: true },
          },
        ]),
      }),
    );

    expect(only(snapshot).parameters).toHaveLength(1);
    expect(Snapshot.runsOnEdit(only(snapshot))).toBe(false);
    expect(Snapshot.featured(snapshot)).toBeUndefined();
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

it("writes a query for the engine of the cell it is added after", () => {
  const cells = [cell("query", "%%sql\nSELECT 1 AS n"), cell("plain", "SELECT 1 AS n")];
  const composite = Snapshot.fromState(
    state({ cells: cells.slice(0, 1), graph: {}, engines: { query: "sql" } }),
  );
  const single = Snapshot.fromState(state({ cells: cells.slice(1), graph: {} }));

  expect(Snapshot.codeBeside(composite, "query", "SELECT 2")).toBe("%%sql\nSELECT 2");
  expect(Snapshot.codeBeside(single, "plain", "SELECT 2")).toBe("SELECT 2");
  expect(Snapshot.codeBeside(single, null, "SELECT 2")).toBe("SELECT 2");
});
