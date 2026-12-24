/**
 * What the official TypeScript client hears when a host starts after it connected, over
 * HTTP with the MCP revisions that have a session.
 */
import * as NodeHttp from "node:http";
import { expect, it } from "@effect/vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { Deferred, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import * as Mcp from "../src/Mcp.ts";

const token = "notices";

const listen = (server: NodeHttp.Server, port: number) =>
  Effect.callback<number>((resume) => {
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      resume(Effect.succeed(typeof address === "object" ? (address?.port ?? 0) : 0));
    });
  });

const close = (server: NodeHttp.Server) =>
  Effect.callback<void>((resume) => {
    server.closeAllConnections();
    server.close(() => resume(Effect.void));
  });

/** A port that nothing listens on yet. */
const freePort = Effect.gen(function* () {
  const server = NodeHttp.createServer();
  const port = yield* listen(server, 0);
  yield* close(server);
  return port;
});

/** Starts a host with one notebook at `port`. */
const start = (port: number) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const { backend } = MockBackend.make();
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
            { backend },
          );
          yield* host.registerNotebook({
            projectId,
            name: "Prices",
            cells: [],
            backend,
          });
        }),
      );
      const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer()), {
        token,
      });
      const server = NodeHttp.createServer(Http.nodeListener(app));
      yield* listen(server, port);
      return { app, server };
    }),
    ({ app, server }) =>
      Effect.andThen(
        close(server),
        Effect.promise(() => app.dispose()),
      ),
  );

for (const version of ["2025-06-18", "2025-11-25"]) {
  for (const when of ["before", "after"] as const) {
    it.live(
      `a client on ${version} hears of a host that starts ${when} its stream opened`,
      () =>
        Effect.gen(function* () {
          const port = yield* freePort;
          const url = `http://127.0.0.1:${port}${Protocol.basePath}`;
          const { handler } = yield* Effect.acquireRelease(
            Effect.sync(() =>
              HttpRouter.toWebHandler(
                Mcp.layerHttp({ name: "http", url, token, timeout: 300 }),
              ),
            ),
            (web) => Effect.promise(() => web.dispose()),
          );
          const streaming = yield* Deferred.make<void>();
          const mayStream = yield* Deferred.make<void>();
          const heard = yield* Deferred.make<void>();
          const client = new Client(
            { name: "official", version: "0" },
            {
              supportedProtocolVersions: [version],
              listChanged: {
                tools: {
                  onChanged: () => {
                    Effect.runSync(Deferred.succeed(heard, undefined));
                  },
                },
              },
            },
          );
          const transport = new StreamableHTTPClientTransport(
            new URL("http://127.0.0.1/mcp"),
            {
              fetch: async (input, init) => {
                if ((init?.method ?? "GET") === "GET") {
                  Effect.runSync(Deferred.succeed(streaming, undefined));
                  await Effect.runPromise(Deferred.await(mayStream));
                }
                return handler(new Request(input, init));
              },
            },
          );
          yield* Effect.acquireRelease(
            Effect.promise(() => client.connect(transport)),
            () => Effect.promise(() => client.close()),
          );
          const names = Effect.map(
            Effect.promise(() => client.listTools()),
            ({ tools }) => tools.map(({ name }) => name),
          );
          expect(client.getNegotiatedProtocolVersion()).toBe(version);
          expect(yield* names).not.toContain("notebook_edit");
          yield* Deferred.await(streaming);

          if (when === "after") {
            yield* Deferred.succeed(mayStream, undefined);
            yield* start(port);
          } else {
            yield* start(port);
            while (!(yield* names).includes("notebook_edit")) {
              yield* Effect.sleep(100);
            }
            // The server has told everyone who listened by now.
            yield* Effect.sleep(300);
            yield* Deferred.succeed(mayStream, undefined);
          }
          yield* Deferred.await(heard);
          expect(yield* names).toContain("notebook_edit");
        }).pipe(Effect.scoped),
    );
  }
}

it.live("opens no stream without a session it knows", () =>
  Effect.gen(function* () {
    const { handler } = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          Mcp.layerHttp({ name: "http", url: "http://127.0.0.1:1", timeout: 100 }),
        ),
      ),
      (web) => Effect.promise(() => web.dispose()),
    );
    const get = (headers: Readonly<Record<string, string>>) =>
      Effect.promise(() =>
        handler(
          new Request("http://127.0.0.1/mcp", {
            headers: { accept: "text/event-stream", ...headers },
          }),
        ),
      );
    expect((yield* get({})).status).toBe(400);
    expect((yield* get({ "mcp-session-id": "gone" })).status).toBe(404);
    const foreign = { "mcp-session-id": "gone", origin: "https://other.example" };
    expect((yield* get(foreign)).status).toBe(403);
  }).pipe(Effect.scoped),
);
