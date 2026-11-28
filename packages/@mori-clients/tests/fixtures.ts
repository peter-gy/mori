/**
 * A mori host served over loopback HTTP for client tests, backed by the core mock.
 *
 * Cells are mock scripts: `let x = 1` binds `x`, `use x` reads it, `show hi` sets the
 * output, `sleep 50` waits, and `fail boom` raises.
 */
import * as NodeHttp from "node:http";
import { HostSession } from "../src/Session.ts";
import { Client } from "@mori/clients/Client";
import type * as Backend from "@mori/core/Backend";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Layer } from "effect";
import * as MockBackend from "@mori/core/testing/MockBackend";

export const token = "clients-token";
export const notebookId = "n1";

export interface Served {
  readonly url: string;
  readonly mock: ReturnType<typeof MockBackend.make>;
  /** A plain client, standing in for a person's editor. */
  readonly client: Client;
  /** Drops every open connection, as a network failure would. */
  readonly drop: () => void;
  /** Reports a backend event for the notebook, such as a variable update. */
  readonly report: (event: Backend.Event) => Promise<void>;
  /** The runtime the notebook's backend last started. */
  readonly runtimeId: () => Protocol.RuntimeId;
  readonly close: () => Promise<void>;
}

/** Serves one notebook with `cells`, each a pair of id and mock script. */
export async function serve(
  cells: ReadonlyArray<readonly [string, string]>,
  options: { readonly mock?: MockBackend.Options; readonly host?: Host.Options } = {},
): Promise<Served> {
  const mock = MockBackend.make(options.mock);

  const project: Protocol.Project = {
    id: Protocol.Schemas.ProjectId.make("p1"),
    name: "Scratch",
    root: null,
    status: "indexed",
    message: null,
    operations: ["notebook.create"],
  };

  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      yield* host.addProject(project, { backend: mock.backend });
      yield* host.registerNotebook({
        projectId: project.id,
        id: Protocol.Schemas.NotebookId.make(notebookId),
        name: "Revenue",
        cells: cells.map(([id, code]) => ({
          id: Protocol.Schemas.CellId.make(id),
          code,
        })),
        backend: mock.backend,
      });
    }),
  );

  const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer(options.host)), {
    token,
    pingInterval: "1 second",
  });

  const server = NodeHttp.createServer(Http.nodeListener(app));
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP listener");
  }

  const url = `http://127.0.0.1:${address.port}${Protocol.basePath}`;
  const client = new Client(url, { token });

  // The host builds on its first request, which also creates the mock's instance.
  const catalog = new HostSession(client);
  try {
    await catalog.ready;
  } finally {
    catalog.close();
  }

  return {
    url,
    mock,
    client,
    drop: () => server.closeAllConnections(),
    report: async (event) => {
      const instance = mock.instances.get(notebookId);

      if (!instance) {
        throw new Error("The mock backend was not created");
      }
      await Effect.runPromise(instance.report(event));
    },
    runtimeId: () => {
      const runtime = mock.instances.get(notebookId)?.runtime() ?? null;

      if (runtime === null) {
        throw new Error("The mock backend has not started a runtime");
      }

      return runtime;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      await app.dispose();
    },
  };
}
