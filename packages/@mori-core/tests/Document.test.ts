import { describe, expect, it } from "@effect/vitest";
import * as Document from "../src/Document.ts";
import { Schemas } from "../src/Protocol.ts";
import { cell, cellId } from "./fixtures.ts";

const notebookId = Schemas.NotebookId.make("n1");

const make = () =>
  Document.make({
    notebookId,
    cells: [
      cell("c1", "import marimo as mo"),
      cell("c3", "x = 21"),
      cell("k7f2", "y = x * 2"),
    ],
    appConfig: { width: "full" },
  });

const applied = (result: ReturnType<typeof Document.apply>) => {
  if (result._tag !== "Applied") {
    throw new Error(`Expected an applied edit, got ${result._tag}`);
  }

  return result;
};

describe("etags", () => {
  // Values from marimo's protocol fixtures, which its reference host produced.
  it("matches marimo's cell, order, and app config etags", () => {
    const state = Document.make({
      notebookId,
      cells: [
        cell("c1", "import marimo as mo"),
        cell("c3", "x = 21"),
        { ...cell("k7f2", "y = x * 2"), config: { hide_code: true } },
      ],
      appConfig: { width: "full" },
    });

    expect(state.cells.get("c3")?.etag).toBe("5cf78587dcf22d8d");
    expect(state.orderEtag).toBe("b9c412c2d7d63161");
    expect(state.appConfigEtag).toBe("283513048dfeb45b");
    expect(state.etag).toBe("e59d9c2af02f5814");
  });

  it("normalizes line endings before deriving etags", () => {
    const crlf = Document.make({
      notebookId,
      cells: [cell("a", "x = 1\r\ny = 2\rz = 3")],
    });

    const lf = Document.make({ notebookId, cells: [cell("a", "x = 1\ny = 2\nz = 3")] });
    expect(crlf.cells.get("a")?.code).toBe("x = 1\ny = 2\nz = 3");
    expect(crlf.etag).toBe(lf.etag);
  });

  it("starts at version 1 and marks content saved on request", () => {
    expect(make().version).toBe(1);
    expect(make().savedEtag).toBeNull();
    const saved = Document.make({ notebookId, saved: true });
    expect(saved.savedEtag).toBe(saved.etag);
  });
});

describe("apply", () => {
  it("bumps the version and the changed cell's version only", () => {
    const state = make();
    const c3 = state.cells.get("c3");

    const result = applied(
      Document.apply(state, [
        {
          kind: "replace_cell",
          base_etag: c3?.etag ?? "",
          cell: { id: cellId("c3"), code: "x = 22" },
        },
      ]),
    );

    expect(result.state.version).toBe(2);
    expect(result.state.cells.get("c3")?.version).toBe(2);
    expect(result.state.cells.get("c1")?.version).toBe(1);
    expect(result.changed.map((changed) => changed.id)).toEqual(["c3"]);
    expect(result.cells).toEqual({
      c3: {
        etag: result.state.cells.get("c3")?.etag,
        code_fingerprint: result.state.cells.get("c3")?.code_fingerprint,
        version: 2,
      },
    });
  });

  it("creates a cell and places it with the order etag the client read", () => {
    const state = make();

    const result = applied(
      Document.apply(state, [
        { kind: "create_cell", cell: { id: cellId("new"), code: "z = 0" } },
        {
          kind: "set_order",
          base_etag: state.orderEtag,
          order: [cellId("new"), cellId("c1"), cellId("c3"), cellId("k7f2")],
        },
      ]),
    );

    expect(Document.record(result.state).order).toEqual(["new", "c1", "c3", "k7f2"]);
  });

  it("applies nothing when a later change is stale", () => {
    const state = make();

    const result = Document.apply(state, [
      { kind: "delete_cell", id: cellId("c1"), base_etag: "*" },
      {
        kind: "replace_cell",
        base_etag: "0000000000000000",
        cell: { id: cellId("c3"), code: "x = 0" },
      },
    ]);

    expect(result).toEqual({
      _tag: "Stale",
      index: 1,
      cell: Document.cellRecord(state, state.cells.get("c3")!),
      message: "Cell c3 has changed since it was read",
    });
  });

  it("treats a change of a cell the document lacks as stale", () => {
    const result = Document.apply(make(), [
      {
        kind: "replace_cell",
        base_etag: "*",
        cell: { id: cellId("gone"), code: "x = 0" },
      },
    ]);

    expect(result).toEqual({
      _tag: "Stale",
      index: 0,
      cell: null,
      message: "The document has no cell gone",
    });
  });

  it("treats re-creating a cell deleted earlier in the batch as stale", () => {
    const result = Document.apply(make(), [
      { kind: "delete_cell", id: cellId("c1"), base_etag: "*" },
      { kind: "create_cell", cell: { id: cellId("c1"), code: "again" } },
    ]);

    expect(result).toMatchObject({
      _tag: "Stale",
      index: 1,
      message: "Cell c1 already exists",
    });
  });

  it("treats a second create of the same id in one batch as stale", () => {
    const result = Document.apply(make(), [
      { kind: "create_cell", cell: { id: cellId("n"), code: "" } },
      { kind: "create_cell", cell: { id: cellId("n"), code: "" } },
    ]);

    expect(result).toMatchObject({ _tag: "Stale", index: 1, cell: null });
  });

  it("reports a stale order with no cell", () => {
    const result = Document.apply(make(), [
      { kind: "set_order", base_etag: "0000000000000000", order: [] },
    ]);

    expect(result).toEqual({
      _tag: "Stale",
      index: 0,
      cell: null,
      message: "The order of the cells has changed since it was read",
    });
  });

  it("rejects an order that is not a permutation of the cells", () => {
    const state = make();

    for (const order of [
      [cellId("c1"), cellId("c3")],
      [cellId("c1"), cellId("c3"), cellId("c3")],
      [cellId("c1"), cellId("c3"), cellId("missing")],
    ]) {
      expect(
        Document.apply(state, [{ kind: "set_order", base_etag: "*", order }]),
      ).toMatchObject({
        _tag: "Invalid",
        index: 0,
      });
    }
  });

  it("checks a replace against the pre-request etag, not the staged one", () => {
    const state = make();

    const first = applied(
      Document.apply(state, [
        {
          kind: "replace_cell",
          base_etag: "*",
          cell: { id: cellId("c3"), code: "x = 1" },
        },
      ]),
    );

    const result = Document.apply(state, [
      {
        kind: "replace_cell",
        base_etag: "*",
        cell: { id: cellId("c3"), code: "x = 1" },
      },
      {
        kind: "replace_cell",
        base_etag: first.state.cells.get("c3")?.etag ?? "",
        cell: { id: cellId("c3"), code: "x = 2" },
      },
    ]);

    expect(result).toMatchObject({ _tag: "Stale", index: 1 });
  });

  it("keeps the state and version for an edit that changes nothing", () => {
    const state = make();

    const result = applied(
      Document.apply(state, [
        {
          kind: "replace_cell",
          base_etag: "*",
          cell: { id: cellId("c3"), code: "x = 21" },
        },
      ]),
    );

    expect(result.state).toBe(state);
    expect(result.changed).toEqual([]);
    expect(result.cells.c3?.version).toBe(1);
  });

  it("answers null for a cell the edit deleted", () => {
    const result = applied(
      Document.apply(make(), [
        { kind: "delete_cell", id: cellId("k7f2"), base_etag: "*" },
      ]),
    );

    expect(result.removed).toEqual(["k7f2"]);
    expect(result.cells).toEqual({ k7f2: null });
  });
});

describe("replace", () => {
  it("adopts new content and keeps the versions of unchanged cells", () => {
    const state = make();

    const result = Document.replace(state, {
      cells: [cell("c1", "import marimo as mo"), cell("c3", "x = 3")],
      saved: true,
    });

    expect(result.removed).toEqual(["k7f2"]);
    expect(result.state.cells.get("c1")?.version).toBe(1);
    expect(result.state.cells.get("c3")?.version).toBe(2);
    expect(result.state.savedEtag).toBe(result.state.etag);
  });
});

describe("prototype keys", () => {
  it("keeps a cell id named __proto__ as an own key of the edit's cells", () => {
    const state = Document.make({ notebookId: Schemas.NotebookId.make("n1") });

    const result = Document.apply(state, [
      { kind: "create_cell", cell: { id: Schemas.CellId.make("__proto__"), code: "" } },
    ]);

    if (result._tag !== "Applied") {
      throw new Error(result._tag);
    }
    expect(Object.hasOwn(result.cells, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(result.cells)).toBe(Object.prototype);
    expect(Object.keys(result.cells)).toEqual(["__proto__"]);
    // The key survives serialization as data, not as the object's prototype.
    const serialized = JSON.stringify(result.cells);
    expect(Object.keys(JSON.parse(serialized))).toEqual(["__proto__"]);
  });
});
