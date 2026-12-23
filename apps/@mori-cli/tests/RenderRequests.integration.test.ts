/**
 * Render requests from the gateway's endpoint to the page that draws them, over a served
 * host: a caller that disconnects stops its render, and callers that wait for the same
 * picture don't stop each other's.
 */
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Observed from "@mori/core/testing/Observed";
import * as Gateway from "@mori/gateway/Gateway";
import * as Cache from "@mori/render/Cache";
import * as Endpoint from "@mori/render/Endpoint";
import * as Raster from "@mori/render/Raster";
import * as Render from "@mori/render/Render";
import { Deferred, Effect, Exit, Layer, Queue, Schema, Scope } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) {
    await step();
  }
});

/** A host with one notebook, `id`, whose cell shows text, which only a browser draws. */
const host = (id = "n1") => {
  const mock = MockBackend.make();
  const projectId = Protocol.Schemas.ProjectId.make("p1");
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* Host.Service;
      yield* service.addProject(
        {
          id: projectId,
          name: "Scratch",
          root: null,
          status: "indexed",
          message: null,
          operations: [],
        },
        { backend: mock.backend },
      );
      yield* service.registerNotebook({
        projectId,
        id: Protocol.Schemas.NotebookId.make(id),
        name: "Orders",
        cells: [
          {
            id: Protocol.Schemas.CellId.make("notes"),
            code: "show hi",
            name: "notes",
          },
        ],
        backend: mock.backend,
      });
    }),
  );
  return Layer.provideMerge(seeded, Host.layer());
};

const image: Raster.Image = {
  png: new Uint8Array([1, 2, 3]),
  width: 1,
  height: 1,
  scale: 1,
  clipped: false,
  next: null,
  total: 1,
  missing: [],
};

/**
 * Serves a gateway whose browser reports each page it starts and stops, and draws once
 * the test lets it.
 */
async function serve() {
  const observed = Observed.make();
  const scope = await Effect.runPromise(Scope.make());
  cleanup.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  return Effect.runPromise(
    Effect.gen(function* () {
      const running = yield* Scope.fork(scope);
      const served = yield* serveHost({
        host: host(),
        port: 0,
        discovery: false,
      }).pipe(Scope.provide(running));
      const pages = yield* Queue.unbounded<"started" | "stopped">();
      const gate = yield* Deferred.make<void>();
      const renderer = yield* Layer.build(
        Render.layer.pipe(
          Layer.provide([
            Layer.effect(
              Raster.Service,
              Raster.make({
                page: () =>
                  Queue.offer(pages, "started").pipe(
                    Effect.andThen(Deferred.await(gate)),
                    Effect.as(image),
                    Effect.onInterrupt(() => Queue.offer(pages, "stopped")),
                  ),
                build: Effect.succeed("test"),
              }),
            ),
            Cache.layerMemory,
          ]),
        ),
      );
      const gateway = yield* Gateway.serve({
        web: null,
        port: 0,
        discover: false,
        hosts: [{ id: "lab", name: "Lab", url: served.api, token: served.token }],
        render: yield* Endpoint.make.pipe(Effect.provide(renderer), observed.provide),
      });
      const session = yield* Effect.promise(async () => {
        const response = await fetch(`${gateway.origin}/api/session`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${gateway.launchKey}`,
            origin: gateway.origin,
          },
        });
        return Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
          await response.json(),
        ).token;
      });
      return {
        /** Stops the host the gateway reaches. */
        stop: () => Effect.runPromise(Scope.close(running, Exit.void)),
        /** Serves another host in its place, whose notebook has another id. */
        restart: () =>
          Effect.runPromise(
            serveHost({
              host: host("n2"),
              port: Number(new URL(served.api).port),
              token: served.token,
              discovery: false,
            }).pipe(Scope.provide(scope)),
          ),
        /** What the browser did next. */
        next: () => Effect.runPromise(Queue.take(pages)),
        seen: () => Effect.runPromise(Queue.size(pages)),
        draw: () => Effect.runPromise(Deferred.succeed(gate, undefined)),
        crash: (error: Error) => Effect.runPromise(Deferred.die(gate, error)),
        logged: observed.logged,
        render: (signal?: AbortSignal, format: "png" | "html" = "png") =>
          fetch(`${gateway.origin}/api/hosts/lab/render`, {
            method: "POST",
            headers: { authorization: `Bearer ${session}`, origin: gateway.origin },
            body: JSON.stringify({
              notebook: "Orders",
              show: { kind: "cell", cell: "notes", format },
            }),
            signal: signal ?? null,
          }),
      };
    }).pipe(Scope.provide(scope)),
  );
}

describe("a render request", () => {
  it("logs why a render died and answers without the stack", async () => {
    const served = await serve();
    const response = served.render();
    expect(await served.next()).toBe("started");
    await served.crash(new Error("The page is gone"));

    const answer = await response;
    expect(answer.status).toBe(500);
    const text = await answer.text();
    expect(text).toContain("The page is gone");
    expect(text).not.toContain("    at ");
    expect(served.logged("mori.render.failed")[0]?.cause).toContain("    at ");
  }, 30_000);

  it("stops drawing when its only caller disconnects", async () => {
    const served = await serve();
    const caller = new AbortController();
    const response = served.render(caller.signal);
    expect(await served.next()).toBe("started");
    caller.abort();
    await expect(response).rejects.toThrow();
    expect(await served.next()).toBe("stopped");
  });

  it("keeps drawing for the caller that stays", async () => {
    const served = await serve();
    const caller = new AbortController();
    const leaving = served.render(caller.signal);
    expect(await served.next()).toBe("started");
    const staying = served.render();
    // The second request joins the page under way, which takes a round trip or two.
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    caller.abort();
    await expect(leaving).rejects.toThrow();
    await served.draw();
    const response = await staying;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      render: { renderer: "chromium", partial: false },
    });
    // One page drew the picture for both.
    expect(await served.seen()).toBe(0);
  });

  it("draws nothing of a host that stopped, and draws again once one is back", async () => {
    const served = await serve();
    const render = () => served.render(undefined, "html");

    expect((await render()).status).toBe(200);
    await served.stop();
    // The gateway learns that the stream ended a moment after the host does.
    await expect
      .poll(async () => (await render()).status, { timeout: 10_000, interval: 50 })
      .toBe(503);
    const refused = await render();
    expect(await refused.json()).toMatchObject({
      problem: { title: "The host does not answer" },
    });

    await served.restart();
    expect((await render()).status).toBe(200);
  }, 60_000);
});
