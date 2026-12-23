import { describe, expect, it, onTestFinished } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import * as Host from "../src/Host.ts";
import * as Http from "../src/Http.ts";
import { Schemas } from "../src/Protocol.ts";
import { cell, project, projectId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const token = "secret-token";
const base = "http://127.0.0.1:2718/api/marimo/v1";
const loopback: Http.Connection = { remoteAddress: "127.0.0.1", localPort: 2718 };

/**
 * A host with one notebook whose operations are `permitted`, served in process for the
 * calling test, which disposes of it when it ends.
 */
function serve(permitted?: ReadonlyArray<string>) {
  const { backend } = MockBackend.make();
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* Host.Service;
      yield* service.addProject(project, { backend });
      yield* service.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("n1"),
        name: "Conference",
        operations: permitted,
        cells: [cell("a", "let x = 1")],
        appConfig: { "mori.links": { kept: true }, width: "medium" },
        backend,
      });
    }),
  );
  const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer()), { token });
  onTestFinished(() => app.dispose());
  return (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("host", "127.0.0.1:2718");
    headers.set("authorization", `Bearer ${token}`);
    return app.handler(new Request(`${base}${path}`, { ...init, headers }), loopback);
  };
}

const post = (body: unknown, key: string = crypto.randomUUID()) => ({
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": key },
  body: JSON.stringify(body),
});

const Document = Schema.Struct({
  etag: Schema.String,
  saved_etag: Schema.NullOr(Schema.String),
  app_config_etag: Schema.String,
  order_etag: Schema.String,
  app_config: Schema.Record(Schema.String, Schema.Json),
});
const Accepted = Schema.Struct({ document: Document });
const Stale = Schema.Struct({ status: Schema.Number, document: Document });
const Refused = Schema.Struct({ status: Schema.Number, detail: Schema.String });

const canvas = {
  version: 1,
  arrangement: "free",
  positions: { a: { x: 10, y: 20 }, "frame:bill": { x: 400, y: 0 } },
  frames: [{ id: "bill", title: "The bill", layout: { row: ["a"] } }],
};

/** Reads the notebook's document from a snapshot of its stream. */
async function documentOf(request: ReturnType<typeof serve>) {
  const response = await request("/notebooks/n1/events?kinds=document");
  const reader = response.body?.getReader();
  let text = "";
  while (!text.includes("event: ready")) {
    const chunk = await reader?.read();
    if (chunk === undefined || chunk.done) {
      break;
    }
    text += new TextDecoder().decode(chunk.value);
  }
  await reader?.cancel();
  const data = /event: document\ndata: (.*)\n/.exec(text)?.[1] ?? "{}";
  return Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ document: Document })),
  )(data).document;
}

describe("mori.notebook.configure", () => {
  it("stores the canvas in the app config and publishes the document", async () => {
    const request = serve();
    const before = await documentOf(request);
    const response = await request(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post({ base_etag: before.app_config_etag, set: { "mori.canvas": canvas } }),
    );
    expect(response.status).toBe(200);
    const accepted = Schema.decodeUnknownSync(Accepted)(await response.json());
    expect(accepted.document.app_config["mori.canvas"]).toEqual(canvas);
    expect(accepted.document.app_config.width).toBe("medium");
    expect(accepted.document.order_etag).toBe(before.order_etag);
    expect(accepted.document.etag).not.toBe(before.etag);
    expect((await documentOf(request)).app_config["mori.canvas"]).toEqual(canvas);
  });

  it("answers a stale app config etag with the document as it now is", async () => {
    const request = serve();
    const current = await documentOf(request);
    const response = await request(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post({ base_etag: "an-old-etag", set: { "mori.guide": "Keep costs in euros." } }),
    );
    const stale = Schema.decodeUnknownSync(Stale)(await response.json());
    expect(stale.status).toBe(412);
    expect(stale.document.app_config_etag).toBe(current.app_config_etag);

    const rebased = await request(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post({
        base_etag: stale.document.app_config_etag,
        set: { "mori.guide": "Keep costs in euros." },
      }),
    );
    expect(rebased.status).toBe(200);
  });

  it("removes a named key and leaves the others", async () => {
    const request = serve();
    const response = await request(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post({ base_etag: "*", remove: ["width"] }),
    );
    const accepted = Schema.decodeUnknownSync(Accepted)(await response.json());
    expect(accepted.document.app_config.width).toBeUndefined();
    expect(accepted.document.app_config["mori.links"]).toEqual({ kept: true });
  });

  it("keeps a key set to null", async () => {
    const request = serve();
    const response = await request(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post({ base_etag: "*", set: { width: null } }),
    );
    const accepted = Schema.decodeUnknownSync(Accepted)(await response.json());
    expect(accepted.document.app_config).toHaveProperty("width", null);
  });

  it.each([
    ["names no key to change", { base_etag: "*" }],
    [
      "sets and removes the same key",
      { base_etag: "*", set: { width: "full" }, remove: ["width"] },
    ],
  ])("refuses a request that %s", async (_name, body) => {
    const response = await serve()(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post(body),
    );
    expect(response.status).toBe(400);
  });

  it("refuses to remove a key the host owns", async () => {
    const request = serve();
    const response = await request(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post({ base_etag: "*", remove: ["mori.links"] }),
    );
    expect(response.status).toBe(403);
    expect((await documentOf(request)).app_config["mori.links"]).toEqual({
      kept: true,
    });
  });

  it("refuses an invalid canvas and keys the host owns", async () => {
    const request = serve();
    const invalid = await request(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post({
        base_etag: "*",
        set: {
          "mori.canvas": {
            ...canvas,
            frames: [canvas.frames[0], canvas.frames[0]],
          },
        },
      }),
    );
    expect(Schema.decodeUnknownSync(Refused)(await invalid.json()).status).toBe(400);

    const owned = await request(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post({ base_etag: "*", set: { "mori.links": {} } }),
    );
    expect(Schema.decodeUnknownSync(Refused)(await owned.json()).status).toBe(403);
    expect((await documentOf(request)).app_config["mori.links"]).toEqual({
      kept: true,
    });
  });

  it("answers a retry with the first outcome", async () => {
    const request = serve();
    const key = crypto.randomUUID();
    const body = { base_etag: "*", set: { "mori.guide": "Name new cells." } };
    const first = Schema.decodeUnknownSync(Accepted)(
      await (
        await request(
          "/extensions/mori.notebook/notebooks/n1/app-config",
          post(body, key),
        )
      ).json(),
    );
    const again = Schema.decodeUnknownSync(Accepted)(
      await (
        await request(
          "/extensions/mori.notebook/notebooks/n1/app-config",
          post(body, key),
        )
      ).json(),
    );
    expect(again.document.etag).toBe(first.document.etag);
  });
});

describe("a notebook that does not permit mori.notebook.configure", () => {
  it("refuses the change", async () => {
    const request = serve(["notebook.edit"]);
    const response = await request(
      "/extensions/mori.notebook/notebooks/n1/app-config",
      post({ base_etag: "*", set: { "mori.canvas": canvas } }),
    );
    expect(response.status).toBe(403);
  });
});
