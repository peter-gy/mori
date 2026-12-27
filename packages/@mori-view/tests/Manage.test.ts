/** Copies of documents through a host, which has them in memory. */
import { assert, describe, it, onTestFinished } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import { Schemas } from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Layer, Schema } from "effect";
import { TestQuery } from "effect/ui/testing";
import * as Clients from "../src/Clients.ts";
import * as Gateway from "../src/Gateway.ts";
import * as Manage from "../src/Manage.ts";

const projectId = Schemas.ProjectId.make("p1");
const settings = {
  title: "Trips",
  [Canvas.key]: Schema.decodeUnknownSync(Schema.Json)({
    ...Canvas.empty,
    positions: { c1: { x: 40, y: 80 } },
  }),
};

/** A host with one document that has app settings, and what copying it needs. */
const setup = (operations: ReadonlyArray<string>) => {
  const { backend } = MockBackend.make();
  const app = Http.toWebHandler(
    Layer.provideMerge(
      Layer.effectDiscard(
        Effect.gen(function* () {
          const host = yield* Host.Service;

          yield* host.addProject(
            {
              id: projectId,
              name: "Trips",
              root: null,
              status: "indexed",
              message: null,
              operations: ["notebook.create"],
            },
            { backend },
          );
          yield* host.registerNotebook({
            projectId,
            id: Schemas.NotebookId.make("n1"),
            name: "Trips",
            operations,
            cells: [{ id: Schemas.CellId.make("c1"), code: "1" }],
            // The host's own note about this document, which a copy goes without.
            appConfig: { ...settings, "mori.noted": { by: "host" } },
            backend,
          });
        }),
      ),
      Host.layer(),
    ),
    { token: "secret" },
  );

  onTestFinished(() => app.dispose());
  const fetch: typeof globalThis.fetch = (input, init) => {
    const { pathname, search } = new URL(
      typeof input === "object" && "url" in input ? input.url : input,
    );
    const path = pathname.replace("/api/hosts/h/marimo", "/api/marimo/v1");
    const request = new Request(new URL(path + search, "http://127.0.0.1:2718"), init);

    request.headers.set("host", "127.0.0.1:2718");
    request.headers.set("authorization", "Bearer secret");

    return app.handler(request, { remoteAddress: "127.0.0.1", localPort: 2718 });
  };
  const gateway = Gateway.layer({ origin: "http://127.0.0.1:2780", fetch });
  const client = Effect.map(Gateway.Service, (service) => Clients.of(service, "h"));

  return {
    copy: Manage.ManageNotebook.make({
      host: "h",
      action: Manage.NotebookAction.Duplicate({
        notebook: "n1",
        location: { project: "p1", name: "Copy" },
      }),
    }).effect,
    /** The names in the catalog. */
    names: Effect.flatMap(client, (host) =>
      Effect.promise(async () => {
        const catalog = new Session.HostSession(host);
        const { notebooks } = await catalog.waitFor((state) => state.phase === "live");

        catalog.close();

        return [...notebooks.values()].map(({ name }) => name);
      }),
    ),
    settingsOf: (id: string) =>
      Effect.flatMap(client, (host) =>
        Effect.promise(async () => {
          const session = new Session.NotebookSession(host.notebook(id));
          const { document } = await session.ready;

          session.close();

          return document?.app_config;
        }),
      ),
    layer: Layer.mergeAll(
      Manage.ManageNotebook.layer.pipe(Layer.provide(gateway)),
      gateway,
      TestQuery.layer(),
    ),
  };
};

const editing = ["notebook.edit", "notebook.save"];

describe("ManageNotebook", () => {
  it.live("copies a document with its canvas and its other app settings", () => {
    const { copy, settingsOf, layer } = setup([...editing, "mori.notebook.configure"]);

    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* settingsOf(yield* copy), settings);
    }).pipe(Effect.provide(layer));
  });

  it.live("makes no document where a host lets nobody write app settings", () => {
    const { copy, names, layer } = setup(editing);

    return Effect.gen(function* () {
      const error = yield* Effect.flip(copy);

      assert.match(error.message, /app settings/);
      assert.deepStrictEqual(yield* names, ["Trips"]);
    }).pipe(Effect.provide(layer));
  });
});
