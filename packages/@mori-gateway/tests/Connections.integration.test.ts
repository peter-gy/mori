/** The gateway's catalog read, whose stream can break off while it waits. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { Effect } from "effect";
import { expect, it } from "vite-plus/test";
import * as Connections from "../src/Connections.ts";

const listen = (port: number, handler: NodeHttp.RequestListener) =>
  new Promise<NodeHttp.Server>((resolve) => {
    const server = NodeHttp.createServer(handler);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });

const close = (server: NodeHttp.Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

it("does not follow a catalog to the program that took over a stopped host's address", async () => {
  const stateDir = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-state-"));
  const opened = Promise.withResolvers<void>();
  // A host that accepts the stream, sends nothing yet, and stops.
  const host = await listen(0, (_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    opened.resolve();
  });
  const address = host.address();
  if (address === null || typeof address === "string") {
    throw new Error("No TCP address");
  }
  const started = NodeChildProcess.execFileSync(
    "/bin/ps",
    ["-p", String(process.pid), "-o", "lstart="],
    { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } },
  );
  const record = NodePath.join(stateDir, "hosts-v1", "host.json");
  await NodeFs.mkdir(NodePath.dirname(record), { mode: 0o700 });
  await NodeFs.writeFile(
    record,
    JSON.stringify({
      version: 1,
      process: {
        pid: process.pid,
        started_at: new Date(Date.parse(`${started.trim()} UTC`)).toISOString(),
      },
      name: "mori-js",
      url: `http://127.0.0.1:${address.port}/api/marimo/v1`,
      token: "secret",
    }),
    { mode: 0o600 },
  );
  const received: Array<string | undefined> = [];
  let taker: NodeHttp.Server | undefined;

  try {
    const connections = Connections.make({ hosts: [], discover: true, stateDir });
    const found = await Effect.runPromise(connections.discovered(() => true));
    const reading = Effect.runPromise(Effect.flip(connections.catalog(found)));
    await opened.promise;
    await NodeFs.rm(record);
    await close(host);
    taker = await listen(address.port, (request, response) => {
      received.push(request.headers.authorization);
      response.writeHead(503).end();
    });
    expect((await reading)._tag).toBe("@mori/gateway/CatalogUnavailable");
    expect(received).toEqual([]);
  } finally {
    await Promise.all([host, taker].map((server) => server && close(server)));
    await NodeFs.rm(stateDir, { recursive: true, force: true });
  }
}, 15_000);
