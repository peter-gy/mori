import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { ComposeHost, Engines, writeExamples } from "@mori/compose";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Session from "@mori/clients/Session";
import { Effect, Exit, Layer, Scope } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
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
      await writeExamples(NodePath.join(root, "notebooks"));

      const scope = await Effect.runPromise(Scope.make());
      scopes.push(scope);

      const served = await Effect.runPromise(
        serveHost({
          host: ComposeHost.layer({
            root: NodePath.join(root, "notebooks"),
            engines: [Engines.sql(), Engines.js()],
            state: NodePath.join(root, "state"),
          }),
          port: 0,
          discovery: false,
        }).pipe(Scope.provide(scope)),
      );

      await Commands.inspect({ url: served.api, token: served.token });

      const lines = output.join("").split("\n");

      expect(lines.find((line) => line.includes(" threshold "))).toMatch(
        /threshold\s+%%sql\s/,
      );
      expect(lines.find((line) => line.includes(" tier "))).toMatch(/tier\s+%%js\s/);
      expect(lines.find((line) => line.includes(" intro "))).toMatch(/intro\s+%%md/);
    } finally {
      for (const scope of scopes.splice(0)) {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }

      await NodeFs.rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
