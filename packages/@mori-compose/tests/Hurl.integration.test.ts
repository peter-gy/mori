import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import * as Hurl from "@mori/hurl";
import * as GitHub from "@mori/hurl/testing/GitHub";
import { implementation as Js } from "@mori/js/host";
import { expect, it } from "vite-plus/test";
import { Effect, Exit, Layer, Redacted, Scope } from "effect";
import { Engines } from "../src/index.ts";
import { document, follow, latest, open, until } from "./host.ts";

const token = "js-token-2b9e";

/**
 * Serves the recorded GitHub API and a JavaScript host on loopback, and answers the
 * `%%hurl` engine that reads them as `{{github}}`, `{{js_api}}`, and `{{js_token}}`.
 */
async function targets() {
  const scope = Scope.makeUnsafe();
  const github = await GitHub.serve();
  const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-js-target-"));
  const host = await Effect.runPromise(
    Host.build(Js.host({ root })).pipe(Scope.provide(scope)),
  );
  const app = Http.toWebHandler(Layer.succeed(Host.Service, host), { token });
  const server = NodeHttp.createServer(Http.nodeListener(app));

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = address === null || typeof address === "string" ? 0 : address.port;

  return {
    engine: Hurl.make({
      variables: {
        github: github.url,
        github_auth: "",
        js_api: `http://127.0.0.1:${port}${Protocol.basePath}`,
      },
      secrets: { js_token: Redacted.make(token) },
    }),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      await app.dispose();
      await github.close();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await NodeFs.rm(root, { recursive: true, force: true });
    },
  };
}

/** Creates a document on the JavaScript host, a request that changes it. */
const create = (path: string, capture: string) =>
  [
    "%%hurl",
    "POST {{js_api}}/notebooks",
    "Authorization: Bearer {{js_token}}",
    "Idempotency-Key: {{newUuid}}",
    `{"project_id": "js", "path": "${path}"}`,
    "HTTP 201",
    "[Captures]",
    capture,
  ].join("\n");

it("feeds a live JavaScript value to a GET, hands its JSON rows to SQL and Lua, and holds a POST for an explicit run", async () => {
  const target = await targets();
  const source = await open(
    {
      "contributors.mori": document({
        top: "%%js\nconst top = 6;",
        contributors: [
          "%%hurl",
          "GET {{github}}/repos/marimo-team/marimo/contributors",
          "[Query]",
          "per_page: {{top}}",
          "HTTP 200",
          "[Captures]",
          'contributors: jsonpath "$"',
        ].join("\n"),
        by_type:
          "%%sql\nSELECT type, count(*) AS people FROM contributors GROUP BY type ORDER BY type",
        count: "%%lua\nlocal count = #contributors",
        publish: create("top-{{count}}.js", 'made: jsonpath "$.path"'),
        shout: "%%js\nconst shout = made.toUpperCase();",
      }),
    },
    { engines: [Engines.sql, Engines.js, Engines.lua, target.engine] },
  );
  const notebook = await source.notebook("contributors.mori");
  const stream = follow(notebook.client);
  const variable = (name: string) =>
    [...stream.state.variables.values()].find((item) => item.name === name);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    await notebook.run("top");
    await until(() => latest(stream.state, "count").outcome !== undefined);
    expect(latest(stream.state, "contributors").outcome).toMatchObject({
      kind: "succeeded",
    });
    expect(variable("contributors")).toMatchObject({ type: "table" });
    expect(latest(stream.state, "by_type").outcome).toMatchObject({
      kind: "succeeded",
    });
    expect(variable("count")?.preview).toBe("6");
    expect(latest(stream.state, "publish").execution).toBeUndefined();

    await notebook.run("shout");
    await until(() => latest(stream.state, "shout").outcome !== undefined);
    expect(latest(stream.state, "shout").outcome).toMatchObject({
      kind: "skipped",
      reason: "manual",
    });

    await notebook.run("publish");
    await until(() => variable("shout") !== undefined);
    expect(variable("made")?.preview).toBe('"top-6.js"');
    expect(variable("shout")?.preview).toBe("'TOP-6.JS'");
    const published = latest(stream.state, "publish").execution?.id;

    await notebook.replace("top", "%%js\nconst top = 3;");
    await notebook.run("top");
    await until(() => variable("count")?.preview === "3");
    expect(latest(stream.state, "publish").execution?.id).toBe(published);
  } finally {
    stream.close();
    await source.close();
    await target.close();
  }
}, 60_000);

it("leaves a %%hurl reader a manual cell holds out of a rerun, with its result", async () => {
  const target = await targets();
  const source = await open(
    {
      "held.mori": document({
        quantity: "%%js\nconst quantity = 1;",
        publish: create(
          "held-{{quantity}}-{{newUuid}}.js",
          'notebook: jsonpath "$.id"',
        ),
        status:
          "%%hurl\nGET {{js_api}}/extensions/mori.value/notebooks/{{notebook}}/value?name=x&execution_id=e{{quantity}}&update=0\nAuthorization: Bearer {{js_token}}\nHTTP *",
        twice: "%%js\nconst twice = quantity * 2;",
      }),
    },
    { engines: [Engines.js, target.engine] },
  );
  const notebook = await source.notebook("held.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    await notebook.run("quantity");
    await notebook.run("publish");
    await until(() => latest(stream.state, "status").outcome !== undefined);
    const status = latest(stream.state, "status");

    expect(status.outcome).toMatchObject({ kind: "succeeded" });
    await notebook.replace("quantity", "%%js\nconst quantity = 2;");
    const before = latest(stream.state, "twice").execution?.id;

    await notebook.run("quantity");
    await until(() => latest(stream.state, "twice").execution?.id !== before);
    await until(() => latest(stream.state, "twice").outcome !== undefined);
    expect(latest(stream.state, "status").execution?.id).toBe(status.execution?.id);
    expect(latest(stream.state, "status").outcome).toMatchObject({ kind: "succeeded" });
  } finally {
    stream.close();
    await source.close();
    await target.close();
  }
}, 60_000);
