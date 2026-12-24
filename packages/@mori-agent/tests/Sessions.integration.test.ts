/** Agents that share one `mori mcp --http`, each in an MCP session of its own. */
import { expect, it } from "@effect/vitest";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter } from "effect/http";
import * as NodeHttp from "node:http";
import * as Mcp from "../src/Mcp.ts";

const token = "sessions";

/** Serves one notebook with one cell on a loopback port. */
const serve = Effect.acquireRelease(
  Effect.promise(async () => {
    const backend = MockBackend.make().backend;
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
          id: Protocol.Schemas.NotebookId.make("n1"),
          name: "Prices",
          cells: [{ id: Protocol.Schemas.CellId.make("tax"), code: "let tax = 2" }],
          backend,
        });
      }),
    );
    const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer()), { token });
    const server = NodeHttp.createServer(Http.nodeListener(app));
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const port = address !== null && typeof address === "object" ? address.port : 0;
    return { app, server, url: `http://127.0.0.1:${port}${Protocol.basePath}` };
  }),
  ({ app, server }) =>
    Effect.promise(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      await app.dispose();
    }),
);

const Reply = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      content: Schema.Array(Schema.Struct({ text: Schema.String })),
      isError: Schema.optionalKey(Schema.Boolean),
    }),
  }),
);

/** An MCP client with its own session on `handler`. */
const connect = Effect.fnUntraced(function* (
  handler: (request: Request) => Promise<Response>,
) {
  let next = 1;
  const post = (method: string, params: Schema.Json, session?: string) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(session !== undefined && {
              "mcp-session-id": session,
              "mcp-protocol-version": "2025-11-25",
            }),
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: next++, method, params }),
        }),
      );
      const text = await response.text();
      return { response, text: /^data: (.*)$/m.exec(text)?.[1] ?? text };
    });
  const { response } = yield* post("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "same-client", version: "0.0.0" },
  });
  const session = response.headers.get("mcp-session-id") ?? "";
  return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
    Effect.map(
      post(
        "tools/call",
        { name, arguments: { host: "direct", notebook: "n1", ...input } },
        session,
      ),
      ({ text }) => {
        const { result } = Schema.decodeUnknownSync(Reply)(text);
        return { failed: result.isError === true, text: result.content[0]?.text ?? "" };
      },
    );
});

const write = (code: string) => ({
  edit: {
    kind: "cells",
    changes: [{ kind: "replace_cell", cell: { id: "tax", code } }],
  },
});

it.live("lets no agent replace what only another one read", () =>
  Effect.gen(function* () {
    const { url } = yield* serve;
    const { handler } = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(Mcp.layerHttp({ name: "http", url, token })),
      ),
      (web) => Effect.promise(() => web.dispose()),
    );
    const one = yield* connect((request) => handler(request));
    const other = yield* connect((request) => handler(request));

    const first = yield* one("notebook_read", { view: { kind: "cells" } });
    expect(first.failed, first.text).toBe(false);
    const blind = yield* other("notebook_edit", write("let tax = 9"));
    expect(blind.failed, blind.text).toBe(true);
    expect(blind.text).toContain("notebook_read");

    const mine = yield* one("notebook_edit", write("let tax = 3"));
    expect(mine.failed, mine.text).toBe(false);
  }).pipe(Effect.scoped),
);

it.live("answers a client without sessions that it has to open one", () =>
  Effect.gen(function* () {
    const { url } = yield* serve;
    const { handler } = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(Mcp.layerHttp({ name: "http", url, token })),
      ),
      (web) => Effect.promise(() => web.dispose()),
    );
    const response = yield* Effect.promise(() =>
      handler(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "server/discover",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
        }),
      ),
    );
    const text = yield* Effect.promise(() => response.text());
    expect(response.status, text).toBe(400);
    expect(text).toContain("2025-11-25");
  }).pipe(Effect.scoped),
);
