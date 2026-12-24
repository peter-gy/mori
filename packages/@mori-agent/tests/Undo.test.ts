/** What an undo puts back, and what it cannot. */
import * as Edit from "@mori/clients/Edit";
import * as Document from "@mori/core/Document";
import * as Canvas from "@mori/protocol/Canvas";
import { Schemas } from "@mori/protocol/Schemas";
import { expect, it } from "@effect/vitest";
import { Result } from "effect";
import * as Undo from "../src/Undo.ts";
import * as Revisions from "../src/internal/revisions.ts";

it("names a secret the host masks in place of sending the mask back", () => {
  const before = {
    ai: {
      open_ai: { api_key: "********", model: "small" },
      custom: { x: ["********"] },
    },
  };
  expect(
    Undo.configuration(before, [
      ["ai", "open_ai", "api_key"],
      ["ai", "open_ai", "model"],
      ["ai", "custom"],
      ["display", "theme"],
    ]),
  ).toEqual({
    undo: {
      set: [{ path: ["ai", "open_ai", "model"], value: "small" }],
      unset: [["display", "theme"]],
    },
    lost: ["ai.open_ai.api_key", "ai.custom"],
  });
});

const state = (cells: ReadonlyArray<readonly [string, string | null]>) => {
  const document = Document.make({
    notebookId: Schemas.NotebookId.make("n1"),
    cells: cells.map(([id, code]) => ({
      id: Schemas.CellId.make(id),
      code: code ?? "",
    })),
  });

  return {
    cells: new Map(
      [...document.cells.values()].map((cell, index) => [
        String(cell.id),
        { ...Document.cellRecord(document, cell), code: cells[index]?.[1] ?? null },
      ]),
    ),
    document: Document.record(document),
    syntax: null,
  };
};

type State = ReturnType<typeof state>;

/** The code each cell has once a host applied planned `changes` in order. */
function applied(before: State, planned: ReturnType<typeof plan>) {
  const codes = new Map([...before.cells].map(([id, { code }]) => [id, code]));
  let order: Array<string> = [...before.document.order];

  for (const change of planned) {
    switch (change.kind) {
      case "create_cell":
        codes.set(change.cell.id, change.cell.code);
        order.push(change.cell.id);
        break;
      case "replace_cell":
        codes.set(change.cell.id, change.cell.code);
        break;
      case "delete_cell":
        order = order.filter((id) => id !== change.id);
        break;
      case "set_order":
        order = [...change.order];
        break;
    }
  }
  return order.map((id) => [id, codes.get(id) ?? null] as const);
}

const plan = (before: State, changes: ReadonlyArray<Edit.Change>) =>
  Result.getOrThrow(Edit.plan(before, Edit.read(before), changes)).changes;

/** What a host answers to an edit that left the notebook as `after`. */
const answered = ({ cells, document }: State) => ({
  cells: Object.fromEntries([...cells].map(([id, { etag }]) => [id, { etag }])),
  document,
});

/** The notebook after `changes` and then their undo. */
const undone = (before: State, changes: ReadonlyArray<Edit.Change>) => {
  const sent = plan(before, changes);
  const after = state(applied(before, sent));

  return applied(
    after,
    plan(after, Undo.cells(before, changes, sent, answered(after))),
  );
};

it("puts back a parameter as it was written", () => {
  for (const [written, value] of [
    ["4", 4.5],
    ["1_000", 2],
    ["0.10", 0.2],
    [String.raw`"\\ and \t"`, "plain"],
  ] as const) {
    const cells = [["n", `n = ${written}`]] as const;

    expect(
      undone(state(cells), [{ kind: "set_parameter", cell: "n", name: "n", value }]),
    ).toEqual(cells);
  }
});

it("puts back every group of deleted, added, and moved cells", () => {
  const cells = [
    ["a", "1"],
    ["b", "2"],
    ["c", "3"],
  ] as const;
  const ids = cells.map(([id]) => id);

  for (let bits = 0; bits < 2 ** ids.length; bits++) {
    const gone = ids.filter((_, at) => (bits & (1 << at)) !== 0);
    const kept = ids.filter((id) => !gone.includes(id));
    const deletes = gone.map((id) => ({ kind: "delete_cell", id }) as const);
    const create = { kind: "create_cell", cell: { id: "new", code: "4" } } as const;

    for (const changes of [
      deletes,
      [create, ...deletes],
      [...deletes, create],
      [create, ...deletes, { kind: "set_order", order: ["new", ...kept.toReversed()] }],
      ...kept.map((after) => [{ ...create, after }, ...deletes]),
    ] satisfies ReadonlyArray<ReadonlyArray<Edit.Change>>) {
      expect(undone(state(cells), changes)).toEqual(cells);
    }
  }
});

it("puts a deleted cell back when the one above it cannot come back", () => {
  const before = state([
    ["a", "1"],
    ["secret", null],
    ["c", "3"],
  ]);

  expect(
    undone(before, [
      { kind: "delete_cell", id: "secret" },
      { kind: "delete_cell", id: "c" },
    ]),
  ).toEqual([
    ["a", "1"],
    ["c", "3"],
  ]);
});

const at = (x: number) => ({ x, y: 0 });

const frame = (id: string, title = id) => ({ id, title, layout: "a" });

it("puts back the frames and places a patch changed", () => {
  const before: Canvas.Canvas = {
    ...Canvas.empty,
    positions: { a: at(1), "frame:g": at(2) },
    frames: [frame("f"), frame("g")],
  };

  for (const patch of [
    { positions: { a: null, constructor: at(3), "frame:f": at(4) } },
    { remove_frames: ["g"] },
    {
      remove_frames: ["g"],
      frames: [frame("g", "again")],
      positions: { "frame:g": at(5) },
    },
    { frames: [frame("f", "new"), frame("h")], positions: { "frame:h": at(6) } },
    { arrangement: "free" as const, positions: { a: at(7) } },
  ] satisfies ReadonlyArray<Canvas.Patch>) {
    const after = Canvas.apply(before, patch);

    expect(Canvas.apply(after, Undo.canvas(before, patch))).toEqual(before);
  }
});

it("asks for a read of a cell named like an inherited property", () => {
  const known = { cells: {}, parameters: {}, order: null, version: 1, document: null };

  for (const id of ["constructor", "toString", "__proto__"]) {
    for (const change of [
      { kind: "delete_cell", id },
      { kind: "set_parameter", cell: id, name: "n", value: 1 },
    ] as const) {
      expect(Revisions.pinned(known, [change])).toEqual([change]);
    }
  }
});

it("puts back a cell's name and settings and leaves its code alone", () => {
  const before = state([["a", "1"]]);
  const change = {
    kind: "replace_cell",
    cell: { id: "a", name: "rate", config: { hide_code: true, column: 2 } },
  } as const;
  const sent = plan(before, [change]);
  const made = Document.make({
    notebookId: Schemas.NotebookId.make("n1"),
    cells: sent.flatMap((each) =>
      each.kind === "replace_cell"
        ? [{ ...each.cell, id: Schemas.CellId.make(each.cell.id) }]
        : [],
    ),
  });
  const cell = made.cells.get("a");
  if (cell === undefined) {
    throw new Error("The edit left no cell");
  }
  const after = {
    ...before,
    cells: new Map([
      ["a", { ...Document.cellRecord(made, cell), code: "typed since" }],
    ]),
  };

  const [back] = plan(after, Undo.cells(before, [change], sent, answered(after)));
  const was = before.cells.get("a");
  expect(back).toMatchObject({
    kind: "replace_cell",
    cell: { name: was?.name, config: was?.config, code: "typed since" },
  });
});
