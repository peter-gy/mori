import { expect, it } from "@effect/vitest";
import { Arbitrary, Schema } from "effect";
import * as Document from "../src/Document.ts";
import * as Graph from "../src/Graph.ts";
import * as Ids from "../src/Ids.ts";
import * as Protocol from "../src/Protocol.ts";

const words = (text: string) => text.split(" ").filter((word) => word !== "");

/**
 * Reads a cell written as `defines <- reads`, such as `total <- price tax`, or as the
 * forms `load name` and `live name`.
 */
const parse = (code: string): Graph.Cell => {
  const [form, name = ""] = code.split(" ");

  if (form === "load") {
    return {
      defs: [name],
      reads: [],
      error: null,
      form: { kind: "load", name, handle: null },
    };
  }

  if (form === "live") {
    return {
      defs: [name],
      reads: [],
      error: null,
      form: { kind: "live", name, problem: "A live value needs a number" },
    };
  }

  const [defines = "", reads = ""] = code.split("<-");
  return { defs: words(defines), reads: words(reads), error: null, form: null };
};

const options: Graph.Options = {
  source: "test",
  spool: false,
  transfer: "mori.load",
  provided: (name) => name === "print",
  isPrivate: (name) => name.startsWith("_"),
};

const document = (cells: Readonly<Record<string, string>>) =>
  Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n1"),
    cells: Object.entries(cells).map(([id, code]) => ({
      id: Protocol.Schemas.CellId.make(id),
      code,
    })),
  });

const analyze = (cells: Readonly<Record<string, string>>, spool = false) =>
  Graph.analyze(document(cells), parse, { ...options, spool }).cells;

it("refers to the names other cells define and to unknown names, and not to provided or private ones", () => {
  const cells = analyze({ a: "a _a <-", b: "b <- a _a print missing" });

  expect(cells.b).toEqual({
    defs: ["b"],
    refs: ["a", "missing"],
    parents: ["a"],
    diagnostics: [],
  });
});

it("reports names two cells define on both cells", () => {
  const cells = analyze({ one: "x <-", two: "x <-" });

  expect(cells.one?.diagnostics).toEqual([
    expect.objectContaining({
      kind: "multiple-definitions",
      message: "Multiple cells define x",
      related: [
        { cell_id: "one", range: null, message: "Defines x" },
        { cell_id: "two", range: null, message: "Defines x" },
      ],
    }),
  ]);
  expect(cells.two?.diagnostics.map((item) => item.kind)).toEqual([
    "multiple-definitions",
  ]);
});

it("reports cells that depend on each other on every member, and what each reads", () => {
  const cells = analyze({ a: "a <- b", b: "b <- a", c: "c <- a" });

  expect(cells.a?.diagnostics).toEqual([
    expect.objectContaining({
      kind: "cycle-dependencies",
      related: [
        { cell_id: "a", range: null, message: "Depends on b through b" },
        { cell_id: "b", range: null, message: "Depends on a through a" },
      ],
    }),
  ]);
  expect(cells.b?.diagnostics.map((item) => item.kind)).toEqual(["cycle-dependencies"]);
  expect(cells.c?.diagnostics).toEqual([]);
});

it("refuses import forms on a host without a spool", () => {
  expect(analyze({ a: "load x" }).a?.diagnostics).toEqual([
    expect.objectContaining({
      kind: "spool-unavailable",
      message: "This host has no spool, so mori.load cannot run here",
    }),
  ]);
  expect(analyze({ a: "load x" }, true).a?.diagnostics).toEqual([]);
});

it("reports a live value its runtime cannot declare", () => {
  expect(analyze({ a: "live x" }).a?.diagnostics).toEqual([
    expect.objectContaining({
      kind: "invalid-live-value",
      message: "A live value needs a number",
    }),
  ]);
});

it("resolves a call only to a cell whose code defines the name", () => {
  const graph = Graph.analyze(
    document({ a: "load c", b: "c <-", d: "d <-" }),
    (code) => (code === "d <-" ? { ...parse(code), calls: ["c"] } : parse(code)),
    { ...options, spool: true },
  ).cells;

  expect(graph.d?.parents).toEqual(["a", "b"]);
  expect(
    Graph.analyze(
      document({ a: "load c", d: "d <-" }),
      (code) => (code === "d <-" ? { ...parse(code), calls: ["c"] } : parse(code)),
      { ...options, spool: true },
    ).cells.d?.parents,
  ).toEqual([]);
});

it("orders selected cells after their parents and finds what reads from a cell", () => {
  const graph = Graph.analyze(
    document({ c: "c <- b", b: "b <- a", a: "a <-", z: "z <-" }),
    parse,
    options,
  );

  expect(
    Graph.topological(graph, new Set(["a", "b", "c"]), ["c", "b", "a", "z"]),
  ).toEqual(["a", "b", "c"]);
  expect([...Graph.descendants(graph, ["a"])].toSorted()).toEqual(["b", "c"]);
  expect(Graph.blocking(graph.cells.a)).toBeUndefined();
});

const ids = ["a", "b", "c", "d"] as const;

const Step = Schema.Union([
  /** Writes a cell that binds and reads some names, or removes it. */
  Schema.Struct({
    kind: Schema.Literal("edit"),
    cell: Schema.Literals(ids),
    // Some rewrites keep a cell's names, as an edit to a number does.
    code: Schema.Literals([
      "x <-",
      "x  <-",
      "y <- x",
      "y  <- x",
      "z <- x y",
      "w <- z q",
      "q <- w",
      "y <-",
    ]),
    disabled: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("remove"), cell: Schema.Literals(ids) }),
  Schema.Struct({
    kind: Schema.Literal("run"),
    /** The cell, or every cell in dependency order. */
    cell: Schema.Literals([...ids, "all"]),
    succeeds: Schema.Boolean,
  }),
  /** Changes a bound value in place, as scratch code or a commit does. */
  Schema.Struct({
    kind: Schema.Literal("update"),
    name: Schema.Literals(["x", "y", "z", "w", "q"]),
  }),
]);

it.prop(
  "calls a result current exactly when the protocol does and its cell could give it again",
  [Arbitrary.array(Arbitrary.schema(Step), { minLength: 1, maxLength: 20 })],
  ([steps]) => {
    const results = new Graph.Results();
    const cells = new Map([
      ["a", { code: "x <-", disabled: false }],
      ["b", { code: "y <- x", disabled: false }],
      ["c", { code: "z <- x y", disabled: false }],
      ["d", { code: "w <- z q", disabled: false }],
    ]);
    // What a client of the protocol sees: executions by cell and variables by name.
    const executions = new Map<
      string,
      { id: string; fingerprint: string; dependsOn: Graph.Inputs }
    >();
    const variables = new Map<string, { cell: string; revision: Protocol.Revision }>();
    const unbind = (names: ReadonlyArray<string>) => {
      for (const name of names) {
        variables.delete(name);
      }
    };

    for (const step of [
      { kind: "run", cell: "all", succeeds: true } as const,
      ...steps,
    ]) {
      if (step.kind === "edit") {
        cells.set(step.cell, { code: step.code, disabled: step.disabled });
      } else if (step.kind === "remove") {
        cells.delete(step.cell);
        executions.delete(step.cell);
      }

      const now = Document.make({
        notebookId: Protocol.Schemas.NotebookId.make("n1"),
        cells: [...cells].map(([id, { code, disabled }]) => ({
          id: Protocol.Schemas.CellId.make(id),
          code,
          config: { disabled },
        })),
      });
      const graph = Graph.analyze(now, parse, options);

      if (step.kind === "remove") {
        unbind(results.prune(now));
      }
      if (step.kind === "update" && results.update(step.name)) {
        const variable = variables.get(step.name);

        expect(variable).toBeDefined();
        if (variable) {
          const { revision } = variable;

          variables.set(step.name, {
            ...variable,
            revision: { ...revision, update: revision.update + 1 },
          });
        }
      }

      const running =
        step.kind !== "run"
          ? []
          : step.cell === "all"
            ? Graph.topological(graph, new Set(now.cells.keys()), [...now.cells.keys()])
            : [step.cell];

      for (const cell of running.flatMap((id) => now.cells.get(id) ?? [])) {
        unbind(results.prune(now, graph));
        unbind(results.release(new Set([cell.id])));
        executions.delete(cell.id);
        const analysis = graph.cells[cell.id];

        if (
          step.kind === "run" &&
          step.succeeds &&
          !cell.config.disabled &&
          Graph.blocking(analysis) === undefined
        ) {
          const id = Ids.execution();
          const dependsOn = Object.fromEntries(
            (analysis?.refs ?? []).map((name) => [
              name,
              variables.get(name)?.revision ?? null,
            ]),
          );

          expect(results.inputs(analysis?.refs ?? [])).toEqual(dependsOn);
          for (const name of analysis?.defs ?? []) {
            results.bind(name, cell, id);
            variables.set(name, {
              cell: cell.id,
              revision: { execution_id: id, update: 0 },
            });
          }
          results.succeed(cell, dependsOn);
          executions.set(cell.id, {
            id,
            fingerprint: cell.code_fingerprint,
            dependsOn,
          });
        }
      }

      /** The protocol's definition, read off the records a client holds. */
      const protocol = (id: string): boolean => {
        const execution = executions.get(id);

        return (
          execution !== undefined &&
          execution.fingerprint === now.cells.get(id)?.code_fingerprint &&
          Object.entries(execution.dependsOn).every(([name, revision]) => {
            const variable = variables.get(name);

            return revision === null
              ? variable === undefined
              : variable?.revision.execution_id === revision.execution_id &&
                  variable.revision.update === revision.update &&
                  executions.get(variable.cell)?.id === revision.execution_id &&
                  protocol(variable.cell);
          })
        );
      };
      const repeatable = (id: string): boolean => {
        const analysis = graph.cells[id];

        return (
          protocol(id) &&
          now.cells.get(id)?.config.disabled === false &&
          Graph.blocking(analysis) === undefined &&
          (analysis?.defs ?? []).every((name) => variables.get(name)?.cell === id) &&
          (analysis?.parents ?? []).every(repeatable)
        );
      };
      const isCurrent = results.currency(now, graph);

      for (const id of now.cells.keys()) {
        expect([id, isCurrent(id)]).toEqual([id, repeatable(id)]);
      }
    }
  },
  { arbitrary: { runs: 300 } },
);

it("keeps a result current when its cell both reads and calls a name", () => {
  const cells = document({ f: "f <-", g: "g <- f" });
  const graph = Graph.analyze(
    cells,
    (code) => (code === "g <- f" ? { ...parse(code), calls: ["f"] } : parse(code)),
    options,
  );
  const results = new Graph.Results();

  for (const cell of cells.cells.values()) {
    results.succeed(cell, results.inputs(graph.cells[cell.id]?.refs ?? []));
    results.bind(cell.id, cell, Ids.execution());
  }
  const [, reader] = [...cells.cells.values()];

  if (reader !== undefined) {
    results.succeed(reader, results.inputs(graph.cells[reader.id]?.refs ?? []));
  }
  expect(results.currency(cells, graph)("g")).toBe(true);
});

it("keeps a result current that read a name nothing binds, until a cell binds it", () => {
  const cells = document({ a: "a <-", b: "b <-" });
  const graph = Graph.analyze(cells, parse, options);
  const results = new Graph.Results();
  const [a, b] = [...cells.cells.values()];

  if (a !== undefined && b !== undefined) {
    results.bind("b", b, Ids.execution());
    results.succeed(b, results.inputs(["max"]));
    expect(results.currency(cells, graph)("b")).toBe(true);
    results.bind("max", a, Ids.execution());
    expect(results.currency(cells, graph)("b")).toBe(false);
  }
});

it("plans the requested cells, their readers, and the ancestors without a current result", () => {
  const cells = document({ c: "c <- b", b: "b <- a", a: "a <-", d: "d <- a" });
  const graph = Graph.analyze(cells, parse, options);
  const results = new Graph.Results();
  const planned = (id: string, onCellChange: "autorun" | "lazy") =>
    Graph.plan(
      { document: cells, cellIds: [Protocol.Schemas.CellId.make(id)] },
      graph,
      results,
      onCellChange,
    ).cells.map((cell) => cell.id);

  expect(planned("b", "autorun")).toEqual(["a", "b", "c"]);
  expect(planned("b", "lazy")).toEqual(["a", "b"]);

  for (const id of ["a", "b"]) {
    const cell = cells.cells.get(id);

    if (cell !== undefined) {
      results.succeed(cell, results.inputs(graph.cells[id]?.refs ?? []));
      results.bind(id, cell, Ids.execution());
    }
  }
  expect(planned("c", "lazy")).toEqual(["c"]);
});

/** Reads `c <- b` in another way than {@link parse}, which finds no use of `b`. */
const withoutB = (code: string) => parse(code === "c <- b" ? "c <-" : code);

it("plans a cell it skipped with what the cell read then, until the cell runs or changes", () => {
  const before = document({ a: "a <-", b: "b <- a", c: "c <- b" });
  const results = new Graph.Results();
  const planned = (id: string, onCellChange: "autorun" | "lazy", cells = before) =>
    Graph.plan(
      { document: cells, cellIds: [Protocol.Schemas.CellId.make(id)] },
      Graph.analyze(cells, withoutB, options),
      results,
      onCellChange,
    ).cells.map((cell) => cell.id);
  const c = before.cells.get("c");

  expect(planned("a", "autorun")).toEqual(["a", "b"]);
  if (c !== undefined) {
    results.skip(c, ["b"]);
  }
  expect(planned("a", "autorun")).toEqual(["a", "b", "c"]);
  expect(planned("a", "lazy")).toEqual(["a"]);
  expect(
    planned("a", "autorun", document({ a: "a <-", b: "b <- a", c: "c <- d" })),
  ).toEqual(["a", "b"]);
  results.release(new Set(["c"]));
  expect(planned("a", "autorun")).toEqual(["a", "b"]);
});

it("skips a cell for its own setting first, then for a parent that did not complete", () => {
  const cells = document({ a: "a <-", b: "b <- a", c: "c <- c2", c2: "c2 <- c" });
  const graph = Graph.analyze(cells, parse, options);
  const cause = Protocol.Schemas.CellId.make("a");
  const ended = new Map<string, Graph.Skip>([
    ["a", { reason: "upstream-failed", cause }],
    ["c2", { reason: "upstream-failed", cause }],
  ]);
  const skip = (id: string, disabled = false) => {
    const cell = cells.cells.get(id);

    return (
      cell &&
      Graph.skip(
        { ...cell, config: { ...cell.config, disabled } },
        graph.cells[id],
        ended,
      )
    );
  };

  expect(skip("a")).toBeUndefined();
  expect(skip("b")).toEqual({ reason: "upstream-failed", cause });
  expect(skip("b", true)).toEqual({ reason: "disabled", cause: "b" });
  // A member of a cycle fails with its own diagnostic instead.
  expect(skip("c")).toBeUndefined();
});

it("says that a skipped cell reads from the cause only when it does", () => {
  const [m, c] = [Protocol.Schemas.CellId.make("m"), Protocol.Schemas.CellId.make("c")];
  const skip = { reason: "manual", cause: m, does: "sends a POST request" };
  const readers = (parents: ReadonlyArray<string>, given: Graph.Skip = skip) => {
    const outcome = Graph.skipped(given, c, parents);

    return outcome.kind === "skipped"
      ? [outcome.message, ...outcome.related.map(({ cell_id }) => cell_id)]
      : [];
  };
  const message = "Cell m sends a POST request, so it runs only when a run names it.";

  expect(readers(["m"])).toEqual([message, "m", "c"]);
  expect(readers(["b"])).toEqual([message, "m"]);
  expect(readers(["b"], { reason: "disabled", cause: m })).toEqual([
    "A cell above this one is disabled.",
    "m",
  ]);
  expect(readers([], { reason: "disabled", cause: c })).toEqual([
    "This cell is disabled.",
  ]);
});

it("gives the reason that lasts when several parents did not complete, in any order", () => {
  const failed = { reason: "upstream-failed" };
  const manual = { reason: "manual" };
  const disabled = { reason: "disabled" };

  expect(Graph.foremost([failed, manual, disabled])).toBe(disabled);
  expect(Graph.foremost([failed, manual])).toBe(manual);
  expect(Graph.foremost([failed, { reason: "upstream-stopped" }])).toBe(failed);
  expect(Graph.foremost([])).toBeUndefined();
});

/** Every graph of four cells without self-reads, as each cell's parents. */
function* graphs() {
  const ids = ["a", "b", "c", "d"];
  const pairs = ids.flatMap((from) =>
    ids.flatMap((to) => (from === to ? [] : [[from, to] as const])),
  );

  for (let bits = 0; bits < 2 ** pairs.length; bits++) {
    const edges = pairs.filter((_, at) => (bits & (1 << at)) !== 0);
    const parents = new Map(
      ids.map((id) => [id, edges.flatMap(([from, to]) => (to === id ? [from] : []))]),
    );
    const above = (id: string) => {
      const found = new Set(parents.get(id));

      for (const parent of found) {
        for (const next of parents.get(parent) ?? []) {
          found.add(next);
        }
      }
      return found;
    };

    yield { ids, parents, above: new Map(ids.map((id) => [id, above(id)])) };
  }
}

it("finds the cycles and an order of every graph of four cells", () => {
  const wrong: Array<unknown> = [];

  for (const { ids, parents, above } of graphs()) {
    const cyclic = ids.filter((id) => above.get(id)?.has(id));
    const found = Graph.cycles(parents);
    const cells = Object.fromEntries(
      ids.map((id) => [
        id,
        {
          defs: [],
          refs: [],
          parents: (parents.get(id) ?? []).map((parent) =>
            Protocol.Schemas.CellId.make(parent),
          ),
          diagnostics: [],
        },
      ]),
    );
    const order = Graph.topological({ cells }, new Set(ids), ids);
    const isOrdered = ids.every((id) =>
      parents
        .get(id)
        ?.every(
          (parent) =>
            above.get(parent)?.has(id) === true ||
            order.indexOf(parent) < order.indexOf(id),
        ),
    );
    const areConnected = found.every((members) =>
      members.every((id) => members.every((other) => above.get(id)?.has(other))),
    );

    if (
      found.flat().toSorted().join() !== cyclic.join() ||
      !areConnected ||
      order.toSorted().join() !== ids.join() ||
      !isOrdered
    ) {
      wrong.push({ parents, found, order });
    }
  }
  expect(wrong).toEqual([]);
});

it("plans runs that leave every cell they evaluate current", () => {
  const wrong: Array<unknown> = [];

  for (const { ids, parents, above } of graphs()) {
    if (ids.some((id) => above.get(id)?.has(id))) {
      continue;
    }
    const cells = Object.fromEntries(
      ids.map((id) => [id, `${id} <- ${(parents.get(id) ?? []).join(" ")}`]),
    );
    const notebook = document(cells);
    const graph = Graph.analyze(notebook, parse, options);
    const all = Graph.topological(graph, new Set(ids), ids);

    for (let bits = 1; bits < 2 ** ids.length; bits++) {
      const requested = ids.filter((_, at) => (bits & (1 << at)) !== 0);

      for (const mode of ["lazy", "autorun"] as const) {
        for (const hasRun of [false, true]) {
          const results = new Graph.Results();
          const evaluate = (planned: ReadonlyArray<string>) => {
            for (const id of planned) {
              const cell = notebook.cells.get(id);

              if (cell !== undefined) {
                const inputs = results.inputs(parents.get(id) ?? []);
                results.bind(id, cell, Ids.execution());
                results.succeed(cell, inputs);
              }
            }
          };
          if (hasRun) {
            evaluate(all);
          }
          const planned = Graph.plan(
            {
              document: notebook,
              cellIds: requested.map((id) => Protocol.Schemas.CellId.make(id)),
            },
            graph,
            results,
            mode,
          ).cells.map((cell) => cell.id);

          results.release(new Set(planned));
          evaluate(planned);
          const isCurrent = results.currency(notebook, graph);

          if (
            !planned.every(isCurrent) ||
            !requested.every((id) => planned.some((cell) => cell === id))
          ) {
            wrong.push({ cells, requested, mode, hasRun, planned });
          }
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

it("runs a manual cell only when a run names it, and nothing that would wait for it unasked", () => {
  const wrong: Array<unknown> = [];

  for (const { ids, parents, above } of graphs()) {
    if (ids.some((id) => above.get(id)?.has(id))) {
      continue;
    }
    const notebook = document(
      Object.fromEntries(
        ids.map((id) => [id, `${id} <- ${(parents.get(id) ?? []).join(" ")}`]),
      ),
    );

    for (const manual of ids) {
      const graph = Graph.analyze(
        notebook,
        (code) => ({
          ...parse(code),
          manual: code.startsWith(manual) ? "sends a POST request" : null,
        }),
        options,
      );

      for (const requested of ids) {
        for (const hasRun of [false, true]) {
          const results = new Graph.Results();
          const isBelow = (id: string) => above.get(id)?.has(manual) === true;

          for (const cell of hasRun ? notebook.cells.values() : []) {
            results.bind(cell.id, cell, Ids.execution());
          }
          for (const cell of hasRun ? notebook.cells.values() : []) {
            results.succeed(cell, results.inputs(parents.get(cell.id) ?? []));
          }
          const { cells, waiting } = Graph.plan(
            { document: notebook, cellIds: [Protocol.Schemas.CellId.make(requested)] },
            graph,
            results,
            "autorun",
          );
          const planned = new Set<string>(cells.map(({ id }) => id));
          // Naming the manual cell runs it. Otherwise it is stale without a result, or
          // once the run reaches a cell that it reads.
          const isStale =
            requested !== manual &&
            (!hasRun || [...planned].some((id) => above.get(manual)?.has(id)));
          const skips = cells.filter(
            ({ id }) =>
              waiting.has(id) ||
              [...waiting.keys()].some((on) => above.get(id)?.has(on)),
          );

          if (
            (planned.has(manual) && requested !== manual) ||
            // Only what the run names can wait, or what that needs.
            skips.some(
              ({ id }) => id !== requested && !above.get(requested)?.has(id),
            ) ||
            skips.length > 0 !== (isStale && isBelow(requested)) ||
            // Every other cell below the requested one runs, unless it would wait.
            ids.some(
              (id) =>
                above.get(id)?.has(requested) === true &&
                planned.has(id) !==
                  (id !== manual &&
                    !(isStale && isBelow(id)) &&
                    !(isStale && isBelow(requested))),
            )
          ) {
            wrong.push({ parents, manual, requested, hasRun, planned, waiting });
          }
        }
      }
    }
  }
  expect(wrong.slice(0, 3)).toEqual([]);
});
