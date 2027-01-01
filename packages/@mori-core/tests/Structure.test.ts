/** What clients may edit in a document whose cells are fixed. */
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Host from "../src/Host.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Protocol from "../src/Protocol.ts";
import { cell, cellId, project, projectId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const any = "*";
const named = { ...cell("a", "1"), name: "prices", config: { hide_code: true } };
const replaceA: Protocol.Change = {
  kind: "replace_cell",
  base_etag: any,
  cell: { ...named, code: "2" },
};

const open = Effect.gen(function* () {
  const host = yield* Host.make();
  const { backend } = MockBackend.make();
  yield* host.addProject(project, { backend });
  const notebook = yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make("n1"),
    name: "Prices",
    structure: "fixed",
    cells: [named, cell("b", "1")],
    backend,
  });
  const edit = (...changes: ReadonlyArray<Protocol.Change>) =>
    host.edit({ key: null, notebookId: "n1", body: { changes } });

  return { notebook, edit };
});

it.effect("replaces the code of its cells", () =>
  Effect.gen(function* () {
    const { notebook, edit } = yield* open;
    yield* edit(replaceA);

    expect((yield* notebook.document).cells.get("a")).toMatchObject({
      code: "2",
      name: "prices",
      config: { hide_code: true },
    });
  }),
);

it.effect.each<readonly [string, Protocol.Change]>([
  ["adds a cell", { kind: "create_cell", cell: cell("c", "") }],
  ["deletes a cell", { kind: "delete_cell", id: cellId("b"), base_etag: any }],
  [
    "moves a cell",
    { kind: "set_order", order: [cellId("b"), cellId("a")], base_etag: any },
  ],
  [
    "renames a cell",
    { kind: "replace_cell", base_etag: any, cell: { ...named, name: "costs" } },
  ],
  [
    "configures a cell",
    {
      kind: "replace_cell",
      base_etag: any,
      cell: { ...named, config: { hide_code: true, disabled: true } },
    },
  ],
])("refuses a whole edit that %s", ([, change]) =>
  Effect.gen(function* () {
    const { notebook, edit } = yield* open;
    const before = yield* notebook.document;

    expect(yield* Effect.flip(edit(replaceA, change))).toMatchObject({
      _tag: "ForbiddenProblem",
    });
    expect(yield* notebook.document).toBe(before);
  }),
);

it.effect("finds an edit of a cell it lacks stale", () =>
  Effect.gen(function* () {
    const { edit } = yield* open;

    expect(
      yield* Effect.flip(
        edit({ kind: "replace_cell", base_etag: any, cell: cell("gone", "") }),
      ),
    ).toMatchObject({ _tag: "PreconditionFailedProblem" });
  }),
);

it.effect("lets the program that holds it change anything", () =>
  Effect.gen(function* () {
    const { notebook } = yield* open;
    yield* notebook.edit([{ kind: "create_cell", cell: cell("c", "") }], null);

    expect([...(yield* notebook.document).cells.keys()]).toEqual(["a", "b", "c"]);
  }),
);
