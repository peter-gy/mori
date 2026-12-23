/**
 * The etags an agent read, against a host that loses them: a notebook stream the host
 * cannot resume sends `reset`, and an edit that relied on an earlier read then asks for
 * a fresh one.
 */
import * as NodeHttp from "node:http";
import { afterEach, expect, it } from "@effect/vitest";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { Effect, Layer, Schema, Stream } from "effect";
import * as Handlers from "../src/Handlers.ts";
import * as Hosts from "../src/Hosts.ts";
import * as Local from "../src/Local.ts";
import * as Reads from "../src/Reads.ts";
import * as Tools from "../src/Tools.ts";

const token = "reads";
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) {
    await step();
  }
});

/**
 * Serves one notebook from a host that keeps no replay history, so a stream that
 * reconnects with its cursor receives `reset` and a fresh snapshot.
 */
async function serve() {
  const backend = MockBackend.make().backend;
  const project: Protocol.Project = {
    id: Protocol.Schemas.ProjectId.make("p1"),
    name: "Scratch",
    root: null,
    status: "indexed",
    message: null,
    operations: [],
  };
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      yield* host.addProject(project, { backend });
      yield* host.registerNotebook({
        projectId: project.id,
        id: Protocol.Schemas.NotebookId.make("n1"),
        name: "Prices",
        cells: [
          { id: Protocol.Schemas.CellId.make("price"), code: "let price = 1" },
          { id: Protocol.Schemas.CellId.make("tax"), code: "let tax = 2" },
        ],
        backend,
      });
    }),
  );
  const app = Http.toWebHandler(
    Layer.provideMerge(seeded, Host.layer({ history: 0 })),
    { token },
  );
  const server = NodeHttp.createServer(Http.nodeListener(app));
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a TCP listener");
  }
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(resolve);
    });
    await app.dispose();
  });
  return {
    url: `http://127.0.0.1:${address.port}${Protocol.basePath}`,
    drop: () => server.closeAllConnections(),
  };
}

const Failed = Schema.Struct({ next: Schema.String });

it("asks for a fresh read once the agent's own notebook stream resets", async () => {
  const served = await serve();
  const target = { host: "direct", notebook: "n1" };

  await Effect.runPromise(
    Effect.gen(function* () {
      const toolkit = yield* Tools.toolkit;
      const hosts = yield* Hosts.Service;
      yield* toolkit
        .handle("notebook_read", { ...target, view: { kind: "cells" } })
        .pipe(Effect.flatMap(Stream.runLast));
      const opened = yield* hosts.open(target);
      const reset = new Promise<void>((resolve) => {
        opened.session.subscribe((_state, event) => {
          if (event?.event === "reset") {
            resolve();
          }
        });
      });
      served.drop();
      yield* Effect.promise(() => reset);
      yield* Effect.promise(() =>
        opened.session.waitFor((state) => state.phase === "live"),
      );

      const edited = yield* toolkit
        .handle("notebook_edit", {
          ...target,
          edit: { kind: "cells", changes: [{ kind: "delete_cell", id: "tax" }] },
        })
        .pipe(Effect.flatMap(Stream.runLast));
      const result = edited._tag === "Some" ? edited.value.encodedResult : null;
      expect(edited._tag === "Some" && edited.value.isFailure).toBe(true);
      expect(Schema.decodeUnknownSync(Failed)(result).next).toContain("notebook_read");
    }).pipe(
      Effect.provide(
        Handlers.layer.pipe(
          Layer.provideMerge(Reads.memory),
          Layer.provideMerge(Local.layer({ url: served.url, token, name: "reader" })),
        ),
      ),
      Effect.scoped,
    ),
  );
}, 30_000);
