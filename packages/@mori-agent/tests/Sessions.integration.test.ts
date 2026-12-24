/** Agents that share one `mori mcp --http`, each in an MCP session of its own. */
import { expect, it } from "@effect/vitest";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Canvas from "@mori/protocol/Canvas";
import { Context, Effect, Layer, Schema } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { FetchHttpClient, HttpRouter } from "effect/http";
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

const raise = (name: string): never => {
  throw new Error(`The server lists no ${name}`);
};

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

const named = (code: string, etag: string) => ({
  edit: {
    kind: "cells",
    changes: [{ kind: "replace_cell", cell: { id: "tax", code }, base_etag: etag }],
  },
});

const frame = (id: string, title: string) => ({
  edit: {
    kind: "canvas",
    patch: { frames: [{ id, title, layout: "tax" }] },
  },
});

it.live("keeps what two agents draw on one canvas at once", () =>
  Effect.gen(function* () {
    const { url } = yield* serve;
    const { handler } = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(Mcp.layerHttp({ name: "http", url, token })),
      ),
      (web) => Effect.promise(() => web.dispose()),
    );
    const agents = [
      yield* connect((request) => handler(request)),
      yield* connect((request) => handler(request)),
    ] as const;
    const Drawn = Schema.fromJsonString(
      Schema.Struct({ canvas: Canvas.Canvas, undo: Schema.Json }),
    );
    for (const agent of agents) {
      yield* agent("notebook_read", {});
    }

    const drawn = yield* Effect.all(
      agents.map((agent, index) =>
        agent("notebook_edit", frame(`f${index}`, `By ${index}`)),
      ),
      { concurrency: "unbounded" },
    );
    expect(drawn.map(({ failed }) => failed)).toEqual([false, false]);
    const replies = drawn.map(({ text }) => Schema.decodeUnknownSync(Drawn)(text));
    // The reply of the one that came second shows both frames.
    const first = replies.findIndex(({ canvas }) => canvas.frames.length === 1);
    const [one, other] = first === 0 ? agents : agents.toReversed();
    if (one === undefined || other === undefined) {
      throw new Error("Neither agent came first");
    }
    const theirs = `f${1 - first}`;

    const taken = yield* one("notebook_edit", frame(theirs, "Taken"));
    expect(taken.failed, taken.text).toBe(true);
    yield* one("notebook_read", {});
    const changed = yield* one("notebook_edit", frame(theirs, "Changed"));
    expect(changed.failed, changed.text).toBe(false);
    const { canvas } = Schema.decodeUnknownSync(Drawn)(changed.text);
    expect(canvas.frames.map(({ title }) => title).toSorted()).toEqual([
      `By ${first}`,
      "Changed",
    ]);

    // The undo would now take back what the first one did to the frame.
    yield* other("notebook_read", {});
    const undone = yield* other("notebook_edit", {
      edit: replies[1 - first]?.undo ?? null,
    });
    expect(undone.failed, undone.text).toBe(true);
  }).pipe(Effect.scoped),
);

/** A client of the revision without sessions, on a server of its own. */
const sessionless = Effect.gen(function* () {
  const { url } = yield* serve;
  const { handler } = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(Mcp.layerHttp({ name: "http", url, token })),
    ),
    (web) => Effect.promise(() => web.dispose()),
  );
  const context = yield* Layer.build(
    McpClient.layerHttp({
      name: "sessionless",
      version: "0.0.0",
      url: "http://127.0.0.1/mcp",
      protocol: McpProtocol.v2026_07_28,
    }).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(
        Layer.succeed(FetchHttpClient.Fetch, (input, init) =>
          handler(new Request(input, init)),
        ),
      ),
    ),
  );
  const client = Context.get(context, McpClient.McpClient);
  const tools = yield* client.listTools();
  const call = (name: string, input: Readonly<Record<string, Schema.Json>>) =>
    Effect.map(
      client.callTool({
        tool: tools.find((tool) => tool.name === name) ?? raise(name),
        arguments: { host: "direct", notebook: "n1", ...input },
      }),
      ({ isError, content }) => {
        const [first] = content;
        return {
          failed: isError === true,
          text: first?.type === "text" ? first.text : "",
        };
      },
    );
  return { call, tools };
});

it.live("lets a client without a session replace what it names by its etag", () =>
  Effect.gen(function* () {
    const { call } = yield* sessionless;
    const read = yield* call("notebook_read", { view: { kind: "cells" } });
    const etag = /"etag":"([0-9a-f]+)"/.exec(read.text)?.[1] ?? "";
    const blind = yield* call("notebook_edit", write("let tax = 3"));
    expect(blind.failed, blind.text).toBe(true);
    expect(blind.text).toContain("base_etag");
    const made = yield* call("notebook_edit", named("let tax = 3", etag));
    expect(made.failed, made.text).toBe(false);
    const stale = yield* call("notebook_edit", named("let tax = 4", etag));
    expect(stale.failed, stale.text).toBe(true);
  }).pipe(Effect.scoped),
);

/** Edits as an agent sends them, with and without the etag of what they replace. */
const change = (fields: Schema.JsonObject) => (base?: string) => ({
  edit: {
    kind: "cells",
    changes: [Object.assign(base === undefined ? {} : { base_etag: base }, fields)],
  },
});
const edit = (fields: Schema.JsonObject) => (base?: string) => ({
  edit: Object.assign(base === undefined ? {} : { base }, fields),
});

const arrange = (arrangement: string) =>
  edit({ kind: "canvas", patch: { arrangement } });

it.live("tells a client without a session which etag each change names", () =>
  Effect.gen(function* () {
    const { call, tools } = yield* sessionless;
    // A tool that joins these needs a case below, unless only an undo has its base.
    expect(
      tools.flatMap(({ name, inputSchema }) =>
        /"base(_etag)?":/.test(JSON.stringify(inputSchema)) ? [name] : [],
      ),
    ).toEqual([
      "notebook_edit",
      "notebook_interact",
      "notebook_manage",
      "notebook_delete",
    ]);
    const Overview = Schema.fromJsonString(
      Schema.Struct({
        document: Schema.Struct({
          etag: Schema.String,
          order_etag: Schema.String,
          app_config_etag: Schema.String,
        }),
      }),
    );
    const document = Effect.map(
      call("notebook_read", {}),
      ({ text }) => Schema.decodeUnknownSync(Overview)(text).document,
    );
    const cell = Effect.map(
      call("notebook_read", { view: { kind: "cells" } }),
      ({ text }) => /"etag":"([0-9a-f]+)"/.exec(text)?.[1] ?? "",
    );
    const config = Effect.map(document, ({ app_config_etag }) => app_config_etag);
    // An empty canvas holds nothing to lose, so it takes a change without a base.
    yield* call("notebook_edit", arrange("across")());

    for (const [tool, input, names, etag] of [
      [
        "notebook_edit",
        change({ kind: "replace_cell", cell: { id: "tax", code: "let tax = 3" } }),
        "`etag`",
        cell,
      ],
      [
        "notebook_edit",
        change({ kind: "set_order", order: ["tax"] }),
        "`order_etag`",
        Effect.map(document, ({ order_etag }) => order_etag),
      ],
      ["notebook_edit", arrange("free"), "`app_config_etag`", config],
      [
        "notebook_edit",
        edit({ kind: "guide", text: "Mine." }),
        "`app_config_etag`",
        config,
      ],
      [
        "notebook_edit",
        edit({ kind: "app_config", set: { width: "full" } }),
        "`app_config_etag`",
        config,
      ],
      [
        "notebook_delete",
        (base?: string) => (base === undefined ? {} : { base_etag: base }),
        "`document.etag`",
        Effect.map(document, ({ etag }) => etag),
      ],
    ] as const) {
      const blind = yield* call(tool, input());
      expect(blind.failed, blind.text).toBe(true);
      expect(blind.text).toContain("notebook_read");
      expect(blind.text).toContain(names);
      // The refusal is enough to go on with.
      const named = yield* call(tool, input(yield* etag));
      expect(named.failed, named.text).toBe(false);
    }
  }).pipe(Effect.scoped),
);
