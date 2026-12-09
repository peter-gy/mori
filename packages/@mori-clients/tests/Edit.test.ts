import { Schemas } from "@mori/protocol/Schemas";
import type { CellOutput, DocumentOutput } from "@mori/protocol/Schemas";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import * as Edit from "../src/Edit.ts";

const makeCell = (id: string, overrides: Partial<CellOutput> = {}): CellOutput => ({
  id,
  notebook_id: "n1",
  code: `${id} = 1`,
  name: id,
  config: {
    column: null,
    disabled: false,
    hide_code: false,
    expand_output: false,
  },
  etag: `etag-${id}`,
  code_fingerprint: `fp-${id}`,
  version: 1,
  ...overrides,
});

const makeDocument = (order: ReadonlyArray<string>): DocumentOutput => ({
  notebook_id: "n1",
  order,
  app_config: {},
  etag: "doc-1",
  saved_etag: "doc-1",
  order_etag: "order-1",
  app_config_etag: "cfg-1",
  version: 1,
});

describe("Edit.build", () => {
  it("compiles updates, inserts with placement, and removals into one atomic edit", () => {
    const a = makeCell("a");
    const b = makeCell("b");
    const doc = makeDocument(["a", "b"]);

    const request = Edit.build(
      "n1",
      new Set(["a", "b"]),
      (tx) => {
        tx.update(a, { code: "a = 2", config: { hide_code: true } });
        const inserted = tx.insert(
          { code: "mid = a + 1", name: "mid" },
          { after: "a" },
        );
        tx.update(inserted, { code: "mid = a + 2" });
        tx.remove(b);
      },
      doc,
    );

    expect(request.changes).toHaveLength(4);
    expect(request.changes[0]).toMatchObject({
      kind: "replace_cell",
      base_etag: "etag-a",
      cell: {
        id: "a",
        code: "a = 2",
        name: "a",
        config: { hide_code: true, disabled: false },
      },
    });
    expect(request.changes[1]).toMatchObject({
      kind: "create_cell",
      cell: { code: "mid = a + 2", name: "mid" },
    });
    const createdId =
      request.changes[1]?.kind === "create_cell" ? request.changes[1].cell.id : "";
    expect(createdId).toHaveLength(4);
    expect(request.changes[2]).toEqual({
      kind: "delete_cell",
      id: Schemas.CellId.make("b"),
      base_etag: Schemas.Etag.make("etag-b"),
    });
    expect(request.changes[3]).toEqual({
      kind: "set_order",
      base_etag: Schemas.Etag.make("order-1"),
      order: [Schemas.CellId.make("a"), Schemas.CellId.make(createdId)],
    });
  });

  it("cancels a newly inserted cell cleanly when removed in the same transaction", () => {
    const doc = makeDocument(["a"]);
    const request = Edit.build(
      "n1",
      new Set(["a"]),
      (tx) => {
        const temp = tx.insert({ code: "temp = 1" }, { before: "a" });
        tx.remove(temp);
      },
      doc,
    );

    expect(request.changes).toEqual([]);
  });

  it("rejects invalid transactions with InvalidEditError", () => {
    const a = makeCell("a");
    const otherNotebook = makeCell("x", { notebook_id: "n2" });
    const withheld = makeCell("w", { code: null });
    const doc = makeDocument(["a"]);

    const run = (fn: Edit.EditCallback, document: DocumentOutput | null = doc) =>
      Effect.runSync(
        Edit.buildEffect("n1", new Set(["a"]), fn, document).pipe(Effect.flip),
      );

    expect(run((tx) => tx.update(otherNotebook, { code: "1" }))).toMatchObject({
      _tag: "InvalidEditError",
      message: "The cell belongs to another notebook.",
    });

    expect(run((tx) => tx.update(withheld, { name: "renamed" }))).toMatchObject({
      _tag: "InvalidEditError",
      message: "Supply code when the host withholds source.",
    });

    expect(
      run((tx) => {
        tx.remove(a);
        tx.update(a, { code: "2" });
      }),
    ).toMatchObject({
      _tag: "InvalidEditError",
      message: "The cell was deleted in this transaction.",
    });

    expect(
      run((tx) => {
        tx.insert({ code: "x = 1" }, { before: "a", after: "a" });
      }),
    ).toMatchObject({
      _tag: "InvalidEditError",
      message: "Specify either before or after.",
    });

    expect(
      run((tx) => {
        tx.reorder(doc, ["a", "a"]);
      }),
    ).toMatchObject({
      _tag: "InvalidEditError",
      message: "The order contains duplicate cell IDs.",
    });

    expect(
      run((tx) => {
        tx.insert({ code: "x = 1" }, { after: "missing" });
      }),
    ).toMatchObject({
      _tag: "InvalidEditError",
      message: "The placement anchor is unavailable.",
    });

    expect(
      run((tx) => {
        tx.insert({ code: "x = 1" }, { after: "a" });
      }, null),
    ).toMatchObject({
      _tag: "InvalidEditError",
      message: "Placing a cell requires an observed document order.",
    });

    const asyncCallback = (async () => {}) as Edit.EditCallback;
    const asyncResult = Effect.runSync(
      Edit.buildEffect("n1", new Set(["a"]), asyncCallback, doc).pipe(Effect.flip),
    );
    expect(Schema.is(Edit.InvalidEditError)(asyncResult)).toBe(true);
    expect(asyncResult.message).toBe("The edit callback must be synchronous.");
  });

  it("prevents using a transaction handle after the callback returns", () => {
    let leaked: Edit.Transaction | undefined;
    Edit.build(
      "n1",
      new Set(),
      (tx) => {
        leaked = tx;
      },
      null,
    );
    expect(() => leaked?.insert({ code: "1" })).toThrowError(Edit.InvalidEditError);
  });
});
