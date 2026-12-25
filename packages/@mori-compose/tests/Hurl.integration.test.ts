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
    await until(() =>
      ["count", "by_type"].every(
        (id) => latest(stream.state, id).outcome !== undefined,
      ),
    );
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

/** The outcome of a cell whose value could not cross, for a reason with this text. */
const refused = (message: string) => ({
  kind: "failed",
  error: { message: expect.stringContaining(message) },
});

it("refuses an integer that a double would round outside a table, whichever engine read it", async () => {
  const api = NodeHttp.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"id":9007199254740993,"rows":[{"id":9007199254740993}]}');
  });
  await new Promise<void>((resolve) => {
    api.listen(0, "127.0.0.1", resolve);
  });
  const address = api.address();
  const port = address === null || typeof address === "string" ? 0 : address.port;
  const get = (name: string) =>
    `%%hurl\nGET http://127.0.0.1:${port}/\nHTTP 200\n[Captures]\n${name}: jsonpath "$.${name}"`;
  const names = ["id", "rows", "wide", "low", "since"];
  const source = await open(
    {
      "wide.mori": document({
        id: get("id"),
        rows: get("rows"),
        wide: "%%sql\nwide = 9007199254740993",
        low: "%%malloy\n##! experimental.givens\ngiven: low :: number is -9007199254740993",
        since: "%%malloy\n##! experimental.givens\ngiven: since :: date is @2024-01-01",
        ...Object.fromEntries(
          names.map((name) => [`read_${name}`, `%%js\nconst read_${name} = ${name};`]),
        ),
        held: "%%sql\nSELECT 'id ' || id AS held FROM rows",
      }),
    },
    { engines: [Engines.sql, Engines.js, Engines.malloy, Engines.hurl] },
  );
  const notebook = await source.notebook("wide.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    await notebook.run(...names);
    await until(() =>
      names.every((name) => latest(stream.state, `read_${name}`).outcome !== undefined),
    );
    // A date given has no literal that another engine reads, and is no null either.
    expect(
      names.map((name) => latest(stream.state, `read_${name}`).outcome),
    ).toMatchObject([
      refused("$ is an integer beyond ±(2⁵³ − 1)"),
      refused("Cast column id to DOUBLE or VARCHAR"),
      refused("$ is an integer beyond ±(2⁵³ − 1)"),
      refused("low has a default that no other engine can read"),
      refused("since has a default that no other engine can read"),
    ]);
    // SQL reads the table with its 64-bit integers.
    await until(() => latest(stream.state, "held").outcome !== undefined);
    expect(JSON.stringify(latest(stream.state, "held"))).toContain(
      "id 9007199254740993",
    );
  } finally {
    stream.close();
    await source.close();
    api.close();
  }
}, 60_000);
