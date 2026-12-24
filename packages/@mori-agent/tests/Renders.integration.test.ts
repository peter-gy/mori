/** The renderer an agent's process keeps, on hosts that come and go while it runs. */
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as LocalHosts from "@mori/core/LocalHosts";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { Effect, Layer } from "effect";
import * as Local from "../src/Local.ts";
import * as Renders from "../src/Renders.ts";

const project = Protocol.Schemas.ProjectId.make("p1");

/** A host with one notebook, `n1`. */
const lab = () => {
  const { backend } = MockBackend.make();
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      yield* host.addProject(
        {
          id: project,
          name: "Lab",
          root: null,
          status: "indexed",
          message: null,
          operations: [],
        },
        { backend },
      );
      yield* host.registerNotebook({
        projectId: project,
        id: Protocol.Schemas.NotebookId.make("n1"),
        name: "Orders",
        cells: [
          { id: Protocol.Schemas.CellId.make("notes"), code: "show hi", name: "a" },
        ],
        backend,
      });
    }),
  );
  return Layer.provideMerge(seeded, Host.layer());
};

/** Serves a host with `token` on `port`, or any free one, until the scope closes. */
const serve = (token: string, port = 0) =>
  Effect.gen(function* () {
    const app = yield* Effect.acquireRelease(
      Effect.sync(() => Http.toWebHandler(lab(), { token })),
      (running) => Effect.promise(() => running.dispose()),
    );
    const server = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeHttp.Server>((resolve) => {
            const listening = NodeHttp.createServer(Http.nodeListener(app));
            listening.listen(port, "127.0.0.1", () => resolve(listening));
          }),
      ),
      (listening) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              listening.closeAllConnections();
              listening.close(() => resolve());
            }),
        ),
    );
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("The host has no TCP address");
    }
    const url = `http://127.0.0.1:${address.port}${Protocol.basePath}`;
    const catalog = yield* Effect.acquireRelease(
      Effect.sync(() => new Session.HostSession(Session.connect({ url, token }))),
      (session) => Effect.sync(() => session.close()),
    );
    return {
      port: address.port,
      host: {
        id: "lab",
        name: "lab",
        url,
        process: token,
        fetch: LocalHosts.bearer(token),
        sharesDisk: false,
        catalog,
      },
    };
  });

it.live("renders on a host that restarted at its address with a new token", () =>
  Effect.gen(function* () {
    const cache = yield* Effect.acquireRelease(
      Effect.promise(() =>
        NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-cache-")),
      ),
      (path) => Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
    );
    vi.stubEnv("XDG_CACHE_HOME", cache);
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));

    yield* Effect.gen(function* () {
      const renders = yield* Renders.Service;
      const render = (host: Parameters<typeof renders.render>[0]) =>
        renders.render(
          host,
          { notebook: "n1", show: { kind: "cell", cell: "notes", format: "html" } },
          { name: "agent", identity: "agent-1" },
        );
      const port = yield* Effect.scoped(
        Effect.gen(function* () {
          const first = yield* serve("first-token");
          expect((yield* render(first.host)).render.target.label).toBe("a");
          return first.port;
        }),
      );
      const second = yield* serve("second-token", port);
      expect((yield* render(second.host)).render.target.label).toBe("a");
    }).pipe(Effect.provide(Local.renders));
  }).pipe(Effect.scoped),
);
