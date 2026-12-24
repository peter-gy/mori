import { describe, expect, it } from "@effect/vitest";
import * as Document from "@mori/core/Document";
import { Schemas } from "@mori/protocol/Schemas";
import type { CellOutput, DocumentOutput } from "@mori/protocol/Schemas";
import { Arbitrary, Result, Schema } from "effect";
import * as Edit from "../src/Edit.ts";

const config = { column: null, disabled: false, hide_code: true, expand_output: false };

const cell = (id: string, code: string | null, name = id): CellOutput => ({
  id,
  notebook_id: "n1",
  code,
  name,
  config,
  etag: `etag-${id}`,
  code_fingerprint: `fp-${id}`,
  version: 1,
});

const document = (order: ReadonlyArray<string>): DocumentOutput => ({
  notebook_id: "n1",
  order,
  app_config: {},
  etag: "doc-1",
  saved_etag: "doc-1",
  order_etag: "order-1",
  app_config_etag: "cfg-1",
  version: 1,
});

const state = (
  cells: ReadonlyArray<CellOutput>,
  order = cells.map((entry) => entry.id),
): Edit.Observed => ({
  cells: new Map(cells.map((entry) => [entry.id, entry])),
  document: document(order),
  syntax: null,
});

const notebook = state([
  cell("a", "a = 1"),
  cell("b", "growth = 0.08", "growth"),
  cell("c", "c = a + growth"),
]);
const everything = Edit.read(notebook);

const planned = (
  changes: ReadonlyArray<Edit.Change>,
  observed: Edit.Read = everything,
  on: Edit.Observed = notebook,
) => {
  const result = Edit.plan(on, observed, changes);
  if (Result.isFailure(result)) {
    throw new Error(`${result.failure.reason}: ${result.failure.message}`);
  }
  return result.success.changes;
};

const refusal = (
  changes: ReadonlyArray<Edit.Change>,
  observed: Edit.Read = everything,
  on: Edit.Observed = notebook,
) => {
  const result = Edit.plan(on, observed, changes);
  return Result.isFailure(result) ? result.failure.reason : null;
};

/** What a client that follows a host holds of a document. */
const observed = (at: Document.State): Edit.Observed => ({
  cells: new Map(
    [...at.cells].map(([key, entry]) => [key, Document.cellRecord(at, entry)]),
  ),
  document: Document.record(at),
  syntax: null,
});

describe("Edit.plan from a state and a read of two revisions", () => {
  const id = Schemas.CellId.make("a");
  const first = Document.make({
    notebookId: Schemas.NotebookId.make("n1"),
    cells: [{ id, code: "a = 1" }],
  });
  const edited = Document.apply(first, [
    {
      kind: "replace_cell",
      base_etag: Schemas.Etag.make("*"),
      cell: { id, code: "a = 2" },
    },
  ]);
  const second = edited._tag === "Applied" ? edited.state : first;
  const sent = (on: Document.State, read: Document.State, change: Edit.Change) =>
    Document.apply(
      second,
      Schema.decodeUnknownSync(Schemas.EditRequest)({
        changes: planned([change], Edit.read(observed(read)), observed(on)),
      }).changes,
    );
  const renames = { kind: "replace_cell", cell: { id: "a", name: "total" } } as const;

  it.each([
    ["the read is newer, as after an accepted edit", first, second],
    ["the read is older, as for a draft", second, first],
  ])("never writes back what a change left out when %s", (_, on, read) => {
    expect(sent(on, read, renames)._tag).toBe("Stale");
  });

  it("writes a whole cell over the revision the caller read", () => {
    const whole = { id: "a", code: "a = 3", name: "total", config };
    expect(sent(first, second, { kind: "replace_cell", cell: whole })._tag).toBe(
      "Applied",
    );
  });
});

describe("Edit.plan", () => {
  it("keeps the code, name, and settings a replacement leaves out", () => {
    expect(
      planned([
        { kind: "replace_cell", cell: { id: "b", config: { disabled: true } } },
      ]),
    ).toEqual([
      {
        kind: "replace_cell",
        base_etag: "etag-b",
        cell: {
          id: "b",
          code: "growth = 0.08",
          name: "growth",
          config: { ...config, disabled: true },
        },
      },
    ]);
  });

  it("places an anchored cell with one set_order against the read order", () => {
    expect(
      planned([{ kind: "create_cell", cell: { id: "k1", code: "k = 1" }, after: "a" }]),
    ).toEqual([
      { kind: "create_cell", cell: { id: "k1", code: "k = 1", name: "_", config: {} } },
      { kind: "set_order", base_etag: "order-1", order: ["a", "k1", "b", "c"] },
    ]);
    expect(
      planned([{ kind: "create_cell", cell: { id: "k1", code: "k = 1" } }]),
    ).toEqual([
      { kind: "create_cell", cell: { id: "k1", code: "k = 1", name: "_", config: {} } },
    ]);
  });

  it("rewrites a source parameter in place", () => {
    expect(
      planned([{ kind: "set_parameter", cell: "b", name: "growth", value: 0.09 }]),
    ).toEqual([
      {
        kind: "replace_cell",
        base_etag: "etag-b",
        cell: { id: "b", code: "growth = 0.09", name: "growth", config },
      },
    ]);
    expect(
      refusal([{ kind: "set_parameter", cell: "b", name: "growth", value: "fast" }]),
    ).toBe("parameter-mismatch");
    expect(
      refusal([{ kind: "set_parameter", cell: "a", name: "growth", value: 1 }]),
    ).toBe("unknown-parameter");
  });

  it("refuses what the caller did not read, or cannot name", () => {
    const blind: Edit.Read = { cells: {}, order: null, appConfig: null };
    expect(refusal([{ kind: "delete_cell", id: "a" }], blind)).toBe("unread");
    expect(
      refusal([{ kind: "create_cell", cell: { code: "x" }, before: "a" }], blind),
    ).toBe("unread");
    expect(
      refusal([{ kind: "delete_cell", id: "a", base_etag: "*" }], blind),
    ).toBeNull();
    expect(refusal([{ kind: "delete_cell", id: "z" }])).toBe("unknown-cell");
  });

  it("writes only to the cell an id names, never to one a name or variable matches", () => {
    expect(refusal([{ kind: "delete_cell", id: "growth" }])).toBe("unknown-cell");
    expect(
      refusal([{ kind: "replace_cell", cell: { id: "growth", code: "growth = 1" } }]),
    ).toBe("unknown-cell");
    expect(
      refusal([{ kind: "create_cell", cell: { code: "x" }, after: "growth" }]),
    ).toBe("unknown-cell");
  });

  it("reads a cell's etag only from the read's own entries", () => {
    const odd = state([cell("constructor", "x = 1"), cell("toString", "y = 1")]);
    const blind: Edit.Read = { cells: {}, order: "order-1", appConfig: null };
    expect(refusal([{ kind: "delete_cell", id: "constructor" }], blind, odd)).toBe(
      "unread",
    );
    expect(refusal([{ kind: "delete_cell", id: "toString" }], blind, odd)).toBe(
      "unread",
    );
    expect(
      planned([{ kind: "delete_cell", id: "toString" }], Edit.read(odd), odd),
    ).toEqual([{ kind: "delete_cell", id: "toString", base_etag: "etag-toString" }]);
  });

  it("sends an order as given, so the host judges ids a peer removed", () => {
    expect(planned([{ kind: "set_order", order: ["c", "gone", "a"] }])).toEqual([
      { kind: "set_order", base_etag: "order-1", order: ["c", "gone", "a"] },
    ]);
  });

  it("refuses to place a new cell beside an explicit order or outside the order", () => {
    const anchored: Edit.Change = {
      kind: "create_cell",
      cell: { id: "k", code: "k = 1" },
      after: "a",
    };
    const order: Edit.Change = { kind: "set_order", order: ["c", "b", "a"] };
    expect(refusal([order, anchored])).toBe("conflicting-changes");
    expect(refusal([anchored, order])).toBe("conflicting-changes");
    const loose = state([cell("a", "a = 1"), cell("b", "b = 1")], ["a"]);
    const result = Edit.plan(loose, Edit.read(loose), [
      { kind: "create_cell", cell: { code: "k = 1" }, after: "b" },
    ]);
    expect(Result.isFailure(result) && result.failure.message).toBe(
      "Cell b is not in the document order, so a new cell cannot go beside it.",
    );
  });

  it("never substitutes code for withheld source", () => {
    const withheld = state([cell("h", null)]);
    expect(
      refusal(
        [{ kind: "replace_cell", cell: { id: "h", config: { hide_code: false } } }],
        Edit.read(withheld),
        withheld,
      ),
    ).toBe("withheld-code");
    expect(
      planned([{ kind: "delete_cell", id: "h" }], Edit.read(withheld), withheld),
    ).toEqual([{ kind: "delete_cell", id: "h", base_etag: "etag-h" }]);
  });

  it("refuses an order that names a cell the edit deletes", () => {
    expect(
      refusal([
        { kind: "delete_cell", id: "a" },
        { kind: "set_order", order: ["a", "b", "c"] },
      ]),
    ).toBe("conflicting-changes");
  });

  const candidates: ReadonlyArray<Edit.Change> = [
    { kind: "replace_cell", cell: { id: "a", code: "a = 2" } },
    { kind: "replace_cell", cell: { id: "b", name: "rate" }, base_etag: "draft" },
    { kind: "set_parameter", cell: "b", name: "growth", value: 0.1 },
    { kind: "delete_cell", id: "c" },
    { kind: "delete_cell", id: "a", base_etag: "*" },
    { kind: "create_cell", cell: { id: "k1", code: "k = 1" } },
    { kind: "create_cell", cell: { id: "k2", code: "k = 2" }, after: "a" },
    { kind: "create_cell", cell: { id: "k3", code: "k = 3" }, before: "c" },
    { kind: "set_order", order: ["c", "b", "a"] },
  ];
  const change = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(
        Schema.isBetween({ minimum: 0, maximum: candidates.length - 1 }),
      ),
    ),
    (index) => candidates[index] ?? { kind: "delete_cell", id: "a" },
  );

  it.prop(
    "names an observed or given etag on every change, and orders only what it places",
    { changes: Arbitrary.array(change, { minLength: 1, maxLength: 4 }) },
    ({ changes }) => {
      const result = Edit.plan(notebook, everything, changes);
      if (Result.isFailure(result)) {
        expect(Schema.is(Edit.InvalidEditError)(result.failure)).toBe(true);
        return;
      }
      const request = result.success.changes;
      // Planning again gives the same request, so a retry may resend either.
      expect(Edit.plan(notebook, everything, changes)).toEqual(result);

      for (const entry of request) {
        if (entry.kind === "replace_cell" || entry.kind === "delete_cell") {
          const id = entry.kind === "delete_cell" ? entry.id : entry.cell.id;
          const given = changes.flatMap((intent) =>
            intent.kind !== "create_cell" && intent.base_etag !== undefined
              ? [intent.base_etag]
              : [],
          );
          expect([everything.cells[id], ...given]).toContain(entry.base_etag);
        }
      }
      const orders = request.filter((entry) => entry.kind === "set_order");
      const explicit = changes.some((intent) => intent.kind === "set_order");
      const anchored = changes.some(
        (intent) =>
          intent.kind === "create_cell" &&
          (intent.after !== undefined || intent.before !== undefined),
      );
      expect(orders.length).toBe(explicit || anchored ? 1 : 0);
      if (!explicit && anchored) {
        expect(request.at(-1)).toMatchObject({
          kind: "set_order",
          base_etag: "order-1",
        });
      }
    },
  );
});

describe("a cell created again under the id its caller chose", () => {
  for (const place of [{}, { after: "a" }, { before: "c" }]) {
    it(`stays where it is, placed ${JSON.stringify(place)}`, () => {
      expect(
        planned([{ kind: "create_cell", cell: { id: "b", code: "b = 2" }, ...place }]),
      ).toEqual([
        {
          kind: "create_cell",
          cell: { id: "b", code: "b = 2", name: "_", config: {} },
        },
      ]);
    });
  }

  it("leaves the order to the new cells beside it", () => {
    const changes = planned([
      { kind: "create_cell", cell: { id: "a", code: "a = 1" }, after: "c" },
      { kind: "create_cell", cell: { id: "d", code: "d = 4" }, after: "a" },
    ]);
    expect(changes.at(-1)).toEqual({
      kind: "set_order",
      base_etag: "order-1",
      order: ["a", "d", "b", "c"],
    });
  });

  it("is refused twice in one edit", () => {
    const create = { kind: "create_cell", cell: { id: "d", code: "d = 4" } } as const;
    expect(refusal([create, create])).toBe("conflicting-changes");
  });
});
