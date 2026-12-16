import { expect, it } from "@effect/vitest";
import * as Document from "../src/Document.ts";
import * as Graph from "../src/Graph.ts";
import * as Protocol from "../src/Protocol.ts";

const words = (text: string) => text.split(" ").filter((word) => word !== "");

/**
 * Reads a cell written as `defines <- reads`, such as `total <- price tax`, or as the
 * forms `load name`, `export name`, and `live name`.
 */
const parse = (code: string): Graph.Cell => {
  const [form, name = ""] = code.split(" ");

  if (form === "load" || form === "export") {
    return {
      defs: form === "load" ? [name] : [],
      reads: form === "export" ? [name] : [],
      error: null,
      form:
        form === "load"
          ? { kind: "load", name, handle: null }
          : { kind: "export", name },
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
  transfer: "mori.load and mori.export",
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

it("refuses import and export forms on a host without a spool", () => {
  expect(analyze({ a: "export x" }).a?.diagnostics).toEqual([
    expect.objectContaining({
      kind: "spool-unavailable",
      message: "This host has no spool, so mori.load and mori.export cannot run here",
    }),
  ]);
  expect(analyze({ a: "export x" }, true).a?.diagnostics).toEqual([]);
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
