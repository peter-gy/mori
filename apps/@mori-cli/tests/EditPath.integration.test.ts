/**
 * One edit model across the web view, the agent toolkit, and `mori query`: the same
 * intent against the same read sends the same request, and a change another client
 * made first comes back as the host's current record.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Shell from "@mori/agent/Shell";
import type * as EditPlan from "@mori/clients/Edit";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { TestQuery } from "effect/ui/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as Commands from "../src/Commands.ts";
import { serveHost } from "../src/Serve.ts";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const step of cleanup.splice(0).reverse()) {
    await step();
  }
});

const cells: ReadonlyArray<Protocol.CellInput> = [
  {
    id: Protocol.Schemas.CellId.make("growth"),
    code: "let growth = 8",
    name: "growth",
  },
  {
    id: Protocol.Schemas.CellId.make("forecast"),
    code: "show forecast",
    config: { hide_code: true },
  },
];

/** Serves `notebooks`, each with the same cells, from one mock-backed host. */
async function serve(notebooks: ReadonlyArray<string>, seed = cells) {
  const mock = MockBackend.make();
  const projectId = Protocol.Schemas.ProjectId.make("p1");
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      yield* host.addProject(
        {
          id: projectId,
          name: "Scratch",
          root: null,
          status: "indexed",
          message: null,
          operations: [],
        },
        { backend: mock.backend },
      );
      for (const id of notebooks) {
        yield* host.registerNotebook({
          projectId,
          id: Protocol.Schemas.NotebookId.make(id),
          name: id,
          cells: seed,
          backend: mock.backend,
        });
      }
    }),
  );
  const scope = await Effect.runPromise(Scope.make());
  cleanup.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const served = await Effect.runPromise(
    serveHost({
      host: Layer.provideMerge(seeded, Host.layer()),
      port: 0,
      discovery: false,
    }).pipe(Scope.provide(scope)),
  );
  const reads = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-edit-path-"));
  cleanup.push(() => NodeFs.rm(reads, { recursive: true, force: true }));
  return { ...served, reads: NodePath.join(reads, "reads.json") };
}

type Served = Awaited<ReturnType<typeof serve>>;

/** Records the body of every edit request any client sends. */
function recordEdits() {
  const edits: Array<{ readonly notebook: string; readonly body: unknown }> = [];
  const forward = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const edit = /\/notebooks\/([^/]+)\/edits$/.exec(request.url);
    if (edit !== null && request.method === "POST") {
      edits.push({ notebook: edit[1] ?? "", body: await request.clone().json() });
    }
    return forward(request);
  });
  return edits;
}

/** A session's state once it is live, closing the session after. */
async function observe(served: Served, notebook: string) {
  const session = new Session.NotebookSession(
    Session.connect({ url: served.api, token: served.token }).notebook(notebook),
  );
  try {
    return await session.ready;
  } finally {
    session.close();
  }
}

/** Sends `changes` through the view's Notebook.Edit as a page that shows `shown` does. */
function viewEdit(
  served: Served,
  notebook: string,
  shown: Snapshot.Snapshot,
  changes: ReadonlyArray<EditPlan.Change>,
) {
  const origin = "http://gateway.test";
  const gateway = `${origin}/api/hosts/direct/marimo`;
  // A gateway forwards each request to the host with the host's token.
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    const forwarded = new Request(request.url.replace(gateway, served.api), request);
    forwarded.headers.set("Authorization", `Bearer ${served.token}`);
    return globalThis.fetch(forwarded);
  };
  return Effect.runPromise(
    Notebook.Edit.make({
      target: { host: "direct", notebook },
      read: Snapshot.read(shown),
      changes,
    }).effect.pipe(
      Effect.result,
      Effect.provide(
        Notebook.Edit.layer.pipe(
          Layer.provide(Gateway.layer({ origin, identity: "tab", fetch })),
          Layer.merge(TestQuery.layer()),
        ),
      ),
    ),
  );
}

/** Calls a tool as `mori agent` does, with the reads it keeps between calls. */
async function agent(
  served: Served,
  tool: string,
  input: { readonly notebook: string; readonly [field: string]: Schema.Json },
) {
  return Effect.runPromise(
    Shell.run(
      { name: "edit-path", url: served.api, token: served.token, reads: served.reads },
      [tool, JSON.stringify({ host: "direct", ...input })],
    ),
  );
}

const quiet = () => vi.spyOn(process.stdout, "write").mockImplementation(() => true);

describe("one edit model", () => {
  it("sends the same request for the same intent from the web, the agent, and the CLI", async () => {
    quiet();
    const served = await serve(["web", "agent", "cli"]);
    const shown = Snapshot.fromState(await observe(served, "web"));
    const edits = recordEdits();
    const replace: EditPlan.Change = {
      kind: "replace_cell",
      cell: { id: "growth", code: "let growth = 9" },
    };

    expect((await viewEdit(served, "web", shown, [replace]))._tag).toBe("Success");
    expect(
      (
        await agent(served, "notebook_read", {
          notebook: "agent",
          view: { kind: "cells", cells: ["growth", "forecast"] },
        })
      ).ok,
    ).toBe(true);
    const edited = await agent(served, "notebook_edit", {
      notebook: "agent",
      edit: { kind: "cells", changes: [replace] },
    });
    expect(edited.ok, edited.output).toBe(true);
    await Commands.query(
      { url: served.api, token: served.token, cell: "growth", start: true },
      "cli",
      "let growth = 9",
    );

    expect(edits.map((edit) => edit.notebook)).toEqual(["web", "agent", "cli"]);
    const [web, ...others] = edits.map((edit) => edit.body);
    expect(web).toEqual({
      changes: [
        {
          kind: "replace_cell",
          base_etag: Snapshot.cell(shown, "growth")?.etag,
          cell: {
            id: "growth",
            code: "let growth = 9",
            name: "growth",
            config: {
              column: null,
              disabled: false,
              hide_code: false,
              expand_output: false,
            },
          },
        },
      ],
    });
    expect(others).toEqual([web, web]);

    // An anchored create places the cell with a set_order against the order read.
    const placed = Snapshot.fromState(await observe(served, "web"));
    const create: EditPlan.Change = {
      kind: "create_cell",
      cell: { id: "k1", code: "let k = 1" },
      after: "growth",
    };
    expect((await viewEdit(served, "web", placed, [create]))._tag).toBe("Success");
    expect(
      (
        await agent(served, "notebook_read", {
          notebook: "agent",
          view: { kind: "cells", cells: ["growth", "forecast"] },
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await agent(served, "notebook_edit", {
          notebook: "agent",
          edit: { kind: "cells", changes: [create] },
        })
      ).ok,
    ).toBe(true);
    const [webCreate, agentCreate] = edits.slice(3).map((edit) => edit.body);
    expect(webCreate).toEqual(agentCreate);
    expect(webCreate).toMatchObject({
      changes: [
        { kind: "create_cell", cell: { id: "k1" } },
        { kind: "set_order", order: ["growth", "k1", "forecast"] },
      ],
    });
  }, 60_000);
});

/** Replaces `growth` as a person in another tab would. */
async function peerEdit(served: Served, notebook: string, code: string) {
  const state = await observe(served, notebook);
  const edited = await Session.connect({ url: served.api, token: served.token })
    .notebook(notebook)
    .edit([
      {
        kind: "replace_cell",
        base_etag: state.cells.get("growth")?.etag ?? "",
        cell: { id: "growth", code, name: "growth" },
      },
    ]);
  expect(edited.ok).toBe(true);
}

describe("a change another client made first", () => {
  it("fails the web edit with the cell's current etag and keeps the peer's code", async () => {
    const served = await serve(["n1"]);
    const shown = Snapshot.fromState(await observe(served, "n1"));
    await peerEdit(served, "n1", "let growth = 10");

    const result = await viewEdit(served, "n1", shown, [
      { kind: "replace_cell", cell: { id: "growth", code: "let growth = 11" } },
    ]);
    const now = (await observe(served, "n1")).cells.get("growth");
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { status: 412, cell: "growth", current: now?.etag },
    });
    expect(now?.code).toBe("let growth = 10");
  });

  it("fails the agent edit with the host's current cell", async () => {
    const served = await serve(["n1"]);
    expect(
      (
        await agent(served, "notebook_read", {
          notebook: "n1",
          view: { kind: "cells", cells: ["growth", "forecast"] },
        })
      ).ok,
    ).toBe(true);
    await peerEdit(served, "n1", "let growth = 10");

    const refused = await agent(served, "notebook_edit", {
      notebook: "n1",
      edit: {
        kind: "cells",
        changes: [
          { kind: "replace_cell", cell: { id: "growth", code: "let growth = 11" } },
        ],
      },
    });
    expect(refused.ok).toBe(false);
    const failure = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({ problem: Schema.Struct({ status: Schema.Number }) }),
      ),
    )(refused.output);
    expect(failure.problem.status).toBe(412);
    expect(refused.output).toContain("let growth = 10");
  });

  it("accepts edits of different cells from two clients that read the same revision", async () => {
    const served = await serve(["n1"]);
    const shown = Snapshot.fromState(await observe(served, "n1"));
    expect(
      (
        await agent(served, "notebook_read", {
          notebook: "n1",
          view: { kind: "cells", cells: ["growth", "forecast"] },
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await viewEdit(served, "n1", shown, [
          { kind: "replace_cell", cell: { id: "growth", code: "let growth = 12" } },
        ])
      )._tag,
    ).toBe("Success");
    const edited = await agent(served, "notebook_edit", {
      notebook: "n1",
      edit: {
        kind: "cells",
        changes: [
          { kind: "replace_cell", cell: { id: "forecast", code: "show peak" } },
        ],
      },
    });
    expect(edited.ok, edited.output).toBe(true);
    const state = await observe(served, "n1");
    expect(state.cells.get("growth")?.code).toBe("let growth = 12");
    expect(state.cells.get("forecast")?.code).toBe("show peak");
  });

  it("refuses a cell a peer deleted before any request reaches the host", async () => {
    const served = await serve(["n1"]);
    const shown = Snapshot.fromState(await observe(served, "n1"));
    const state = await observe(served, "n1");
    const deleted = await Session.connect({ url: served.api, token: served.token })
      .notebook("n1")
      .edit([
        {
          kind: "delete_cell",
          id: "forecast",
          base_etag: state.cells.get("forecast")?.etag ?? "",
        },
      ]);
    expect(deleted.ok).toBe(true);
    const edits = recordEdits();

    const result = await viewEdit(served, "n1", shown, [
      { kind: "replace_cell", cell: { id: "forecast", config: { hide_code: false } } },
    ]);
    expect(result).toMatchObject({ _tag: "Failure", failure: { status: 400 } });
    expect(edits).toEqual([]);
  });
});

/** Deletes `cell` as another client that read it would. */
async function peerDelete(served: Served, notebook: string, cell: string) {
  const state = await observe(served, notebook);
  const deleted = await Session.connect({ url: served.api, token: served.token })
    .notebook(notebook)
    .edit([
      { kind: "delete_cell", id: cell, base_etag: state.cells.get(cell)?.etag ?? "" },
    ]);
  expect(deleted.ok).toBe(true);
}

describe("edits reach only the cell an id names", () => {
  // Cell a is named plot, and cell b defines plot.
  const plotted: ReadonlyArray<Protocol.CellInput> = [
    { id: Protocol.Schemas.CellId.make("a"), code: "show a", name: "plot" },
    { id: Protocol.Schemas.CellId.make("b"), code: "let plot = 1" },
  ];

  it("refuses the agent's change to a cell a peer deleted, leaving the cell that matches its name", async () => {
    const served = await serve(["n1"], plotted);
    expect(
      (
        await agent(served, "notebook_read", {
          notebook: "n1",
          view: { kind: "cells", cells: ["a", "b"] },
        })
      ).ok,
    ).toBe(true);
    const definer = (await observe(served, "n1")).cells.get("b");
    await peerDelete(served, "n1", "a");
    const edits = recordEdits();

    for (const id of ["a", "plot"]) {
      const refused = await agent(served, "notebook_edit", {
        notebook: "n1",
        edit: { kind: "cells", changes: [{ kind: "delete_cell", id }] },
      });
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain("Unknown cell");
    }
    expect(edits).toEqual([]);
    expect((await observe(served, "n1")).cells.get("b")).toEqual(definer);
  });

  it("refuses the web's change to a cell a peer deleted, leaving the cell that defines its name", async () => {
    const served = await serve(
      ["n1"],
      [
        { id: Protocol.Schemas.CellId.make("total"), code: "show total" },
        { id: Protocol.Schemas.CellId.make("sum"), code: "let total = 2" },
      ],
    );
    const shown = Snapshot.fromState(await observe(served, "n1"));
    const definer = (await observe(served, "n1")).cells.get("sum");
    await peerDelete(served, "n1", "total");
    const edits = recordEdits();

    const result = await viewEdit(served, "n1", shown, [
      { kind: "replace_cell", cell: { id: "total", config: { hide_code: true } } },
    ]);
    expect(result).toMatchObject({ _tag: "Failure", failure: { status: 400 } });
    expect(edits).toEqual([]);
    expect((await observe(served, "n1")).cells.get("sum")).toEqual(definer);
  });

  it("sends a move's order as the page read it, so the host refuses it after a peer deletion", async () => {
    const served = await serve(["n1"]);
    const shown = Snapshot.fromState(await observe(served, "n1"));
    await peerDelete(served, "n1", "growth");
    const edits = recordEdits();

    const result = await viewEdit(served, "n1", shown, [
      {
        kind: "set_order",
        order: ["forecast", "growth"],
        base_etag: shown.document?.orderEtag ?? "",
      },
    ]);
    expect(result).toMatchObject({ _tag: "Failure", failure: { status: 412 } });
    expect(edits.map((edit) => edit.body)).toEqual([
      {
        changes: [
          {
            kind: "set_order",
            base_etag: shown.document?.orderEtag,
            order: ["forecast", "growth"],
          },
        ],
      },
    ]);
  });
});

describe("stale runs", () => {
  it("leave a current failure out until the agent names it", async () => {
    quiet();
    const served = await serve(["n1"]);
    const failing = await agent(served, "notebook_read", {
      notebook: "n1",
      view: { kind: "cells", cells: ["growth", "forecast"] },
    });
    expect(failing.ok).toBe(true);
    expect(
      (
        await agent(served, "notebook_edit", {
          notebook: "n1",
          edit: {
            kind: "cells",
            changes: [
              { kind: "replace_cell", cell: { id: "forecast", code: "fail broken" } },
            ],
            run: true,
          },
        })
      ).ok,
    ).toBe(true);
    const ran = await agent(served, "notebook_run", {
      notebook: "n1",
      cells: ["growth"],
    });
    expect(ran.ok, ran.output).toBe(true);

    const stale = await agent(served, "notebook_run", { notebook: "n1" });
    expect(stale.output).toContain("Every cell is current");
    const named = await agent(served, "notebook_run", {
      notebook: "n1",
      cells: ["forecast"],
    });
    expect(named.output).toContain("broken");
  });
});
