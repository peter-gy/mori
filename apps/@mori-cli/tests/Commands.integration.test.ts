import * as LocalHosts from "@mori/core/LocalHosts";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as FileHost from "@mori/core/FileHost";
import { ComposeHost, Engines, examples } from "@mori/compose";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Session from "@mori/clients/Session";
import { Effect, Exit, Layer, Scope } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as Connect from "../src/Connect.ts";
import * as Commands from "../src/Commands.ts";
import { serveHost } from "../src/Serve.ts";

const scopes: Array<Scope.Closeable> = [];

afterEach(async () => {
  vi.restoreAllMocks();

  for (const scope of scopes.splice(0)) {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

/** Serves one notebook backed by the core mock, whose cells are line scripts. */
async function serve(cells: ReadonlyArray<Protocol.CellInput>) {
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
      yield* host.registerNotebook({
        projectId,
        id: Protocol.Schemas.NotebookId.make("n1"),
        name: "Revenue",
        cells,
        backend: mock.backend,
      });
    }),
  );

  const scope = await Effect.runPromise(Scope.make());
  scopes.push(scope);

  return Effect.runPromise(
    serveHost({
      host: Layer.provideMerge(seeded, Host.layer()),
      port: 0,
      discovery: false,
    }).pipe(Scope.provide(scope)),
  );
}

/** The notebook state a fresh session reads from `served`. */
async function read(
  served: { readonly api: string; readonly token: string },
  id: string,
) {
  const session = new Session.NotebookSession(
    Session.connect({ url: served.api, token: served.token }).notebook(id),
  );

  try {
    return await session.ready;
  } finally {
    session.close();
  }
}

/** The id of the first notebook `served` lists. */
async function firstNotebook(served: { readonly api: string; readonly token: string }) {
  const session = new Session.HostSession(
    Session.connect({ url: served.api, token: served.token }),
  );

  try {
    return [...(await session.ready).notebooks.keys()][0] ?? "";
  } finally {
    session.close();
  }
}

/** Serves the composite example notebooks written under `root`. */
async function serveCompose(root: string) {
  await FileHost.examples(NodePath.join(root, "notebooks"), examples);

  const scope = await Effect.runPromise(Scope.make());
  scopes.push(scope);

  return Effect.runPromise(
    serveHost({
      host: ComposeHost.layer({
        root: NodePath.join(root, "notebooks"),
        engines: [Engines.sql, Engines.js, Engines.lua],
        state: NodePath.join(root, "state"),
      }),
      port: 0,
      discovery: false,
    }).pipe(Scope.provide(scope)),
  );
}

describe("query", () => {
  it("waits for the cell version the edit returned and keeps the cell's config", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const served = await serve([
      {
        id: Protocol.Schemas.CellId.make("q"),
        code: "show old",
        config: { hide_code: true, column: 2 },
      },
    ]);

    // The host normalizes line endings, so the stored code differs from the text sent.
    await Commands.query(
      { url: served.api, token: served.token, cell: "q", start: true },
      "n1",
      "let x = 1\r\nshow hi",
    );

    const session = new Session.NotebookSession(
      Session.connect({ url: served.api, token: served.token }).notebook("n1"),
    );

    const state = await session.ready;
    session.close();
    const cell = state.cells.get("q");
    expect(cell?.code).toBe("let x = 1\nshow hi");
    expect(cell?.config).toMatchObject({ hide_code: true, column: 2 });
    expect([...state.runs.values()].at(-1)?.state).toMatchObject({
      status: "completed",
      outcome: { kind: "succeeded" },
    });
  });

  it("refuses --no-start before writing when the workspace has no runtime", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const served = await serve([
      { id: Protocol.Schemas.CellId.make("a"), code: "show a" },
    ]);

    await expect(
      Commands.query(
        { url: served.api, token: served.token, start: false },
        "n1",
        "show q",
      ),
    ).rejects.toThrow("run the query without --no-start");

    const state = await read(served, "n1");

    expect([...state.cells.keys()]).toEqual(["a"]);
  });

  it("sends SQL-looking source verbatim to a host that describes no syntax", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const served = await serve([]);
    await Commands.query(
      { url: served.api, token: served.token, cell: "mori_query", start: true },
      "n1",
      "SELECT 1",
    );
    expect((await read(served, "n1")).cells.get("mori_query")?.code).toBe("SELECT 1");
  });

  it("runs a query as a scratch execution that leaves the document unchanged", async () => {
    const printed: Array<string> = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      printed.push(String(chunk));
      return true;
    });
    const served = await serve([
      { id: Protocol.Schemas.CellId.make("a"), code: "let x = 1" },
    ]);
    const before = await read(served, "n1");

    await Commands.query(
      { url: served.api, token: served.token, start: true },
      "n1",
      "show scratch-result",
    );

    const after = await read(served, "n1");
    expect(printed.join("")).toContain("scratch-result");
    expect([...after.cells.keys()]).toEqual(["a"]);
    expect(after.document?.version).toBe(before.document?.version);
  });

  it("leaves a query cell another client changed while it wrote and shows that cell", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const served = await serve([
      { id: Protocol.Schemas.CellId.make("q"), code: "show old" },
    ]);
    const peer = Session.connect({ url: served.api, token: served.token }).notebook(
      "n1",
    );
    const forward = globalThis.fetch;
    let raced = false;
    // The peer's edit lands after mori query read the cell and before its edit arrives.
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (
        !raced &&
        request.method === "POST" &&
        request.url.endsWith("/notebooks/n1/edits")
      ) {
        raced = true;
        const current = await read(served, "n1");
        const edited = await peer.edit([
          {
            kind: "replace_cell",
            base_etag: current.cells.get("q")?.etag ?? "",
            cell: { id: "q", code: "show theirs" },
          },
        ]);
        expect(edited.ok).toBe(true);
      }
      return forward(request);
    });

    await expect(
      Commands.query(
        { url: served.api, token: served.token, cell: "q", start: true },
        "n1",
        "show mine",
      ),
    ).rejects.toThrow(
      "q changed while mori wrote it, so mori left it as the host has it at version 2:\nshow theirs",
    );
    expect(raced).toBe(true);
    expect((await read(served, "n1")).cells.get("q")?.code).toBe("show theirs");
  });

  it("writes SQL for a composite notebook under a %%sql marker", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-query-"));

    try {
      const served = await serveCompose(root);
      const workspace = await firstNotebook(served);

      await Commands.query(
        { url: served.api, token: served.token, start: true },
        workspace,
        "SELECT 42 AS answer",
      );

      const state = await read(served, workspace);

      expect(state.cells.get("mori_query")?.code).toBe("%%sql\nSELECT 42 AS answer");
      expect([...state.runs.values()].at(-1)?.state).toMatchObject({
        status: "completed",
        outcome: { kind: "succeeded" },
      });
    } finally {
      for (const scope of scopes.splice(0)) {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }

      await NodeFs.rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("direct connections", () => {
  it("reports a refused token instead of an unknown document", async () => {
    const served = await serve([]);
    const flags = { url: served.api, token: "wrong" };

    await expect(Commands.inspect(flags, "n1")).rejects.toThrow(
      `${served.api} refused the token. Pass the host's token with --token-file.`,
    );
    await expect(Commands.hosts(flags)).rejects.toThrow("refused the token");
  });

  it("names the host when it serves no such document", async () => {
    const served = await serve([]);

    await expect(
      Commands.inspect({ url: served.api, token: served.token }, "missing"),
    ).rejects.toThrow(`${served.api} serves no document missing.`);
  });

  it("reports a malformed --url as a usage error", async () => {
    await expect(Commands.inspect({ url: "not a url" }, "n1")).rejects.toMatchObject({
      name: "UsageError",
      message: "--url takes a host's http or https URL, not not a url.",
    });
  });
});

describe("inspect", () => {
  it("prints the engine each cell of a composite notebook names", async () => {
    const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-inspect-"));
    const output: Array<string> = [];

    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      output.push(String(chunk));

      return true;
    });

    try {
      const served = await serveCompose(root);

      const target = {
        url: served.api,
        fetch: LocalHosts.bearer(served.token),
        name: "compose",
        pid: null,
      };
      const catalog = await Connect.catalog(target);
      const members = [...catalog.notebooks.values()].find(
        (notebook) => notebook.path === "members.mori",
      );
      if (!members) {
        throw new Error("The demo did not publish members.mori");
      }
      await Commands.inspect({ url: served.api, token: served.token }, members.id);

      const lines = output.join("").split("\n");

      expect(lines.find((line) => line.includes(" min_revenue "))).toMatch(
        /min_revenue\s+%%sql\s/,
      );
      expect(lines.find((line) => line.includes(" fee "))).toMatch(/fee\s+%%js\s/);
      expect(lines.find((line) => line.includes(" futures "))).toMatch(
        /futures\s+%%python$/,
      );
      expect(lines.find((line) => line.includes(" outlook "))).toMatch(
        /outlook\s+%%lua\s/,
      );
      expect(lines.find((line) => line.includes(" intro "))).toMatch(/intro\s+%%md/);
    } finally {
      for (const scope of scopes.splice(0)) {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }

      await NodeFs.rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
