import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { Catalog } from "@mori/clients/Catalog";
import * as SaveReceipts from "@mori/core/SaveReceipts";
import * as Observed from "@mori/core/testing/Observed";
import * as Canvas from "@mori/protocol/Canvas";
import { Cause, Effect, Exit, Logger, References, Schema, Scope } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import * as Gateway from "../src/Gateway.ts";

const scopes: Array<Scope.Closeable> = [];
const servers: Array<NodeHttp.Server> = [];

afterEach(async () => {
  for (const scope of scopes.splice(0)) {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }

  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
});

interface Seen {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: string;
}

/**
 * A stand-in host API that records requests and streams events until the client leaves.
 *
 * `/api/marimo/v1/page` answers with an HTML page, as a host's own frontend would.
 */
async function upstream(
  catalog = { status: 200, type: "text/event-stream" },
  records: () => ReadonlyArray<{ event: string; data: unknown }> = () => [],
  save?: () => Promise<void>,
) {
  const seen: Array<Seen> = [];
  let streamsClosed = 0;
  const server = NodeHttp.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on("end", () => {
      seen.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body,
      });

      if (request.url === "/api/marimo/v1/page") {
        response
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end("<script>steal()</script>");

        return;
      }

      if (request.url?.startsWith("/api/marimo/v1/events") === true) {
        response.writeHead(catalog.status, { "content-type": catalog.type });

        if (catalog.status !== 200 || catalog.type !== "text/event-stream") {
          response.end("The catalog is unavailable");

          return;
        }

        for (const { event, data } of records()) {
          response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
        response.write("event: ready\nid: 1\ndata: {}\n\n");
        response.on("close", () => {
          streamsClosed += 1;
        });

        return;
      }

      if (save && request.method === "POST" && request.url?.endsWith("/save")) {
        void save().then(
          () =>
            response.writeHead(200, { "content-type": "application/json" }).end("{}"),
          () =>
            response
              .writeHead(500, { "content-type": "application/problem+json" })
              .end("{}"),
        );
        return;
      }

      response
        .writeHead(202, { "content-type": "application/json" })
        .end(JSON.stringify({ accepted: true }));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();

  if (address === null || typeof address === "string") {
    throw new Error("The upstream host has no TCP address");
  }

  return {
    url: `http://127.0.0.1:${address.port}/api/marimo/v1`,
    seen,
    streamsClosed: () => streamsClosed,
  };
}

async function start(options: Partial<Gateway.Options> = {}) {
  const scope = await Effect.runPromise(Scope.make());
  scopes.push(scope);

  return Effect.runPromise(
    Gateway.serve({ web: null, port: 0, discover: false, ...options }).pipe(
      Scope.provide(scope),
    ),
  );
}

const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }));
const decodeHosts = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ id: Schema.String, source: Schema.String, url: Schema.String }),
  ),
);

/** Trades the launch key for a session, returning the headers a page sends with it. */
async function session(served: Gateway.Served) {
  const response = await fetch(`${served.origin}/api/session`, {
    method: "POST",
    headers: { origin: served.origin, authorization: `Bearer ${served.launchKey}` },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("set-cookie")).toBeNull();
  const { token } = decodeSession(await response.json());

  return { authorization: `Bearer ${token}`, origin: served.origin };
}

/** Writes a discovery record for this process, as a host in another terminal would. */
async function publishRecord(
  stateDir: string,
  url: string,
  token: string,
  filename = "host.json",
) {
  const lstart = await new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      "/bin/ps",
      ["-p", String(process.pid), "-o", "lstart="],
      { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
  const directory = NodePath.join(stateDir, "hosts-v1");
  await NodeFs.mkdir(directory, { recursive: true, mode: 0o700 });
  const path = NodePath.join(directory, filename);
  const record = {
    version: 1,
    process: {
      pid: process.pid,
      started_at: new Date(Date.parse(`${lstart.trim()} UTC`)).toISOString(),
    },
    name: "mori-js",
    url,
    token,
  };
  await NodeFs.writeFile(path, JSON.stringify(record), { mode: 0o600 });

  return path;
}

async function fileKey(path: string) {
  const key = SaveReceipts.fileKey(await NodeFs.lstat(path, { bigint: true }));
  if (key === undefined) {
    throw new Error("The file system reports no birth time");
  }
  return key;
}

/** Sends a request with a chosen Host header, which fetch does not allow. */
function requestWithHost(served: Gateway.Served, host: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    NodeHttp.get(
      { host: "127.0.0.1", port: served.port, path: "/", headers: { host } },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    ).on("error", reject);
  });
}

/** A catalog record of a notebook at `path` in project `p1`. */
const catalogNotebook = (
  id: string,
  path: string,
  operations: ReadonlyArray<string>,
) => ({
  event: "notebook",
  data: {
    notebook: {
      id,
      project_id: "p1",
      name: path,
      path,
      modified_at: null,
      operations,
    },
  },
});

const canvasOf = (arrangement: string) => ({
  version: 1,
  arrangement,
  positions: {},
  frames: [],
});

/** Calls the canvas route of a gateway that manages the host at `url` as `python`. */
const layouts = async (url: string) => {
  const gateway = await start({
    hosts: [{ id: "python", name: "marimo", url, token: "host-token" }],
  });
  const headers = await session(gateway);
  const route = (notebook: string, host = "python") =>
    `${gateway.origin}/api/hosts/${host}/layouts/canvas?notebook=${notebook}`;

  return {
    gateway,
    headers,
    get: (notebook = "n1", host = "python") =>
      fetch(route(notebook, host), { headers }),
    put: (base: string, arrangement: string, host = "python") =>
      fetch(route("n1", host), {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ base, canvas: canvasOf(arrangement) }),
      }),
  };
};

describe("Gateway.serve", () => {
  it("lists managed custom hosts whose runtime is unspecified", async () => {
    const host = await upstream();
    const served = await start({
      hosts: [{ id: "lab", name: "Lab book", url: host.url, token: "secret" }],
    });
    const response = await fetch(`${served.origin}/api/hosts`, {
      headers: await session(served),
    });
    expect(await response.json()).toMatchObject([
      { id: "lab", name: "Lab book", engine: "unknown" },
    ]);
  });

  it("renders on a host with the caller's attachment, and keeps the token to itself", async () => {
    const calls: Array<{
      host: Gateway.RenderHost;
      body: string;
      attachment: Gateway.RenderAttachment;
    }> = [];
    const served = await start({
      hosts: [
        { id: "lab", name: "Lab book", url: "http://127.0.0.1:9/api", token: "secret" },
      ],
      render: async (host, body, attachment) => {
        calls.push({ host, body, attachment });
        return { status: 200, body: { render: "ok" } };
      },
    });
    const refused = await fetch(`${served.origin}/api/hosts/lab/render`, {
      method: "POST",
      headers: { origin: served.origin },
      body: "{}",
    });
    expect(refused.status).toBe(401);
    const response = await fetch(`${served.origin}/api/hosts/lab/render`, {
      method: "POST",
      headers: {
        ...(await session(served)),
        "marimo-attachment-kind": "agent",
        "marimo-attachment-identity": "agent-1",
      },
      body: '{"notebook":"n1","show":{"kind":"canvas"}}',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ render: "ok" });
    expect(calls).toEqual([
      {
        host: {
          id: "lab",
          url: "http://127.0.0.1:9/api",
          fetch: expect.any(Function),
          layout: expect.any(Function),
        },
        body: '{"notebook":"n1","show":{"kind":"canvas"}}',
        attachment: { kind: "agent", name: "mori-web", identity: "agent-1" },
      },
    ]);
    const missing = await fetch(`${served.origin}/api/hosts/gone/render`, {
      method: "POST",
      headers: await session(served),
      body: "{}",
    });
    expect(missing.status).toBe(404);
  });

  it("aborts a render when its caller disconnects", async () => {
    const started = Promise.withResolvers<void>();
    const aborted = Promise.withResolvers<void>();
    const served = await start({
      hosts: [
        { id: "lab", name: "Lab book", url: "http://127.0.0.1:9/api", token: "secret" },
      ],
      render: async (_host, _body, _attachment, signal) => {
        signal.addEventListener("abort", () => aborted.resolve(), { once: true });
        started.resolve();
        await aborted.promise;
        return { status: 500, body: {} };
      },
    });
    const caller = new AbortController();
    const response = fetch(`${served.origin}/api/hosts/lab/render`, {
      method: "POST",
      headers: await session(served),
      body: "{}",
      signal: caller.signal,
    });
    await started.promise;
    caller.abort();
    await expect(response).rejects.toThrow();
    await aborted.promise;
  });

  it("trades the launch key for a session and keeps host tokens on the server", async () => {
    const host = await upstream();
    const served = await start({
      launchKey: "launch",
      hosts: [
        { id: "sql", name: "DuckDB", url: host.url, token: "secret", engine: "sql" },
      ],
    });

    expect(served.open).toBe(`${served.origin}/#key=launch`);
    expect((await fetch(`${served.origin}/api/hosts`)).status).toBe(401);

    const wrong = await fetch(`${served.origin}/api/session`, {
      method: "POST",
      headers: { origin: served.origin, authorization: "Bearer nope" },
    });
    expect(wrong.status).toBe(401);

    const headers = await session(served);
    const asLaunchKey = await fetch(`${served.origin}/api/hosts`, {
      headers: { authorization: "Bearer launch" },
    });
    expect(asLaunchKey.status).toBe(401);
    const checked = await fetch(`${served.origin}/api/session`, { headers });
    expect(await checked.json()).toEqual({ canRegisterHosts: true });

    const listed = await fetch(`${served.origin}/api/hosts`, { headers });
    const text = await listed.text();
    expect(JSON.parse(text)).toEqual([
      {
        id: "sql",
        name: "DuckDB",
        url: host.url,
        source: "managed",
        engine: "sql",
        description: null,
        pid: process.pid,
      },
    ]);
    expect(text).not.toContain("secret");
  });

  it("forwards protocol requests with the host token and the browser's attachment", async () => {
    const host = await upstream();
    const served = await start({
      hosts: [
        { id: "sql", name: "DuckDB", url: host.url, token: "secret", engine: "sql" },
      ],
    });
    const headers = await session(served);

    const run = await fetch(
      `${served.origin}/api/hosts/sql/marimo/notebooks/n1/runtime/runs`,
      {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          "idempotency-key": "k1",
          "marimo-session-id": "host-r1",
          "if-match": '"etag"',
        },
        body: JSON.stringify({ cells: [{ id: "a", etag: "etag" }] }),
      },
    );
    expect(run.status).toBe(202);
    expect(await run.json()).toEqual({ accepted: true });

    const events = await fetch(
      `${served.origin}/api/hosts/sql/marimo/events?kinds=host`,
      {
        headers: { ...headers, accept: "text/event-stream" },
      },
    );
    expect(events.headers.get("content-type")).toBe("text/event-stream");
    const reader = events.body?.getReader();
    const first = await reader?.read();
    expect(new TextDecoder().decode(first?.value)).toBe(
      "event: ready\nid: 1\ndata: {}\n\n",
    );
    await reader?.cancel();

    expect(host.seen).toMatchObject([
      {
        method: "POST",
        url: "/api/marimo/v1/notebooks/n1/runtime/runs",
        body: '{"cells":[{"id":"a","etag":"etag"}]}',
        headers: {
          authorization: "Bearer secret",
          "idempotency-key": "k1",
          "marimo-session-id": "host-r1",
          "if-match": '"etag"',
        },
      },
      {
        method: "GET",
        url: "/api/marimo/v1/events?kinds=host",
        headers: {
          authorization: "Bearer secret",
          "marimo-attachment-kind": "browser",
          "marimo-attachment-name": "mori-web",
        },
      },
    ]);
    expect(host.seen[0]?.headers.cookie).toBeUndefined();
    expect(host.seen.map((seen) => seen.headers.authorization)).not.toContain(
      headers.authorization,
    );
    await expect.poll(() => host.streamsClosed()).toBe(1);
  });

  it("answers only its own host names and requires the page's origin for actions", async () => {
    const served = await start({
      publicOrigins: ["https://mori.example.ts.net:8443"],
    });
    const headers = await session(served);

    expect(await requestWithHost(served, "evil.example")).toBe(403);
    expect(await requestWithHost(served, "mori.example.ts.net:8443")).toBe(404);

    const host = await upstream();
    const register = (origin: string | undefined) =>
      fetch(`${served.origin}/api/hosts`, {
        method: "POST",
        headers: {
          authorization: headers.authorization,
          ...(origin === undefined ? undefined : { origin }),
        },
        body: JSON.stringify({ url: host.url, token: "t" }),
      });
    expect((await register(undefined)).status).toBe(403);
    expect((await register("https://evil.example")).status).toBe(403);
    const created = await register(served.origin);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      name: new URL(host.url).host,
      source: "manual",
      url: host.url,
    });
  });

  it("names the place to sign in to a page on the public origin alone", async () => {
    const served = await start({
      publicOrigins: ["https://mori.example.ts.net:8443"],
      signIn: "/open",
    });
    const refusal = (host: string) =>
      new Promise<unknown>((resolve, reject) => {
        const request = NodeHttp.request(
          {
            host: "127.0.0.1",
            port: served.port,
            path: "/api/session",
            headers: { host },
          },
          (response) => {
            let text = "";
            response.on("data", (chunk: Buffer) => {
              text += chunk.toString();
            });
            response.on("end", () => resolve(JSON.parse(text)));
          },
        );
        request.on("error", reject);
        request.end();
      });

    expect(await refusal("mori.example.ts.net:8443")).toMatchObject({
      code: "session-required",
      sign_in: "/open",
    });
    expect(await refusal(new URL(served.origin).host)).not.toHaveProperty("sign_in");
  });

  it("registers hosts only from a page on the loopback origin", async () => {
    const publicOrigin = "https://mori.example.ts.net:8443";
    const served = await start({ publicOrigins: [publicOrigin] });
    const headers = await session(served);
    const access = await fetch(`${served.origin}/api/session`, {
      headers: { ...headers, origin: publicOrigin },
    });
    expect(await access.json()).toEqual({ canRegisterHosts: false });
    const host = await upstream();
    const body = JSON.stringify({
      url: host.url,
      token: "t",
    });
    /** Sends a request to the public address, as its proxy forwards one. */
    const remote = (method: string, path: string, origin: string, sent = "") =>
      new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
        const request = NodeHttp.request(
          {
            host: "127.0.0.1",
            port: served.port,
            path,
            method,
            headers: {
              host: new URL(publicOrigin).host,
              origin,
              authorization: headers.authorization,
            },
          },
          (response) => {
            let text = "";
            response.on("data", (chunk: Buffer) => {
              text += chunk.toString();
            });
            response.on("end", () =>
              resolve({ status: response.statusCode, body: text }),
            );
          },
        );
        request.on("error", reject);
        request.end(sent);
      });

    // A client that is no browser can name any origin, such as the loopback one.
    for (const origin of [publicOrigin, served.origin]) {
      const refused = await remote("POST", "/api/hosts", origin, body);
      expect(refused.status).toBe(403);
      expect(JSON.parse(refused.body)).toMatchObject({
        code: "registration-local-only",
      });
      const checked = await remote("GET", "/api/session", origin);
      expect(JSON.parse(checked.body)).toEqual({ canRegisterHosts: false });
    }

    const local = await fetch(`${served.origin}/api/hosts`, {
      method: "POST",
      headers: { ...headers, origin: `http://localhost:${served.port}` },
      body,
    });

    expect(local.status).toBe(201);
  });

  it.each([
    { status: 401, type: "application/json", reason: "The host refused the token" },
    { status: 200, type: "text/html", reason: "Expected text/event-stream" },
  ])(
    "rejects manual registration when the catalog answers $status $type",
    async ({ status, type, reason }) => {
      const served = await start();
      const headers = await session(served);
      const host = await upstream({ status, type });
      const response = await fetch(`${served.origin}/api/hosts`, {
        method: "POST",
        headers,
        body: JSON.stringify({ url: host.url, token: "test-token" }),
      });

      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        code: "host-catalog-unavailable",
        error: expect.stringContaining(reason),
      });
      const hosts = await fetch(`${served.origin}/api/hosts`, { headers });
      expect(await hosts.json()).toEqual([]);
    },
  );

  it("reports a stopped host as unreachable", async () => {
    const served = await start({
      hosts: [
        {
          id: "gone",
          name: "Gone",
          url: "http://127.0.0.1:9/api/marimo/v1",
          token: "t",
          engine: "js",
        },
      ],
    });
    const headers = await session(served);
    const response = await fetch(`${served.origin}/api/hosts/gone/marimo/events`, {
      headers,
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "host-unreachable" });
  });

  it("serves the web client with a page fallback and nothing outside it", async () => {
    const web = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-web-"));
    await NodeFs.writeFile(NodePath.join(web, "index.html"), "<main>web</main>");
    await NodeFs.mkdir(NodePath.join(web, "assets"));
    await NodeFs.writeFile(NodePath.join(web, "assets", "app.js"), "export {}");
    const served = await start({ web });

    const page = await fetch(`${served.origin}/h/js/n/pricing.js`);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toBe("<main>web</main>");
    const script = await fetch(`${served.origin}/assets/app.js`);
    expect(script.headers.get("content-type")).toContain("text/javascript");
    expect(script.headers.get("cache-control")).toContain("immutable");
    expect((await fetch(`${served.origin}/assets/missing.js`)).status).toBe(404);
    expect((await fetch(`${served.origin}/..%2f..%2fetc%2fpasswd`)).status).toBe(404);
  });
  it("refuses a host answer outside the protocol's media types", async () => {
    const host = await upstream();
    const served = await start({
      hosts: [{ id: "js", name: "JS", url: host.url, token: "secret", engine: "js" }],
    });
    const headers = await session(served);

    const page = await fetch(`${served.origin}/api/hosts/js/marimo/page`, { headers });
    expect(page.status).toBe(502);
    expect(await page.text()).not.toContain("steal()");

    const edit = await fetch(
      `${served.origin}/api/hosts/js/marimo/notebooks/n1/edits`,
      {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: "{}",
      },
    );
    expect(edit.headers.get("x-content-type-options")).toBe("nosniff");
    expect(edit.headers.get("content-security-policy")).toBe("sandbox");
  });

  it("forwards an edit larger than a registration and refuses one past 16 MiB", async () => {
    const host = await upstream();
    const served = await start({
      hosts: [{ id: "js", name: "JS", url: host.url, token: "secret", engine: "js" }],
    });
    const headers = await session(served);
    const edit = (code: string) =>
      fetch(`${served.origin}/api/hosts/js/marimo/notebooks/n1/edits`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ changes: [{ code }] }),
      });

    const large = await edit("x".repeat(70 * 1024));
    expect(large.status).toBe(202);
    expect(host.seen[0]?.body.length).toBeGreaterThan(70 * 1024);

    const huge = await edit("x".repeat(16 * 1024 * 1024));
    expect(huge.status).toBe(413);
    expect(huge.headers.get("content-type")).toBe("application/problem+json");
    expect(await huge.json()).toMatchObject({
      status: 413,
      title: "Payload Too Large",
    });
    expect(host.seen).toHaveLength(1);
  });

  it("checks a discovered host's record again before it sends the host's token", async () => {
    const host = await upstream();
    const stateDir = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-state-"),
    );
    const record = await publishRecord(stateDir, host.url, "secret");
    const served = await start({ discover: true, stateDir });
    const headers = await session(served);

    const listed = decodeHosts(
      await (await fetch(`${served.origin}/api/hosts`, { headers })).json(),
    );
    expect(listed).toMatchObject([{ source: "local" }]);
    const edits = `${served.origin}/api/hosts/${listed[0]?.id}/marimo/notebooks/n1/edits`;
    const send = () =>
      fetch(edits, { method: "POST", headers: { ...headers }, body: "{}" });
    expect((await send()).status).toBe(202);

    // The host stops and its record goes. A process that takes over its port must not
    // receive the token, in a change or in a read.
    await NodeFs.rm(record);
    const read = `${served.origin}/api/hosts/${listed[0]?.id}/marimo/events`;
    for (const gone of [await send(), await fetch(read, { headers })]) {
      expect(gone.status).toBe(404);
      expect(await gone.json()).toMatchObject({ code: "host-unavailable" });
    }
    expect(host.seen).toHaveLength(1);
  });

  it("reaches a discovered host again right after one request to it fails", async () => {
    let dropped = false;
    const server = NodeHttp.createServer((request, response) => {
      if (!dropped) {
        dropped = true;
        request.socket.destroy();
        return;
      }
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ reached: true }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("The upstream host has no TCP address");
    }
    const stateDir = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-state-"),
    );
    try {
      await publishRecord(
        stateDir,
        `http://127.0.0.1:${address.port}/api/marimo/v1`,
        "t",
      );
      const served = await start({ discover: true, stateDir });
      const headers = await session(served);
      const listed = decodeHosts(
        await (await fetch(`${served.origin}/api/hosts`, { headers })).json(),
      );
      const catalog = `${served.origin}/api/hosts/${listed[0]?.id}/marimo/extensions/mori.sql/notebooks/n1/catalog`;

      const failed = await fetch(catalog, { headers });
      expect(failed.status).toBe(502);
      expect(await failed.json()).toMatchObject({ code: "host-unreachable" });

      const retried = await fetch(catalog, { headers });
      expect(retried.status).toBe(200);
      expect(await retried.json()).toEqual({ reached: true });
    } finally {
      await NodeFs.rm(stateDir, { recursive: true, force: true });
    }
  });

  it("sends no token to a host whose address two records claim, for reads or edits", async () => {
    const host = await upstream();
    const stateDir = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-state-"),
    );
    try {
      await publishRecord(stateDir, host.url, "secret");
      await publishRecord(stateDir, host.url, "other", "other.json");
      const served = await start({ discover: true, stateDir });
      const headers = await session(served);
      const [listed] = decodeHosts(
        await (await fetch(`${served.origin}/api/hosts`, { headers })).json(),
      );
      const route = `${served.origin}/api/hosts/${listed?.id}/marimo`;

      for (const response of [
        await fetch(`${route}/events`, { headers }),
        await fetch(`${route}/notebooks/n1/edits`, {
          method: "POST",
          headers,
          body: "{}",
        }),
      ]) {
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "host-ambiguous" });
      }
      expect(host.seen).toEqual([]);
    } finally {
      await NodeFs.rm(stateDir, { recursive: true, force: true });
    }
  });

  it("traces a request through to its host, and keeps every credential to itself", async () => {
    const observed = Observed.make();
    const host = await upstream();
    const scope = await Effect.runPromise(Scope.make());
    scopes.push(scope);
    const served = await Effect.runPromise(
      Gateway.serve({
        web: null,
        port: 0,
        discover: false,
        launchKey: "launch-key-to-keep",
        hosts: [
          { id: "lab", name: "Lab", url: host.url, token: "host-token-to-keep" },
          { id: "gone", name: "Gone", url: "http://127.0.0.1:9/api", token: "unused" },
        ],
      }).pipe(Scope.provide(scope), observed.provide),
    );
    const headers = await session(served);
    const run = await fetch(
      `${served.origin}/api/hosts/lab/marimo/notebooks/n1/runtime/runs`,
      { method: "POST", headers, body: "{}" },
    );
    expect(run.status).toBe(202);
    await run.text();
    const gone = await fetch(`${served.origin}/api/hosts/gone/marimo/events`, {
      headers,
    });
    expect(gone.status).toBe(502);

    const about = (path: string) =>
      observed
        .named("Gateway.request")
        .find((span) => span.attributes.get("path") === path);
    const traced = about("/api/hosts/lab/marimo/notebooks/n1/runtime/runs");
    expect(traced?.attributes.get("status")).toBe(202);
    expect(host.seen.at(-1)?.headers.traceparent).toContain(
      `${traced?.traceId}-${traced?.spanId}`,
    );
    expect(observed.logged("mori.gateway.host_unreachable")).toMatchObject([
      { level: "Warn", fields: { host_id: "gone" } },
    ]);

    const token = headers.authorization.replace("Bearer ", "");
    for (const hidden of ["launch-key-to-keep", "host-token-to-keep", token]) {
      expect(observed.text()).not.toContain(hidden);
    }
  });

  it("answers 500 for its own failure and logs the request without its query", async () => {
    const logged: Array<unknown> = [];
    const logger = Logger.make((entry) => {
      logged.push({
        message: entry.message,
        cause: Cause.pretty(entry.cause),
        level: entry.logLevel,
        fields: entry.fiber.getRef(References.CurrentLogAnnotations),
      });
    });
    const scope = await Effect.runPromise(Scope.make());
    scopes.push(scope);
    const served = await Effect.runPromise(
      Gateway.serve({
        web: null,
        port: 0,
        discover: false,
        hosts: [
          { id: "lab", name: "Lab", url: "http://127.0.0.1:9/api", token: "secret" },
        ],
        render: () => Promise.reject(new Error("The renderer broke")),
      }).pipe(Scope.provide(scope), Effect.provide(Logger.layer([logger]))),
    );
    const response = await fetch(`${served.origin}/api/hosts/lab/render?source=v1`, {
      method: "POST",
      headers: await session(served),
      body: "{}",
    });

    expect(response.status).toBe(500);
    await expect.poll(() => logged).toHaveLength(1);
    expect(logged).toMatchObject([
      {
        message: ["mori.gateway.failed"],
        cause: expect.stringContaining("The renderer broke"),
        level: "Error",
        fields: { method: "POST", path: "/api/hosts/lab/render" },
      },
    ]);
  });

  describe("canvas files", () => {
    let root: string;
    let file: string;

    beforeEach(async () => {
      root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-layouts-"));
      file = NodePath.join(root, "layouts", "queueing.canvas.json");
    });

    afterEach(async () => {
      await NodeFs.rm(root, { recursive: true, force: true });
    });

    const decode = Schema.decodeUnknownSync(
      Schema.Struct({
        canvas: Schema.Struct({ arrangement: Schema.String }),
        etag: Schema.String,
        readOnly: Schema.NullOr(Schema.String),
      }),
    );
    const decodeFile = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ arrangement: Schema.String })),
    );

    /** A catalog of one project under `root` and one notebook without mori app config. */
    const records = (
      operations: ReadonlyArray<string> = ["notebook.edit"],
      status = "indexed",
    ) => [
      {
        event: "project",
        data: {
          project: {
            id: "p1",
            name: "Python",
            root,
            status,
            message: null,
            operations: [],
          },
        },
      },
      catalogNotebook("n1", "queueing.py", operations),
      catalogNotebook("n2", "shared.js", ["mori.notebook.configure"]),
    ];

    it("creates the file on the first write and refuses a write from an older read", async () => {
      const { get, put } = await layouts(
        (await upstream(undefined, () => records())).url,
      );
      const empty = decode(await (await get()).json());
      expect(empty).toEqual({
        canvas: { arrangement: "down" },
        etag: "none",
        readOnly: null,
      });

      expect((await put(empty.etag, "across")).status).toBe(200);
      expect(decodeFile(await NodeFs.readFile(file, "utf8")).arrangement).toBe(
        "across",
      );

      const stale = await put(empty.etag, "engines");
      expect(stale.status).toBe(412);
      expect(await stale.json()).toMatchObject({ code: "layout-stale" });

      const kept = await get("n2");
      expect(kept.status).toBe(409);
      expect(await kept.json()).toMatchObject({ code: "layout-in-notebook" });
    });

    it("lands exactly one of two concurrent writes, and the file is the one that got 200", async () => {
      const { get, put } = await layouts(
        (await upstream(undefined, () => records())).url,
      );

      for (let round = 0; round < 40; round++) {
        const { etag } = decode(await (await get()).json());
        const writes = await Promise.all(
          ["across", "down"].map(async (arrangement) => ({
            arrangement,
            status: (await put(etag, arrangement)).status,
          })),
        );
        const stored = decodeFile(await NodeFs.readFile(file, "utf8")).arrangement;

        expect(new Set(writes.map(({ status }) => status))).toEqual(
          new Set([200, 412]),
        );
        expect(writes.find(({ status }) => status === 200)?.arrangement).toBe(stored);
      }
    });

    it("keeps every change when browsers and an agent's process write at once", async () => {
      const { gateway, headers } = await layouts(
        (await upstream(undefined, () => records())).url,
      );
      const route = `${gateway.origin}/api/hosts/python/layouts/canvas?notebook=n1`;
      const Held = Schema.Struct({ canvas: Canvas.Canvas, etag: Schema.String });
      const read = async () =>
        Schema.decodeUnknownSync(Held)(await (await fetch(route, { headers })).json());
      const browser = async (name: string) => {
        for (let at = 0; at < 10;) {
          const { canvas, etag } = await read();
          const moved = Canvas.apply(canvas, {
            positions: { [`${name}-${at}`]: { x: at, y: 0 } },
          });
          const response = await fetch(route, {
            method: "PUT",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ base: etag, canvas: moved }),
          });
          expect([200, 412]).toContain(response.status);
          at += response.status === 200 ? 1 : 0;
        }
      };
      const agent = new Promise<string>((resolve, reject) => {
        NodeChildProcess.execFile(
          "bun",
          [
            NodePath.join(
              import.meta.dirname,
              "../../@mori-core/tests/LayoutFile.worker.ts",
            ),
            root,
            "queueing.py",
            "agent",
            "10",
          ],
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
      });
      await Promise.all([browser("a"), browser("b"), agent]);

      const names = ["a", "agent", "b"].flatMap((name) =>
        Array.from({ length: 10 }, (_, at) => `${name}-${at}`),
      );
      expect(Object.keys((await read()).canvas.positions).sort()).toEqual(names.sort());
    });

    it("answers 422 for a file it cannot read, names it, and leaves it alone", async () => {
      const { get, put } = await layouts(
        (await upstream(undefined, () => records())).url,
      );
      const newer = '{"version":99,"mine":"hand written"}\n';
      await NodeFs.mkdir(NodePath.dirname(file));
      await NodeFs.writeFile(file, newer);

      for (const response of [await get(), await put("none", "across")]) {
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({
          code: "layout-unreadable",
          error: expect.stringContaining("queueing.canvas.json"),
        });
      }
      expect(await NodeFs.readFile(file, "utf8")).toBe(newer);
    });

    it("answers 503 while the host's catalog is unavailable or still indexing", async () => {
      const broken = await layouts(
        (await upstream({ status: 500, type: "application/json" })).url,
      );
      const failed = await broken.get();
      expect(failed.status).toBe(503);
      expect(await failed.json()).toMatchObject({ code: "host-catalog-unavailable" });

      const indexing = await layouts(
        (await upstream(undefined, () => records(undefined, "indexing").slice(0, 1)))
          .url,
      );
      const waiting = await indexing.get();
      expect(waiting.status).toBe(503);
      expect(await waiting.json()).toMatchObject({ code: "host-indexing" });
    });

    it("shows a canvas the notebook does not permit to change, and refuses a write", async () => {
      const { get, put } = await layouts(
        (await upstream(undefined, () => records([]))).url,
      );
      const shown = decode(await (await get()).json());
      expect(shown.readOnly).toBe("The document does not permit edits.");

      const refused = await put(shown.etag, "across");
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "layout-read-only" });
      await expect(NodeFs.stat(file)).rejects.toThrow();
    });

    it("reads and writes no path that a host added by hand names", async () => {
      const { url } = await upstream(undefined, () => records());
      const { gateway, headers, get, put } = await layouts(url);
      const added = await fetch(`${gateway.origin}/api/hosts`, {
        method: "POST",
        headers,
        body: JSON.stringify({ url, token: "host-token" }),
      });
      const { id } = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))(
        await added.json(),
      );

      for (const response of [await get("n1", id), await put("none", "across", id)]) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "layout-not-shared" });
      }
      await expect(NodeFs.stat(file)).rejects.toThrow();
    });
  });

  it("scopes a saved notebook link to its discovered endpoint and a unique catalog path", async () => {
    const stateDir = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-links-"),
    );

    try {
      const root = NodePath.join(stateDir, "project");
      const file = NodePath.join(root, "review.sql");
      await NodeFs.mkdir(root, { mode: 0o700 });
      await NodeFs.writeFile(file, "select 42");

      const project = {
        id: "p1",
        name: "SQL",
        root,
        status: "indexed",
        message: null,
        operations: [],
      };
      const notebook = {
        id: "n1",
        project_id: "p1",
        name: "review.sql",
        path: "review.sql",
        modified_at: null,
        operations: [],
      };
      const records = [
        { event: "project", data: { project } },
        { event: "notebook", data: { notebook } },
      ];
      const moved = NodePath.join(root, "renamed.sql");
      const original = await upstream(
        undefined,
        () => records,
        async () => {
          await NodeFs.rename(file, moved);
          const prepared = NodePath.join(root, "prepared.sql");
          await NodeFs.writeFile(prepared, "select 73");
          await NodeFs.rename(prepared, file);
        },
      );
      const other = await upstream(undefined, () => records);
      const record = await publishRecord(stateDir, original.url, "original-token");
      await publishRecord(stateDir, other.url, "other-token", "other.json");

      const gateway = await start({ discover: true, stateDir });
      const route = new URL("/api/notebook-links", gateway.origin);
      expect((await fetch(route)).status).toBe(401);
      const headers = await session(gateway);
      const listed = decodeHosts(
        await (await fetch(new URL("/api/hosts", gateway.origin), { headers })).json(),
      );
      const registered = listed.find(({ url }) => url === original.url);
      if (registered === undefined) {
        throw new Error("The original host is missing from discovery");
      }
      const locate = (address: Record<string, string>) => {
        route.search = new URLSearchParams(address).toString();
        return fetch(route, { headers });
      };
      const decodeLink = Schema.decodeUnknownSync(
        Schema.Struct({
          host: Schema.String,
          notebook: Schema.String,
          source: Schema.String,
        }),
      );

      const issued = await locate({ host: registered.id, notebook: "n1" });
      expect(issued.status).toBe(200);
      const link = decodeLink(await issued.json());
      expect(link).toMatchObject({ host: registered.id, notebook: "n1" });
      expect(await (await locate({ source: link.source })).json()).toEqual(link);
      expect(other.seen).toHaveLength(0);

      records.push(
        { event: "project", data: { project: { ...project, id: "p2" } } },
        {
          event: "notebook",
          data: { notebook: { ...notebook, id: "n2", project_id: "p2" } },
        },
      );
      const ambiguous = await locate({ source: link.source });
      expect(ambiguous.status).toBe(409);
      expect(await ambiguous.json()).toMatchObject({ code: "notebook-link-ambiguous" });
      records.splice(2);

      const duplicate = await publishRecord(
        stateDir,
        original.url,
        "duplicate-token",
        "duplicate.json",
      );
      expect((await locate({ source: link.source })).status).toBe(409);
      await NodeFs.rm(duplicate);

      const save = new URL(
        `/api/hosts/${registered.id}/marimo/notebooks/n1/save`,
        gateway.origin,
      );
      expect((await fetch(save, { headers, method: "POST", body: "{}" })).status).toBe(
        200,
      );
      expect(await NodeFs.readFile(file, "utf8")).toBe("select 73");
      expect((await locate({ source: link.source })).status).toBe(404);
      const recovered = decodeLink(
        await (await locate({ host: registered.id, notebook: "n1" })).json(),
      );
      expect(recovered.source).not.toBe(link.source);
      expect(await (await locate({ source: recovered.source })).json()).toEqual(
        recovered,
      );

      await NodeFs.rm(file);
      expect((await locate({ source: link.source })).status).toBe(404);
      await NodeFs.writeFile(file, "select 42");
      expect((await locate({ source: link.source })).status).toBe(404);
      expect((await locate({ source: recovered.source })).status).toBe(404);
      await NodeFs.rm(file);
      await NodeFs.rename(moved, file);
      if (process.getuid?.() !== 0) {
        await NodeFs.chmod(root, 0o000);
        try {
          expect((await locate({ source: link.source })).status).toBe(404);
        } finally {
          await NodeFs.chmod(root, 0o700);
        }
      }

      const contacted = original.seen.length;
      await NodeFs.chmod(record, 0o644);
      expect((await locate({ source: link.source })).status).toBe(404);
      const writes = new URL(
        `/api/hosts/${registered.id}/marimo/notebooks/n1/edits`,
        gateway.origin,
      );
      expect(
        (await fetch(writes, { headers, method: "POST", body: "{}" })).status,
      ).toBe(404);
      expect(original.seen).toHaveLength(contacted);
      expect(other.seen).toHaveLength(0);
    } finally {
      await NodeFs.rm(stateDir, { recursive: true, force: true });
    }
  });

  it("keeps a notebook link across receipted saves and rejects a byte-identical replacement", async () => {
    const stateDir = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-lineage-"),
    );

    try {
      const root = NodePath.join(await NodeFs.realpath(stateDir), "project");
      const file = NodePath.join(root, "review.sql");
      await NodeFs.mkdir(root, { mode: 0o700 });
      await NodeFs.writeFile(file, "select 42");
      const records = [
        {
          event: "project",
          data: {
            project: {
              id: "p1",
              name: "SQL",
              root,
              status: "indexed",
              message: null,
              operations: [],
            },
          },
        },
        {
          event: "notebook",
          data: {
            notebook: {
              id: "n1",
              project_id: "p1",
              name: "review.sql",
              path: "review.sql",
              modified_at: null,
              operations: [],
            },
          },
        },
      ];

      // Saves as `mori serve` does: the receipt links the prepared file to the
      // lineage before the rename installs it at the catalog path.
      let saves = 0;
      const host = await upstream(
        undefined,
        () => records,
        async () => {
          const project = SaveReceipts.projectKey(
            root,
            await NodeFs.lstat(root, { bigint: true }),
          );
          const location = SaveReceipts.hash([project ?? "", "review.sql"]);
          const before = await fileKey(file);
          const prepared = NodePath.join(root, ".review.sql.save");
          saves += 1;
          await NodeFs.writeFile(prepared, `select ${42 + saves}`);
          await SaveReceipts.prepare(
            stateDir,
            location,
            before,
            await fileKey(prepared),
          );
          await NodeFs.rename(prepared, file);
          await SaveReceipts.forget(stateDir, location, before);
        },
      );
      await publishRecord(stateDir, host.url, "host-token");

      const gateway = await start({ discover: true, stateDir });
      const headers = await session(gateway);
      const [registered] = decodeHosts(
        await (await fetch(new URL("/api/hosts", gateway.origin), { headers })).json(),
      );
      if (registered === undefined) {
        throw new Error("The host is missing from discovery");
      }
      const route = new URL("/api/notebook-links", gateway.origin);
      const locate = (address: Record<string, string>) => {
        route.search = new URLSearchParams(address).toString();
        return fetch(route, { headers });
      };
      const decodeLink = Schema.decodeUnknownSync(
        Schema.Struct({
          host: Schema.String,
          notebook: Schema.String,
          source: Schema.String,
        }),
      );
      const link = decodeLink(
        await (await locate({ host: registered.id, notebook: "n1" })).json(),
      );
      const save = () =>
        fetch(
          new URL(
            `/api/hosts/${registered.id}/marimo/notebooks/n1/save`,
            gateway.origin,
          ),
          { headers, method: "POST", body: "{}" },
        );

      for (const text of ["select 43", "select 44"]) {
        const before = await NodeFs.stat(file, { bigint: true });
        expect((await save()).status).toBe(200);
        expect(await NodeFs.readFile(file, "utf8")).toBe(text);
        expect((await NodeFs.stat(file, { bigint: true })).ino).not.toBe(before.ino);
        expect(await (await locate({ source: link.source })).json()).toEqual(link);
      }

      const copy = NodePath.join(root, "copy.sql");
      await NodeFs.copyFile(file, copy);
      await NodeFs.rename(copy, file);
      const replaced = await locate({ source: link.source });
      expect(replaced.status).toBe(404);
      expect(await replaced.json()).toMatchObject({
        code: "notebook-link-unavailable",
      });
      const fresh = decodeLink(
        await (await locate({ host: registered.id, notebook: "n1" })).json(),
      );
      expect(fresh.source).not.toBe(link.source);

      expect((await save()).status).toBe(200);
      expect(await (await locate({ source: fresh.source })).json()).toEqual(fresh);
      expect((await locate({ source: link.source })).status).toBe(404);
    } finally {
      await NodeFs.rm(stateDir, { recursive: true, force: true });
    }
  });

  it("answers a bookmark retryably while its host's catalog is unavailable", async () => {
    const stateDir = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-outage-"),
    );

    try {
      const root = NodePath.join(await NodeFs.realpath(stateDir), "project");
      await NodeFs.mkdir(root, { mode: 0o700 });
      await NodeFs.writeFile(NodePath.join(root, "review.sql"), "select 42");
      const catalog = { status: 200, type: "text/event-stream" };
      const host = await upstream(catalog, () => [
        {
          event: "project",
          data: {
            project: {
              id: "p1",
              name: "SQL",
              root,
              status: "indexed",
              message: null,
              operations: [],
            },
          },
        },
        {
          event: "notebook",
          data: {
            notebook: {
              id: "n1",
              project_id: "p1",
              name: "review.sql",
              path: "review.sql",
              modified_at: null,
              operations: [],
            },
          },
        },
      ]);
      const record = await publishRecord(stateDir, host.url, "host-token");

      const gateway = await start({ discover: true, stateDir });
      const headers = await session(gateway);
      const [registered] = decodeHosts(
        await (await fetch(new URL("/api/hosts", gateway.origin), { headers })).json(),
      );
      if (registered === undefined) {
        throw new Error("The host is missing from discovery");
      }
      const route = new URL("/api/notebook-links", gateway.origin);
      const locate = (address: Record<string, string>) => {
        route.search = new URLSearchParams(address).toString();
        return fetch(route, { headers });
      };
      const link = Schema.decodeUnknownSync(
        Schema.Struct({
          host: Schema.String,
          notebook: Schema.String,
          source: Schema.String,
        }),
      )(await (await locate({ host: registered.id, notebook: "n1" })).json());

      catalog.status = 503;
      const outage = await locate({ source: link.source });
      expect(outage.status).toBe(503);
      expect(await outage.json()).toMatchObject({
        code: "notebook-link-catalog-unavailable",
      });

      catalog.status = 200;
      const recovered = await locate({ source: link.source });
      expect(recovered.status).toBe(200);
      expect(await recovered.json()).toEqual(link);

      // A stopped host is told apart from a missing file, which waiting won't bring back.
      await NodeFs.rm(record);
      for (const address of [
        { source: link.source },
        { host: registered.id, notebook: "n1" },
      ]) {
        const stopped = await locate(address);
        expect(stopped.status).toBe(404);
        expect(await stopped.json()).toMatchObject({
          code: "notebook-link-host-unavailable",
        });
      }
    } finally {
      await NodeFs.rm(stateDir, { recursive: true, force: true });
    }
  });

  it("answers a bookmark retryably while its project is indexing, and 404 once its file is gone from the index", async () => {
    const stateDir = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-indexing-"),
    );

    try {
      const root = NodePath.join(await NodeFs.realpath(stateDir), "project");
      await NodeFs.mkdir(root, { mode: 0o700 });
      await NodeFs.writeFile(NodePath.join(root, "review.sql"), "select 42");
      // The project as the host's catalog shows it, and whether it lists the notebook.
      const index = { status: "indexed", listed: true };
      const host = await upstream(undefined, () => [
        {
          event: "project",
          data: {
            project: {
              id: "p1",
              name: "SQL",
              root,
              status: index.status,
              message: null,
              operations: [],
            },
          },
        },
        ...(index.listed
          ? [
              {
                event: "notebook",
                data: {
                  notebook: {
                    id: "n1",
                    project_id: "p1",
                    name: "review.sql",
                    path: "review.sql",
                    modified_at: null,
                    operations: [],
                  },
                },
              },
            ]
          : []),
      ]);
      await publishRecord(stateDir, host.url, "host-token");

      const gateway = await start({ discover: true, stateDir });
      const headers = await session(gateway);
      const [registered] = decodeHosts(
        await (await fetch(new URL("/api/hosts", gateway.origin), { headers })).json(),
      );
      if (registered === undefined) {
        throw new Error("The host is missing from discovery");
      }
      const route = new URL("/api/notebook-links", gateway.origin);
      const locate = (address: Record<string, string>) => {
        route.search = new URLSearchParams(address).toString();
        return fetch(route, { headers });
      };
      const link = Schema.decodeUnknownSync(
        Schema.Struct({
          host: Schema.String,
          notebook: Schema.String,
          source: Schema.String,
        }),
      )(await (await locate({ host: registered.id, notebook: "n1" })).json());

      index.status = "indexing";
      index.listed = false;
      const indexing = await locate({ source: link.source });
      expect(indexing.status).toBe(503);
      expect(await indexing.json()).toMatchObject({ code: "notebook-link-indexing" });

      index.listed = true;
      const listed = await locate({ source: link.source });
      expect(listed.status).toBe(503);
      expect(await listed.json()).toMatchObject({ code: "notebook-link-indexing" });

      index.status = "indexed";
      const indexed = await locate({ source: link.source });
      expect(indexed.status).toBe(200);
      expect(await indexed.json()).toEqual(link);

      index.listed = false;
      const gone = await locate({ source: link.source });
      expect(gone.status).toBe(404);
      expect(await gone.json()).toMatchObject({ code: "notebook-link-unavailable" });
    } finally {
      await NodeFs.rm(stateDir, { recursive: true, force: true });
    }
  });

  it("serves no file that a symbolic link in the web build points outside it", async () => {
    const outside = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-secret-"),
    );
    await NodeFs.writeFile(NodePath.join(outside, "secret.txt"), "top secret");
    const web = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-web-"));
    await NodeFs.writeFile(NodePath.join(web, "index.html"), "<main>web</main>");
    await NodeFs.mkdir(NodePath.join(web, "assets"));
    await NodeFs.symlink(
      NodePath.join(outside, "secret.txt"),
      NodePath.join(web, "assets", "secret.js"),
    );
    await NodeFs.symlink(
      NodePath.join(outside, "secret.txt"),
      NodePath.join(web, "leak.html"),
    );
    const served = await start({ web });

    const asset = await fetch(`${served.origin}/assets/secret.js`);
    expect(asset.status).toBe(404);
    expect(await asset.text()).not.toContain("top secret");
    expect(await (await fetch(`${served.origin}/leak.html`)).text()).toBe(
      "<main>web</main>",
    );
  });
});

/** Sends a request and answers its headers and the bytes on the wire, still encoded. */
const wire = (url: string, headers: NodeHttp.OutgoingHttpHeaders, method = "GET") =>
  new Promise<{ status: number; headers: NodeHttp.IncomingHttpHeaders; body: Buffer }>(
    (resolve, reject) => {
      NodeHttp.request(url, { headers, method }, (response) => {
        const chunks: Array<Buffer> = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      })
        .on("error", reject)
        .end();
    },
  );

describe("the web client's files", () => {
  let web: string;
  const code = "console.log('loaded');\n".repeat(500);
  // Marked, so a copy the gateway compressed itself would not pass for the build's.
  const copies = {
    br: NodeZlib.brotliCompressSync(`/* br */${code}`),
    gz: NodeZlib.gzipSync(`/* gz */${code}`),
  };

  beforeEach(async () => {
    web = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-static-"));
    await NodeFs.mkdir(NodePath.join(web, "assets"));
    await NodeFs.writeFile(NodePath.join(web, "index.html"), "<main>web</main>");
    await NodeFs.writeFile(NodePath.join(web, "assets", "app.js"), code);
    await NodeFs.writeFile(NodePath.join(web, "assets", "app.js.br"), copies.br);
    await NodeFs.writeFile(NodePath.join(web, "assets", "app.js.gz"), copies.gz);
    await NodeFs.writeFile(NodePath.join(web, "assets", "bare.js"), code);
  });

  afterEach(() => NodeFs.rm(web, { recursive: true, force: true }));

  it("sends the copy the build compressed in the encoding a request accepts", async () => {
    const url = `${(await start({ web })).origin}/assets/app.js`;
    const plain = await wire(url, { "accept-encoding": "br;q=0, gzip;q=0, *" });
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body.toString()).toBe(code);

    const br = await wire(url, { "accept-encoding": "gzip, deflate, br, zstd" });
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.body.equals(copies.br)).toBe(true);

    const gz = await wire(url, { "accept-encoding": "br;q=0.5, gzip" });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.body.equals(copies.gz)).toBe(true);

    for (const { headers, body } of [plain, br, gz]) {
      expect(headers.vary).toBe("Accept-Encoding");
      expect(headers["content-length"]).toBe(String(body.length));
      expect(headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    }
    // Each encoding is a representation of its own, so no tag stands for two.
    expect(new Set([plain, br, gz].map(({ headers }) => headers.etag)).size).toBe(3);

    const head = await wire(url, { "accept-encoding": "br" }, "HEAD");
    expect(head.headers["content-length"]).toBe(String(copies.br.length));
    expect(head.body).toHaveLength(0);
  });

  it("sends a file without a compressed copy as it is", async () => {
    const { origin } = await start({ web });
    const bare = await wire(`${origin}/assets/bare.js`, { "accept-encoding": "br" });
    expect(bare.headers["content-encoding"]).toBeUndefined();
    expect(bare.body.toString()).toBe(code);
  });

  it("answers a page the browser still holds with an empty 304", async () => {
    const { origin } = await start({ web });
    const first = await wire(`${origin}/h/js/n/pricing.js`, {});
    expect(first.headers["cache-control"]).toBe("no-cache");
    const again = await wire(`${origin}/`, {
      "if-none-match": first.headers.etag ?? "",
    });
    expect(again.status).toBe(304);
    expect(again.body).toHaveLength(0);

    await NodeFs.writeFile(NodePath.join(web, "index.html"), "<main>next</main>");
    const next = await wire(`${origin}/`, {
      "if-none-match": first.headers.etag ?? "",
    });
    expect(next.status).toBe(200);
    expect(next.body.toString()).toBe("<main>next</main>");
  });
});

/** A host whose event streams the test writes to itself. */
async function streaming() {
  const open: Array<NodeHttp.ServerResponse> = [];
  let closed = 0;
  const server = NodeHttp.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    response.on("close", () => {
      closed += 1;
    });
    open.push(response);
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The upstream host has no TCP address");
  }
  return {
    url: `http://127.0.0.1:${address.port}/api/marimo/v1`,
    open,
    closed: () => closed,
  };
}

/** Opens the host's event stream through a gateway, as the bytes arrive. */
async function followed(host: { readonly url: string }, encoding: "br" | "gzip") {
  const served = await start({
    hosts: [{ id: "js", name: "JavaScript", url: host.url, token: "t" }],
  });
  const headers = { ...(await session(served)), "accept-encoding": encoding };

  return new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
    NodeHttp.get(
      `${served.origin}/api/hosts/js/marimo/events`,
      { headers },
      resolve,
    ).on("error", reject);
  });
}

describe("a compressed event stream", () => {
  it.each(["br", "gzip"] as const)(
    "delivers each small event with %s before the host sends another",
    async (encoding) => {
      const host = await streaming();
      const response = await followed(host, encoding);
      expect(response.headers["content-encoding"]).toBe(encoding);
      expect(response.headers.vary).toBe("Accept-Encoding");
      const decoder =
        encoding === "br" ? NodeZlib.createBrotliDecompress() : NodeZlib.createGunzip();
      let read = "";
      response.pipe(decoder).on("data", (chunk: Buffer) => {
        read += chunk.toString();
      });

      let sent = "";
      for (const event of ["data: 1\n\n", ": ping\n\n", "data: 2\n\n"]) {
        host.open[0]?.write(event);
        sent += event;
        // The host's stream stays open and silent until this one arrived.
        await expect.poll(() => read).toBe(sent);
      }

      response.destroy();
      await expect.poll(() => host.closed()).toBe(1);
    },
  );

  it("shrinks repeated records to a fraction", async () => {
    const host = await streaming();
    const response = await followed(host, "br");
    const record = `data: ${JSON.stringify({ text: "a row of a table ".repeat(4000) })}\n\n`;
    let wired = 0;
    let read = 0;
    const decoder = NodeZlib.createBrotliDecompress();
    response.on("data", (chunk: Buffer) => {
      wired += chunk.length;
    });
    response.pipe(decoder).on("data", (chunk: Buffer) => {
      read += chunk.length;
    });
    host.open[0]?.write(record);
    await expect.poll(() => read).toBe(record.length);
    expect(wired).toBeLessThan(record.length / 20);
    response.destroy();
  });

  it("stops reading from the host while its client does not read, and once it left", async () => {
    const host = await streaming();
    const response = await followed(host, "br");
    response.pause();
    const upstreamResponse = host.open[0];
    let written = 0;
    // Random text does not shrink, so what the client leaves unread fills every buffer.
    const push = () => {
      while (upstreamResponse?.writable === true && written < 256 * 1024 * 1024) {
        const chunk = NodeCrypto.randomBytes(48 * 1024).toString("base64");
        written += chunk.length;
        if (!upstreamResponse.write(chunk)) {
          upstreamResponse.once("drain", push);
          return;
        }
      }
    };
    push();

    let before = -1;
    await expect
      .poll(
        () => {
          const still = written === before;
          before = written;
          return still;
        },
        { interval: 250, timeout: 10_000 },
      )
      .toBe(true);
    expect(written).toBeLessThan(64 * 1024 * 1024);

    response.destroy();
    await expect.poll(() => host.closed()).toBe(1);
  });
});

describe("a host's catalog", () => {
  const records = [
    { event: "host", data: { host: { operations: ["notebook.create"] } } },
    {
      event: "project",
      data: {
        project: {
          id: "p1",
          name: "SQL",
          root: "/work",
          status: "indexed",
          message: null,
          operations: ["notebook.create"],
        },
      },
    },
    ...["review.sql", "audit.sql"].map((name, index) => ({
      event: "notebook",
      data: {
        notebook: {
          id: `n${index}`,
          project_id: "p1",
          name,
          path: name,
          created_at: "2026-01-01T00:00:00Z",
          modified_at: "2026-01-01T00:00:00Z",
          operations: [],
        },
      },
    })),
  ];
  const decodeCatalog = Schema.decodeUnknownSync(Schema.fromJsonString(Catalog));

  it("answers the whole catalog, and an empty 304 until it changes", async () => {
    let listed = records;
    const host = await upstream(undefined, () => listed);
    const served = await start({
      hosts: [{ id: "sql", name: "SQL", url: host.url, token: "t" }],
    });
    const url = `${served.origin}/api/hosts/sql/catalog`;
    const headers = await session(served);

    const first = await wire(url, headers);
    expect(first.status).toBe(200);
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const catalog = decodeCatalog(first.body.toString());
    expect(catalog.operations).toEqual(["notebook.create"]);
    expect(catalog.projects.map(({ id }) => id)).toEqual(["p1"]);
    expect(catalog.notebooks.map(({ name }) => name)).toEqual([
      "audit.sql",
      "review.sql",
    ]);

    const held = { ...headers, "if-none-match": first.headers.etag ?? "" };
    const same = await wire(url, held);
    expect(same.status).toBe(304);
    expect(same.body).toHaveLength(0);

    listed = records.slice(0, -1);
    const changed = await wire(url, held);
    expect(changed.status).toBe(200);
    expect(
      decodeCatalog(changed.body.toString()).notebooks.map(({ name }) => name),
    ).toEqual(["review.sql"]);
    // Every read closed the stream it opened on the host.
    await expect.poll(() => host.streamsClosed()).toBe(3);
  });

  it("refuses a request without a session or from another site", async () => {
    const host = await upstream(undefined, () => records);
    const served = await start({
      hosts: [{ id: "sql", name: "SQL", url: host.url, token: "t" }],
    });
    const url = `${served.origin}/api/hosts/sql/catalog`;

    expect((await wire(url, {})).status).toBe(401);
    expect((await wire(url, { authorization: "Bearer guess" })).status).toBe(401);
    const headers = await session(served);
    expect(
      (await wire(url, { ...headers, origin: "https://elsewhere.example" })).status,
    ).toBe(403);
    expect(await requestWithHost(served, "elsewhere.example")).toBe(403);
    expect(host.seen).toHaveLength(0);
  });

  it("says that a host is away while the others answer", async () => {
    const well = await upstream(undefined, () => records);
    const failing = await upstream({ status: 500, type: "text/plain" });
    const silent = await streaming();
    const served = await start({
      hosts: [
        { id: "well", name: "Well", url: well.url, token: "t" },
        { id: "failing", name: "Failing", url: failing.url, token: "t" },
        { id: "silent", name: "Silent", url: silent.url, token: "t" },
        { id: "stopped", name: "Stopped", url: "http://127.0.0.1:9", token: "t" },
      ],
    });
    const headers = await session(served);
    const read = (id: string) =>
      wire(`${served.origin}/api/hosts/${id}/catalog`, headers);

    const slow = read("silent");
    expect((await read("well")).status).toBe(200);
    for (const id of ["failing", "stopped"]) {
      const { status, headers: answered, body } = await read(id);
      expect(status).toBe(503);
      expect(answered["cache-control"]).toBe("no-store");
      expect(body.toString()).toContain("host-catalog-unavailable");
    }
    expect((await read("unknown")).status).toBe(404);
    // A host that accepts the stream and says nothing is given up on.
    expect((await slow).status).toBe(503);
    await expect.poll(() => silent.closed()).toBe(1);
  });
});

it("compresses its own list of hosts and leaves a short answer alone", async () => {
  const host = await upstream();
  const hosts = Array.from({ length: 12 }, (_, index) => ({
    id: `h${index}`,
    name: `Host ${index}`,
    url: host.url,
    token: "t",
  }));
  const served = await start({ hosts });
  const headers = { ...(await session(served)), "accept-encoding": "br, gzip" };

  const listed = await wire(`${served.origin}/api/hosts`, headers);
  expect(listed.headers["content-encoding"]).toBe("br");
  expect(listed.headers["content-length"]).toBe(String(listed.body.length));
  expect(
    decodeHosts(JSON.parse(NodeZlib.brotliDecompressSync(listed.body).toString())),
  ).toHaveLength(12);

  const short = await wire(`${served.origin}/api/session`, headers);
  expect(short.headers["content-encoding"]).toBeUndefined();
});
