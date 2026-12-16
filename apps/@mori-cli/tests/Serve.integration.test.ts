import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Session from "@mori/clients/Session";
import { discoverHosts } from "@mori/protocol/Discovery";
import * as FileHost from "@mori/core/FileHost";
import { implementation as Js } from "@mori/js/host";
import { Effect, Exit, Scope } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import type { Options, Served } from "../src/Serve.ts";

const scopes: Array<Scope.Closeable> = [];

afterEach(async () => {
  for (const scope of scopes.splice(0)) {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

async function start(options: Partial<Options> = {}): Promise<Served> {
  const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-js-"));
  await FileHost.examples(root, async (directory) => {
    await Js.examples?.(directory);
  });
  const scope = await Effect.runPromise(Scope.make());
  scopes.push(scope);

  return Effect.runPromise(
    serveHost({
      host: Js.host({ root }),
      port: 0,
      discovery: false,
      ...options,
    }).pipe(Scope.provide(scope)),
  );
}

describe("serveHost", () => {
  it("serves the host API to clients that hold its token", async () => {
    const served = await start({ token: "test-token" });
    expect(served.token).toBe("test-token");
    expect((await fetch(`${served.api}/events`)).status).toBe(401);

    const session = new Session.HostSession(
      Session.connect({ url: served.api, token: served.token }),
    );
    const catalog = await session.ready.finally(() => session.close());
    const paths = [...catalog.notebooks.values()].map((nb) => nb.path);
    expect(paths.toSorted((a, b) => String(a).localeCompare(String(b)))).toEqual([
      "automata.js",
      "orbits.js",
      "pricing.js",
    ]);
  });

  it("answers only requests that name its loopback origin", async () => {
    const served = await start();
    // fetch sets Host itself, so a rebound name needs a raw request.
    const rebound = await new Promise<number | undefined>((resolve, reject) => {
      NodeHttp.get(
        {
          host: "127.0.0.1",
          port: served.port,
          path: "/api/marimo/v1/events",
          headers: { host: "evil.example", authorization: `Bearer ${served.token}` },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      ).on("error", reject);
    });
    expect(rebound).toBe(403);
  });

  it("publishes a discovery record named for its engine while it serves", async () => {
    const stateDir = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-state-"),
    );
    const served = await start({ discovery: true, stateDir, name: "mori-js" });
    const records = [];

    for await (const record of discoverHosts({ stateDir })) {
      records.push(record);
    }

    expect(records).toMatchObject([
      { url: served.api, token: served.token, name: "mori-js" },
    ]);
  });
});
