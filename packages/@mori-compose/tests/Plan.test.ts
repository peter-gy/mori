/**
 * Plans over every notebook of three cells, so each rule holds for every shape,
 * document order, engine mix, stored result, and request within that bound.
 */
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "vite-plus/test";
import type * as Analysis from "../src/Analysis.ts";
import * as Grammar from "../src/Grammar.ts";
import * as Plan from "../src/Plan.ts";
import type * as Results from "../src/Results.ts";

const { CellId, ExecutionId, RunId, RuntimeId } = Protocol.Schemas;

interface Shape {
  /** The cells each cell reads, by cell id, with the keys in document order. */
  readonly parents: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly engines?: Readonly<Record<string, string>>;
  readonly manual?: ReadonlyArray<string>;
  /** The cells that hold a result which read its parents' results. */
  readonly results?: ReadonlyArray<string>;
  /** The cells deleted and created again since they gave their result. */
  readonly recreated?: ReadonlyArray<string>;
  /** The cells edited since they gave their result, which define nothing any more. */
  readonly edited?: ReadonlyArray<string>;
  /** What each cell read that the last run skipped, which can be more than it reads now. */
  readonly skipped?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Whether the values of results can be read, and whether engines hold the bridges of them. */
  readonly readable?: boolean;
  readonly loaded?: boolean;
}

const revision = (id: string): Protocol.Revision => ({
  execution_id: ExecutionId.make("ran-" + id),
  update: 0,
});

const notebooks = new Map<string, Pick<Plan.Input, "document" | "analysis">>();

/**
 * The document and analysis of a notebook where each cell binds a name spelled like its
 * id, built once, since plans that differ in their results share them.
 */
function notebookOf({ parents, engines, manual, edited }: Shape) {
  const key = JSON.stringify([parents, engines, manual, edited]);
  const known = notebooks.get(key);

  if (known !== undefined) {
    return known;
  }
  const ids = Object.keys(parents);
  const defines = (id: string) => edited?.includes(id) !== true;
  const codeOf = (id: string) => `%%${engines?.[id] ?? "js"}\n${id}`;
  const document = Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n1"),
    cells: ids.map((id) => ({ id: CellId.make(id), code: codeOf(id) })),
  });
  const analysis: Analysis.Result = {
    etag: document.etag,
    cells: Object.fromEntries(
      ids.map((id) => [
        id,
        {
          defs: defines(id) ? [id] : [],
          refs: [...(parents[id] ?? [])],
          parents: (parents[id] ?? [])
            .filter(defines)
            .map((parent) => CellId.make(parent)),
          diagnostics: [],
        },
      ]),
    ),
    info: new Map(
      ids.map((id) => [
        id,
        {
          id,
          parsed: Grammar.parse(codeOf(id)),
          engine: engines?.[id] ?? "js",
          manual: manual?.includes(id) === true,
        },
      ]),
    ),
    definers: new Map(ids.filter(defines).map((id) => [id, id])),
  };

  notebooks.set(key, { document, analysis });
  return { document, analysis };
}

/** Plans a run of a notebook of `shape`. */
function plan(
  shape: Shape,
  requested: ReadonlyArray<string>,
  mode: "autorun" | "lazy",
): Plan.Planned {
  const parentsOf = (id: string) => shape.parents[id] ?? [];
  const results = shape.results ?? [];
  const { document, analysis } = notebookOf(shape);
  const latest = (id: string): Results.Execution | undefined => {
    const cell = document.cells.get(id);
    const skipped = shape.skipped?.[id];

    return cell === undefined || (!results.includes(id) && skipped === undefined)
      ? undefined
      : {
          id: ExecutionId.make("ran-" + id),
          cell: cell.id,
          run: RunId.make("run"),
          runtime: RuntimeId.make("rt"),
          fingerprint: shape.edited?.includes(id)
            ? Protocol.Schemas.CodeFingerprint.make("before")
            : cell.code_fingerprint,
          created: cell.created - (shape.recreated?.includes(id) === true ? 1 : 0),
          cause: null,
          table: null,
          state:
            skipped === undefined
              ? {
                  status: "completed",
                  outcome: { kind: "succeeded" },
                  dependsOn: Object.fromEntries(
                    parentsOf(id).map((parent) => [parent, revision(parent)]),
                  ),
                }
              : {
                  status: "completed",
                  outcome: {
                    kind: "skipped",
                    reason: "upstream-failed",
                    message: "A cell this one reads from did not complete.",
                    related: [],
                  },
                  dependsOn: Object.fromEntries(skipped.map((name) => [name, null])),
                },
        };
  };

  return Plan.make({
    contained: (engine) => engine === "sql" || engine === "lua",
    document,
    analysis,
    requested,
    mode,
    state: {
      latest,
      revision: (name) => (results.includes(name) ? revision(name) : undefined),
      binder: (name) => (results.includes(name) ? name : undefined),
      readable: () => shape.readable ?? true,
      loaded: () => shape.loaded ?? true,
      runtimeId: "rt",
    },
  });
}

/** Whether the values of results can be read, and whether engines hold their bridges. */
const holdings = [
  [true, true],
  [true, false],
  [false, true],
  [false, false],
] as const;

/** Every subset of `items`. */
const subsets = <A>(items: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: 2 ** items.length }, (_, bits) =>
    items.filter((_, at) => (bits & (1 << at)) !== 0),
  );

describe("a run's plan", () => {
  it("runs a cell between two requested ones, whose old result the last would read", () => {
    const { cells } = plan(
      { parents: { a: [], b: ["a"], c: ["b"] }, results: ["a", "b", "c"] },
      ["a", "c"],
      "lazy",
    );

    expect(cells).toEqual(["a", "b", "c"]);
  });

  it("runs a cell that was deleted and created again before the cells that read it", () => {
    const shape = { parents: { a: [], b: ["a"] }, results: ["a", "b"] };

    expect(plan(shape, ["b"], "lazy").cells).toEqual(["b"]);
    expect(plan({ ...shape, recreated: ["a"] }, ["b"], "lazy").cells).toEqual([
      "a",
      "b",
    ]);
  });

  it("runs a cell again whose value came from code that was edited away", () => {
    const shape = {
      parents: { a: [], b: ["a"], c: ["b"] },
      results: ["a", "b", "c"],
      edited: ["a"],
    };

    expect(plan(shape, ["c"], "lazy").cells).toEqual(["b", "c"]);
  });

  it("runs a skipped cell with what it read then, unless it is manual", () => {
    const shape = { parents: { a: [], b: ["a"], c: [] }, skipped: { c: ["b"] } };

    expect(plan(shape, ["a"], "autorun").cells).toEqual(["a", "b", "c"]);
    expect(plan(shape, ["a"], "lazy").cells).toEqual(["a"]);
    expect(plan({ ...shape, manual: ["c"] }, ["a"], "autorun").cells).toEqual([
      "a",
      "b",
    ]);
    expect(plan({ ...shape, recreated: ["c"] }, ["a"], "autorun").cells).toEqual([
      "a",
      "b",
    ]);
  });

  it("runs contained engines beside all others, which keep their order", () => {
    const { steps } = plan(
      {
        parents: { write: [], count: [], draw: [], read: [], total: ["read"] },
        engines: {
          write: "python",
          count: "sql",
          draw: "lua",
          read: "r",
          total: "sql",
        },
      },
      ["write", "count", "draw", "read", "total"],
      "lazy",
    );

    expect(steps).toEqual([
      { engine: "python", cells: ["write"], after: [] },
      { engine: "sql", cells: ["count"], after: [] },
      { engine: "lua", cells: ["draw"], after: [] },
      { engine: "r", cells: ["read"], after: [0] },
      { engine: "sql", cells: ["total"], after: [1, 3] },
    ]);
  });

  it("keeps document order among the cells of engines that reach outside", () => {
    const { cells, steps } = plan(
      {
        parents: { write: [], table: [], read: [], wipe: [], view: ["table"] },
        engines: {
          write: "python",
          table: "sql",
          read: "r",
          wipe: "python",
          view: "sql",
        },
      },
      ["write", "table", "read", "wipe", "view"],
      "lazy",
    );

    expect(cells.filter((id) => id !== "table" && id !== "view")).toEqual([
      "write",
      "read",
      "wipe",
    ]);
    expect(steps.map(({ engine, cells: held }) => [engine, held])).toEqual([
      ["python", ["write"]],
      ["sql", ["table", "view"]],
      ["r", ["read"]],
      ["python", ["wipe"]],
    ]);
  });

  it("orders cells that reach outside by the document in every notebook of four", () => {
    const ids = ["a", "b", "c", "d"];
    const kinds = ["python", "link", "sql"];
    const pairs = ids.flatMap((to, at) => ids.slice(0, at).map((from) => [from, to]));
    const broken: Array<unknown> = [];

    for (const edges of subsets(pairs)) {
      const parentsOf = (id: string): ReadonlyArray<string> =>
        edges.flatMap(([from = "", to]) => (to === id ? [from] : []));
      const above = (id: string): ReadonlyArray<string> =>
        parentsOf(id).flatMap((parent) => [parent, ...above(parent)]);

      for (const order of [ids, ids.toReversed(), ["c", "a", "d", "b"]]) {
        for (let mix = 0; mix < kinds.length ** ids.length; mix++) {
          const engines = Object.fromEntries(
            ids.map((id, at) => [
              id,
              kinds[Math.floor(mix / kinds.length ** at) % kinds.length] ?? "sql",
            ]),
          );
          const shape = {
            parents: Object.fromEntries(order.map((id) => [id, parentsOf(id)])),
            engines,
          };
          const { cells } = plan(shape, ids, "lazy");
          const outside = cells.filter((id) => engines[id] !== "sql");

          // Each one is the first of the document that waits for none of the others.
          const isOrdered = outside.every((id, at) => {
            const rest = new Set(outside.slice(at));

            return (
              order.find(
                (other) =>
                  rest.has(other) && !above(other).some((parent) => rest.has(parent)),
              ) === id
            );
          });
          const isReadable = cells.every((id, at) =>
            parentsOf(id).every((parent) => cells.indexOf(parent) < at),
          );

          if (cells.length !== ids.length || !isOrdered || !isReadable) {
            broken.push({ ...shape, cells });
          }
        }
      }
    }

    expect(broken.slice(0, 3)).toEqual([]);
  });

  it("leaves a dependent out when the requested cell it reads waits for a manual one", () => {
    const { cells, waiting } = plan(
      {
        parents: { post: [], reader: ["post"], dependent: ["reader"] },
        manual: ["post"],
        results: ["dependent"],
      },
      ["reader"],
      "autorun",
    );

    expect(cells).toEqual(["reader"]);
    expect([...waiting]).toEqual([["reader", "post"]]);
  });

  it("puts a cell that reads from a cycle after the cells of the cycle", () => {
    const { cells } = plan(
      { parents: { reader: ["a", "b"], a: ["b"], b: ["a"] } },
      ["reader", "a", "b"],
      "lazy",
    );

    expect(cells).toEqual(["a", "b", "reader"]);
  });

  it("reruns a cell whose engine lost the bridge it reads", () => {
    const { cells } = plan(
      {
        parents: { source: [], reader: ["source"], total: ["reader", "source"] },
        engines: { source: "sql", reader: "js", total: "js" },
        results: ["source", "reader"],
        loaded: false,
      },
      ["total"],
      "lazy",
    );

    expect(cells).toEqual(["reader", "total"]);
  });

  it("leaves out what only a manual cell that it does not run would read", () => {
    const { cells, waiting } = plan(
      {
        parents: {
          source: [],
          sent: ["source"],
          post: ["sent"],
          reader: ["source", "post"],
        },
        engines: { source: "sql", sent: "js", post: "js", reader: "js" },
        manual: ["post"],
        results: ["source", "sent", "post"],
        loaded: false,
      },
      ["reader"],
      "lazy",
    );

    expect(cells).toEqual(["reader"]);
    expect([...waiting]).toEqual([["reader", "post"]]);
  });

  it("runs a dependent beside one of its engine that waits for a manual cell", () => {
    const { cells, waiting } = plan(
      {
        parents: {
          source: [],
          post: ["source"],
          input: [],
          middle: ["post", "input"],
          reader: ["middle"],
          waits: ["source", "post", "input"],
        },
        engines: { source: "lua", post: "sql", reader: "sql", waits: "sql" },
        manual: ["post"],
        results: ["source", "post", "input", "middle", "reader", "waits"],
        loaded: false,
      },
      ["input"],
      "autorun",
    );

    expect(cells).toEqual(["input", "middle", "reader"]);
    expect([...waiting]).toEqual([]);
  });

  it("keeps its promises for every notebook of three cells", () => {
    const ids = ["a", "b", "c"];
    const broken = new Map<string, unknown>();
    let plans = 0;

    for (const pairs of subsets([
      ["a", "b"],
      ["a", "c"],
      ["b", "c"],
    ])) {
      const parentsOf = (id: string) =>
        pairs.flatMap(([from, to]) => (to === id ? [from ?? ""] : []));
      const above = (id: string): ReadonlyArray<string> =>
        parentsOf(id).flatMap((parent) => [parent, ...above(parent)]);

      for (const order of [ids, ids.toReversed()]) {
        for (const sql of subsets(["b", "c"])) {
          for (const manualCells of subsets(ids)) {
            for (const results of subsets(ids)) {
              // A result that lacks a parent's result would not be current.
              if (
                results.some((id) => parentsOf(id).some((p) => !results.includes(p)))
              ) {
                continue;
              }
              // One hold is lost without the other only where no cell is manual, which
              // halves the plans.
              for (const [readable, loaded] of holdings.filter(
                ([one, other]) => one === other || manualCells.length === 0,
              )) {
                const shape = {
                  parents: Object.fromEntries(order.map((id) => [id, parentsOf(id)])),
                  engines: {
                    a: "js",
                    b: "js",
                    c: "js",
                    ...Object.fromEntries(sql.map((id) => [id, "sql"])),
                  },
                  manual: manualCells,
                  results,
                  readable,
                  loaded,
                };

                for (const requested of subsets(ids).slice(1)) {
                  for (const mode of ["lazy", "autorun"] as const) {
                    const { cells, steps, waiting } = plan(shape, requested, mode);
                    const manual = manualCells.filter((id) => !requested.includes(id));
                    const skipped = cells.filter((id) =>
                      [id, ...above(id)].some((from) => waiting.has(from)),
                    );
                    const wanted = new Set(
                      requested.flatMap((id) => [id, ...above(id)]),
                    );
                    const current = new Set<string>();

                    // `ids` lists parents first, whatever the document order.
                    for (const id of ids) {
                      const holds = parentsOf(id).every((parent) =>
                        current.has(parent),
                      );
                      const ran = cells.includes(id) && !skipped.includes(id);
                      const kept =
                        !cells.includes(id) &&
                        results.includes(id) &&
                        parentsOf(id).every((parent) => !cells.includes(parent));

                      if (holds && (ran || kept)) {
                        current.add(id);
                      }
                    }
                    const engineOf = (id: string) => (sql.includes(id) ? "sql" : "js");
                    const bridged = new Set(
                      cells.flatMap((id) =>
                        parentsOf(id).flatMap((parent) =>
                          engineOf(parent) !== engineOf(id) &&
                          (!loaded || cells.includes(parent))
                            ? [engineOf(id) + parent]
                            : [],
                        ),
                      ),
                    );
                    /** Whether a bridge the run loads again outdates `id` in its engine. */
                    const reloads = (id: string): boolean =>
                      parentsOf(id).some((parent) =>
                        engineOf(parent) === engineOf(id)
                          ? reloads(parent)
                          : bridged.has(engineOf(id) + parent),
                      );
                    /** Whether every cell its engine reruns for `id` is in the plan. */
                    const complete = (id: string): boolean =>
                      parentsOf(id).every(
                        (parent) =>
                          engineOf(parent) !== engineOf(id) ||
                          ((cells.includes(parent) || !reloads(parent)) &&
                            complete(parent)),
                      );
                    const promises = {
                      "runs every requested cell once":
                        requested.every((id) => cells.includes(id)) &&
                        new Set(cells).size === cells.length,
                      "runs each cell after the cells it reads": cells.every((id, at) =>
                        parentsOf(id).every(
                          (parent) =>
                            cells.indexOf(parent) < at || !cells.includes(parent),
                        ),
                      ),
                      "runs a manual cell only when named": manual.every(
                        (id) => !cells.includes(id),
                      ),
                      "leaves each cell it runs current": cells.every(
                        (id) => skipped.includes(id) || current.has(id),
                      ),
                      "keeps the result of a dependent that could only skip":
                        skipped.every((id) => wanted.has(id)),
                      "waits only for a manual cell that must run": [...waiting].every(
                        ([id, on]) =>
                          manual.includes(on) &&
                          above(id).includes(on) &&
                          !(readable && loaded && current.has(on)),
                      ),
                      "holds every cell an engine reruns": cells.every(
                        (id) => skipped.includes(id) || complete(id),
                      ),
                      "reads only values of other engines that are there": cells.every(
                        (id) =>
                          skipped.includes(id) ||
                          readable ||
                          parentsOf(id).every(
                            (parent) =>
                              engineOf(parent) === engineOf(id) ||
                              cells.includes(parent),
                          ),
                      ),
                      "orders the steps an engine or a value orders": steps.every(
                        ({ after }, at) =>
                          steps
                            .slice(0, at)
                            .every(
                              (before, index) =>
                                after.includes(index) ===
                                (before.engine === steps[at]?.engine ||
                                  before.cells.some((parent) =>
                                    steps[at]?.cells.some((id) =>
                                      parentsOf(id).includes(parent),
                                    ),
                                  )),
                            ),
                      ),
                      "gives every cell one step":
                        steps.flatMap((step) => step.cells).join() === cells.join(),
                    };

                    plans++;
                    for (const [promise, kept] of Object.entries(promises)) {
                      if (!kept && !broken.has(promise)) {
                        broken.set(promise, {
                          ...shape,
                          requested,
                          mode,
                          cells,
                          waiting: [...waiting],
                        });
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    expect(plans).toBeGreaterThan(10_000);
    expect(Object.fromEntries(broken)).toEqual({});
  }, 20_000);
});
