/**
 * Render requests from the gateway's endpoint to the page that draws them, over a served
 * host: a picture shows the notebook as the host held it once the request arrived, a
 * caller that disconnects stops its render, and callers that wait for the same picture
 * don't stop each other's.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Edit from "@mori/clients/Edit";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Observed from "@mori/core/testing/Observed";
import * as Gateway from "@mori/gateway/Gateway";
import * as Cache from "@mori/render/Cache";
import * as Endpoint from "@mori/render/Endpoint";
import * as Raster from "@mori/render/Raster";
import * as Render from "@mori/render/Render";
import { Deferred, Effect, Exit, Layer, Queue, Result, Schema, Scope } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) {
    await step();
  }
});

/**
 * A host with one notebook, `id`, whose cell shows text, which only a browser draws, and
 * how to add another notebook to it.
 */
const host = (id = "n1") => {
  const mock = MockBackend.make();
  const projectId = Protocol.Schemas.ProjectId.make("p1");
  const ready = Promise.withResolvers<Host.Interface>();
  const register = (service: Host.Interface, notebook: string, name: string) =>
    service.registerNotebook({
      projectId,
      id: Protocol.Schemas.NotebookId.make(notebook),
      name,
      cells: [
        {
          id: Protocol.Schemas.CellId.make("notes"),
          code: "show hi",
          name: "notes",
        },
      ],
      backend: mock.backend,
    });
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
      yield* register(service, id, "Orders");
      ready.resolve(service);
    }),
  );
  return {
    layer: Layer.provideMerge(seeded, Host.layer()),
    add: async (notebook: string, name: string) => {
      await Effect.runPromise(register(await ready.promise, notebook, name));
    },
  };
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
async function serve(stateDir?: string) {
  const observed = Observed.make();
  const scope = await Effect.runPromise(Scope.make());
  cleanup.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  return Effect.runPromise(
    Effect.gen(function* () {
      const running = yield* Scope.fork(scope);
      const lab = host();
      const served = yield* serveHost({
        host: lab.layer,
        port: 0,
        discovery: stateDir !== undefined,
        stateDir,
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
        discover: stateDir !== undefined,
        stateDir,
        hosts:
          stateDir === undefined
            ? [{ id: "lab", name: "Lab", url: served.api, token: served.token }]
            : [],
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
      const id =
        stateDir === undefined
          ? "lab"
          : yield* Effect.promise(async () => {
              const response = await fetch(`${gateway.origin}/api/hosts`, {
                headers: { authorization: `Bearer ${session}` },
              });
              return decodeHosts(await response.json())[0]?.id ?? "none";
            });
      return {
        host: served,
        /** Stops the host the gateway reaches. */
        stop: () => Effect.runPromise(Scope.close(running, Exit.void)),
        /** Serves another host in its place, whose notebook has another id. */
        restart: () =>
          Effect.runPromise(
            serveHost({
              host: host("n2").layer,
              port: Number(new URL(served.api).port),
              token: served.token,
              discovery: false,
            }).pipe(Scope.provide(scope)),
          ),
        /** Adds a notebook named `name` to the host. */
        add: (name: string) => lab.add("n9", name),
        /** What the browser did next. */
        next: () => Effect.runPromise(Queue.take(pages)),
        seen: () => Effect.runPromise(Queue.size(pages)),
        draw: () => Effect.runPromise(Deferred.succeed(gate, undefined)),
        crash: (error: Error) => Effect.runPromise(Deferred.die(gate, error)),
        logged: observed.logged,
        render: (
          signal?: AbortSignal,
          format: "png" | "html" = "png",
          notebook = "Orders",
        ) =>
          fetch(`${gateway.origin}/api/hosts/${id}/render`, {
            method: "POST",
            headers: { authorization: `Bearer ${session}`, origin: gateway.origin },
            body: JSON.stringify({
              notebook,
              show: { kind: "cell", cell: "notes", format },
            }),
            signal: signal ?? null,
          }),
      };
    }).pipe(Scope.provide(scope)),
  );
}

const decodeHosts = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ id: Schema.String })),
);

const decodeLabel = Schema.decodeUnknownSync(
  Schema.Struct({
    render: Schema.Struct({ target: Schema.Struct({ label: Schema.String }) }),
  }),
);

describe("a render request", () => {
  it("draws the notebook as an edit the host confirmed left it", async () => {
    const served = await serve();
    const session = new Session.NotebookSession(
      Session.connect({ url: served.host.api, token: served.host.token }).notebook(
        "n1",
      ),
    );
    cleanup.push(async () => session.close());
    await session.ready;
    const drawn: Array<string> = [];
    const names = Array.from({ length: 8 }, (_, index) => `edit_${index}`);
    await served.render(undefined, "html");

    for (const name of names) {
      const planned = Result.getOrThrow(
        Edit.plan(session.state, Edit.read(session.state), [
          { kind: "replace_cell", cell: { id: "notes", name, code: `show ${name}` } },
        ]),
      );
      const edited = await session.client.edit(planned.changes);
      expect(edited.ok).toBe(true);
      const response = await served.render(undefined, "html");
      drawn.push(decodeLabel(await response.json()).render.target.label);
      await session.waitFor((state) => state.cells.get("notes")?.name === name);
    }
    expect(drawn).toEqual(names);
  }, 30_000);

  it("draws a notebook made after a render that did not find it", async () => {
    const served = await serve();
    const render = async () =>
      (await served.render(undefined, "html", "later.md")).status;
    expect(await render()).toBe(404);

    await served.add("later.md");
    expect(await render()).toBe(200);
  }, 30_000);

  it("sends a stopped host's token to nobody who listens at its address next", async () => {
    const stateDir = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-state-"),
    );
    cleanup.push(() => NodeFs.rm(stateDir, { recursive: true, force: true }));
    const served = await serve(stateDir);
    expect((await served.render(undefined, "html")).status).toBe(200);

    await served.stop();
    const received: Array<string | undefined> = [];
    const squatter = NodeHttp.createServer((request, response) => {
      received.push(request.headers.authorization);
      response.writeHead(503).end();
    });
    cleanup.push(
      () =>
        new Promise((resolve) => {
          squatter.closeAllConnections();
          squatter.close(() => resolve());
        }),
    );
    await new Promise<void>((resolve) => {
      squatter.listen(served.host.port, "127.0.0.1", () => resolve());
    });
    // A stream that still followed the host would connect again within this time.
    await new Promise((resolve) => {
      setTimeout(resolve, 1500);
    });
    expect((await served.render(undefined, "html")).status).toBe(404);
    expect(received).toEqual([]);
  }, 30_000);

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
    const refused = await render();
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({
      problem: { title: "The host does not answer" },
    });

    await served.restart();
    expect((await render()).status).toBe(200);
  }, 60_000);
});
