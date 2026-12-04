import { setTimeout as delay } from "node:timers/promises";
import * as NodeHttp from "node:http";
import { Client } from "@marimo-team/client";
import { describe, expect, it, onTestFinished } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { OpenApi } from "effect/http-api";
import * as Host from "../src/Host.ts";
import * as Http from "../src/Http.ts";
import * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import { cell, project, projectId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const token = "contract-token";
/**
 * Serves a host with one notebook over HTTP for the calling test, which closes it when
 * it ends, and answers the protocol's base URL.
 */
async function listen() {
  const mock = MockBackend.make();
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      yield* host.addProject(project, { backend: mock.backend });
      yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("n1"),
        name: "Revenue",
        cells: [cell("a", "let x = 1\nshow one"), cell("b", "use x\nprint two")],
        backend: mock.backend,
      });
    }),
  );
  const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer()), { token });
  const server = NodeHttp.createServer(Http.nodeListener(app));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(resolve);
    });
    await app.dispose();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP listener");
  }

  return `http://127.0.0.1:${address.port}${Protocol.basePath}`;
}

const spec = OpenApi.fromApi(Protocol.Host.Api, {
  referencePolicy: Protocol.Host.referencePolicy,
});

const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
  Object.entries(item ?? {}).flatMap(([method, operation]) =>
    operation && typeof operation === "object" && "operationId" in operation
      ? [{ path, method: method.toUpperCase(), id: String(operation.operationId) }]
      : [],
  ),
);

describe("protocol drift", () => {
  it("offers the stock host protocol mutations", () => {
    const mutations = operations
      .filter((operation) => operation.method !== "GET")
      .map((operation) => operation.id)
      .sort();

    expect(mutations).toEqual(
      Host.operations.filter((name) => !name.startsWith("mori.")).toSorted(),
    );
  });

  it("routes every operation in the OpenAPI document", async () => {
    const base = await listen();
    for (const operation of operations) {
      const path = operation.path.replaceAll(/\{[a-z_]+\}/g, (name) =>
        name === "{notebook_id}" ? "n1" : "unknown",
      );

      // A stream answers with its headers at once, so the request settles without a
      // timeout and any transport error fails the test.
      const response = await fetch(`${base}${path}`, {
        method: operation.method,
        headers: { authorization: `Bearer ${token}`, "idempotency-key": "" },
      });

      const label = `${operation.method} ${operation.path}`;
      expect(response.status, label).not.toBe(405);

      if (operation.method === "GET" && response.ok) {
        expect(response.headers.get("content-type"), label).toContain(
          "text/event-stream",
        );
        await response.body?.cancel();
      } else {
        expect(await response.text(), label).not.toContain("No route");
      }
    }
  });
});

describe("marimo client", () => {
  it("reads the catalog, edits, and runs cells through @marimo-team/client", async () => {
    const client = new Client(await listen(), { token });
    const catalog = [];

    for await (const event of client.events()) {
      catalog.push(event.event);

      if (event.event === "ready") {
        break;
      }
    }

    expect(catalog).toEqual(["host", "project", "notebook", "ready"]);

    const notebook = client.notebook("n1");
    const events = notebook.events();
    const seen: Array<string> = [];

    const settled = new Promise<void>((resolve, reject) => {
      events.subscribe((event) => {
        const status = event.event === "run" ? event.data.run.state.status : undefined;
        seen.push(`${event.event}${status ? `:${status}` : ""}`);

        if (status === "completed") {
          resolve();
        }
      }, reject);
    });

    const started = await notebook.start();
    expect(started).toMatchObject({ ok: true, status: 202 });
    await delay(50);

    const edited = await notebook.edit([
      {
        kind: "replace_cell",
        base_etag: "*",
        cell: { id: "a", code: "let x = 2\nshow two" },
      },
    ]);

    expect(edited).toMatchObject({
      ok: true,
      status: 200,
      data: { document: { version: 2 } },
    });
    const run = await notebook.run({ cells: [{ id: "a" }, { id: "b" }] });
    expect(run).toMatchObject({
      ok: true,
      status: 202,
      data: { state: { status: "queued" } },
    });
    await settled;
    events.close();
    expect(seen).toContain("run:completed");
    expect(seen).toContain("ready");
    expect(seen).toContain("run:queued");
    expect(seen.indexOf("ready")).toBeLessThan(seen.indexOf("run:queued"));

    const stale = await notebook.save({ ifMatch: '"0000000000000000"' });
    expect(stale).toMatchObject({ ok: false, status: 412 });
    const stopped = await notebook.stop();
    expect(stopped).toMatchObject({ ok: true, status: 202 });
  });
});
