import { setTimeout as delay } from "node:timers/promises";
import * as NodeHttp from "node:http";
import { describe, expect, it, onTestFinished } from "@effect/vitest";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Http from "../src/Http.ts";
import { Problems, Schemas } from "../src/Protocol.ts";
import { cell, project, projectId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";
import { until } from "./Served.ts";

const token = "secret-token";
const port = 2718;
const base = `http://127.0.0.1:${port}/api/marimo/v1`;
const loopback: Http.Connection = { remoteAddress: "127.0.0.1", localPort: port };

/** A host with one notebook, served in process. */
function serve(
  options: Partial<Http.Options> = {},
  host: Host.Options = {},
  permitted?: ReadonlyArray<string>,
  backend: Backend.Make = MockBackend.make().backend,
) {
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* Host.Service;
      yield* service.addProject(project, { backend });
      yield* service.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("n1"),
        name: "Revenue",
        operations: permitted,
        cells: [cell("a", "let x = 1")],
        backend,
      });
    }),
  );

  const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer(host)), {
    token,
    pingInterval: "50 millis",
    ...options,
  });

  onTestFinished(() => app.dispose());

  return (
    path: string,
    init: RequestInit & { readonly connection?: Http.Connection } = {},
  ) => {
    const headers = new Headers(init.headers);

    if (!headers.has("host")) {
      headers.set("host", `127.0.0.1:${port}`);
    }

    if (!headers.has("authorization")) {
      headers.set("authorization", `Bearer ${token}`);
    }

    if (headers.get("authorization") === "") {
      headers.delete("authorization");
    }

    return app.handler(
      new Request(`${base}${path}`, { ...init, headers }),
      init.connection ?? loopback,
    );
  };
}

const json = (body: unknown, key: string = crypto.randomUUID()) => ({
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": key },
  body: JSON.stringify(body),
});

async function problem(response: Response) {
  expect(response.headers.get("content-type")).toContain("application/problem+json");

  return Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(
    await response.json(),
  );
}

/** Reads a server-sent event body until `marker` appears, then closes it. */
async function readUntil(response: Response, marker: string) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";

  while (!text.includes(marker)) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }
    text += decoder.decode(value);
  }

  await reader.cancel();

  return text;
}

describe("value read authority", () => {
  it("checks the host operation before inspecting the requested revision", async () => {
    const absent = serve(
      {},
      { operations: Host.operations.filter((op) => op !== "mori.value.read") },
    );
    const response = await absent("/extensions/mori.value/notebooks/n1/value");
    expect(response.status).toBe(501);
  });
  it("checks notebook permission before disclosing a binding or validating the query", async () => {
    const forbidden = serve();
    const response = await forbidden("/extensions/mori.value/notebooks/n1/value");
    expect(response.status).toBe(403);
    expect(await problem(response)).not.toHaveProperty("variable");
  });
});

describe("percent-encoded paths", () => {
  // The host offers these to notebooks, and `n1` permits none of them.
  const reads: ReadonlyArray<readonly [string, string, RequestInit]> = [
    ["mori.value.read", "/value?name=x&execution_id=e1&update=0", {}],
    ["mori.output.read", "/outputs/o1/text?revision=r1", {}],
    [
      "mori.relation.query",
      "/executions/e1/query",
      json({ revision: "r1", query: { kind: "page", offset: 0, limit: 1 } }),
    ],
    [
      "mori.relation.export",
      "/executions/e1/export",
      json({ revision: "r1", format: "parquet", selection: {} }),
    ],
  ];

  it.each(reads)("checks %s for the notebook an encoded id names", async (...read) => {
    const [operation, path, init] = read;
    const request = serve({}, {}, ["notebook.edit"]);
    const extension = operation.split(".").slice(0, 2).join(".");
    const at = (id: string) =>
      request(`/extensions/${extension}/notebooks/${id}${path}`, init);

    expect((await at("n1")).status).toBe(403);
    expect((await at("%6E1")).status).toBe(403);
    expect((await at("%6e%31")).status).toBe(403);
    // Only one decoding applies, so this names the notebook `%6E1`, which is not here.
    expect((await at("%256E1")).status).not.toBe(403);
  });

  it("answers an encoded id as the plain one when the notebook permits the operation", async () => {
    const request = serve();
    const edited = await request("/notebooks/%6E1/edits", json({ changes: [] }));

    expect(edited.status).toBe(200);
  });

  it("answers 404 for an escape that decodes to nothing", async () => {
    const request = serve();

    for (const id of ["%", "%zz", "%ff", "n1%"]) {
      const response = await request(`/notebooks/${id}/edits`, json({ changes: [] }));

      expect(response.status, id).toBe(404);
      expect(await problem(response)).toMatchObject({
        type: "urn:marimo:problem:not-found",
      });
    }
  });
});

function withBindings(
  applyValue: (
    value: unknown,
  ) => Effect.Effect<void, Problems.InvalidRequestProblem> = () => Effect.void,
) {
  const calls: Array<readonly [string, unknown]> = [];
  const request = serve({}, {}, undefined, ({ report }) =>
    Effect.succeed({
      prepare: () => Effect.void,
      start: (runtimeId) =>
        report(
          Backend.Event.Running({
            runtimeId,
            bindings: [
              {
                id: "gain",
                control: { kind: "number", min: -0.1, max: 1, step: 0.1 },
                value: 0,
              },
              { id: "label", control: { kind: "text" }, value: "original" },
              { id: "enabled", control: { kind: "boolean" }, value: true },
              { id: "data", control: { kind: "json" }, value: {} },
            ],
          }),
        ),
      commitBinding: (id, value) =>
        Effect.andThen(
          applyValue(value),
          Effect.sync(() => {
            calls.push([id, value]);
          }),
        ),
      stop: (runtimeId) => report(Backend.Event.Stopped({ runtimeId })),
      runCells: () => Effect.void,
      cancel: () => Effect.void,
      interrupt: Effect.void,
      replyInput: () => Effect.void,
      forget: () => Effect.void,
    }),
  );
  return { request, calls };
}

describe("runtime binding commits", () => {
  const endpoint = "/extensions/mori.binding/notebooks/n1/bindings/gain/commit";
  const snapshotPath = "/notebooks/n1/events?kinds=mori.binding";
  it("checks operation and notebook permission before decoding a write", async () => {
    const absent = serve(
      {},
      { operations: Host.operations.filter((op) => op !== "mori.binding.commit") },
    );
    const forbidden = serve();
    expect((await absent(endpoint, { method: "POST" })).status).toBe(501);
    expect((await forbidden(endpoint, { method: "POST" })).status).toBe(403);
  });

  it("preserves typed inputs and compares structured values by content", async () => {
    const typed = withBindings();
    const started = await typed.request("/notebooks/n1/runtime", {
      ...json({}),
      method: "PUT",
    });
    const runtime = Schema.decodeUnknownSync(Schemas.Runtime)(await started.json());
    await readUntil(await typed.request(snapshotPath), "event: mori.binding");
    const write = (id: string, value: unknown, revision = 0) =>
      typed.request(
        `/extensions/mori.binding/notebooks/n1/bindings/${id}/commit`,
        json({ runtime_id: runtime.id, revision, value }),
      );
    expect((await write("enabled", "false")).status).toBe(400);
    expect((await write("label", 9)).status).toBe(400);
    expect(await (await write("enabled", false)).json()).toMatchObject({
      revision: 1,
      value: false,
    });
    expect(await (await write("label", "")).json()).toMatchObject({
      revision: 1,
      value: "",
    });
    expect(await (await write("data", { a: 0, b: [true, null] })).json()).toMatchObject(
      { revision: 1 },
    );
    expect(
      await (await write("data", { b: [true, null], a: 0 }, 1)).json(),
    ).toMatchObject({ revision: 1 });
    expect(typed.calls).toEqual([
      ["enabled", false],
      ["label", ""],
      ["data", { a: 0, b: [true, null] }],
    ]);
  });

  it("keeps a refused binding editable and retires an engine whose write outcome is unknown", async () => {
    const refusing = withBindings((value) =>
      value === false
        ? Effect.fail(
            new Problems.InvalidRequestProblem({ detail: "Cannot pause this scene" }),
          )
        : Effect.die("Lost contact with engine"),
    );
    const response = await refusing.request("/notebooks/n1/runtime", {
      ...json({}),
      method: "PUT",
    });
    const runtime = Schema.decodeUnknownSync(Schemas.Runtime)(await response.json());
    await readUntil(await refusing.request(snapshotPath), "event: mori.binding");
    const commit = (id: string, value: unknown) =>
      refusing.request(
        `/extensions/mori.binding/notebooks/n1/bindings/${id}/commit`,
        json({ runtime_id: runtime.id, revision: 0, value }),
      );
    expect((await commit("enabled", false)).status).toBe(400);
    expect(await (await commit("enabled", true)).json()).toMatchObject({
      revision: 0,
      value: true,
    });
    expect((await commit("label", "changed")).status).toBe(500);
    expect((await commit("enabled", false)).status).toBe(409);
    expect(
      await readUntil(await refusing.request(snapshotPath), "event: ready"),
    ).not.toContain("event: mori.binding");
  });

  it("publishes the accepted engine value, rejects stale editors, and replays the original receipt", async () => {
    const { request, calls } = withBindings();
    const started = await request("/notebooks/n1/runtime", {
      ...json({}),
      method: "PUT",
    });
    expect(started.status).toBe(202);
    const runtime = Schema.decodeUnknownSync(Schemas.Runtime)(await started.json());
    await readUntil(await request(snapshotPath), "event: mori.binding");
    const body = { runtime_id: runtime.id, revision: 0, value: 0.3 };
    for (const value of [0.35, -0.2, 1.1, "0.3"]) {
      expect((await request(endpoint, json({ ...body, value }))).status).toBe(400);
    }
    const receipt = json(body);
    const accepted = await request(endpoint, receipt);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({
      id: "gain",
      value: 0.3,
      revision: 1,
      runtime_id: runtime.id,
    });
    const stale = await request(endpoint, json(body));
    expect(stale.status).toBe(412);
    expect(await problem(stale)).toMatchObject({
      binding: { id: "gain", revision: 1 },
    });
    const next = await request(endpoint, json({ ...body, revision: 1, value: 0.9 }));
    expect(await next.json()).toMatchObject({ revision: 2, value: 0.9 });
    const replay = await request(endpoint, receipt);
    expect(await replay.json()).toMatchObject({ revision: 1, value: 0.3 });
    expect(calls).toEqual([
      ["gain", 0.3],
      ["gain", 0.9],
    ]);
    const snapshot = await readUntil(await request(snapshotPath), "event: ready");
    expect(snapshot).toContain('"value":0.9');
    expect(snapshot).toContain('"revision":2');
  });
});

describe("access", () => {
  it("refuses a missing or wrong token, and cookies, with a bearer challenge", async () => {
    const request = serve();
    for (const headers of [
      { authorization: "" },
      { authorization: "Bearer wrong" },
      { authorization: "", cookie: `token=${token}` },
      { authorization: `Basic ${token}` },
    ]) {
      const response = await request("/events", { headers });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(await problem(response)).toMatchObject({
        type: "urn:marimo:problem:unauthorized",
      });
    }
  });

  it("accepts the bearer scheme in any case", async () => {
    const request = serve();
    const response = await request("/events", {
      headers: { authorization: `bEaReR ${token}` },
    });

    expect(response.status).toBe(200);
    await response.body?.cancel();
  });

  it("refuses peers off this machine and names other than its own address", async () => {
    const request = serve();
    for (const init of [
      { connection: { remoteAddress: "10.0.0.5", localPort: port } },
      { connection: {} },
      { headers: { host: "evil.example" } },
      { headers: { host: `evil.example:${port}` } },
      { headers: { host: "127.0.0.1:9999" } },
    ]) {
      const response = await request("/events", init);
      expect(response.status).toBe(403);
      expect(await problem(response)).toMatchObject({
        type: "urn:marimo:problem:forbidden",
      });
    }

    for (const host of [`localhost:${port}`, `[::1]:${port}`]) {
      const response = await request("/events", {
        headers: { host },
        connection: { remoteAddress: "::1", localPort: port },
      });

      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
  });

  it("sends no CORS headers by default", async () => {
    const request = serve();
    const preflight = await request("/events", {
      method: "OPTIONS",
      headers: {
        origin: "https://example.invalid",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });

    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();

    const events = await request("/events", {
      headers: { origin: "https://example.invalid" },
    });

    expect(events.headers.get("access-control-allow-origin")).toBeNull();
    expect(await readUntil(events, "event: ready")).toContain("event: host");
  });
});

describe("cors", () => {
  it("answers preflights from an allowed origin before authentication", async () => {
    const request = serve({ origins: ["https://app.example"] });
    const preflight = await request("/notebooks/n1/edits", {
      method: "OPTIONS",
      headers: {
        authorization: "",
        origin: "https://app.example",
        "access-control-request-method": "POST",
        "access-control-request-headers":
          "authorization, content-type, idempotency-key",
      },
    });

    expect(preflight.status).toBe(204);
    expect(Object.fromEntries(preflight.headers)).toMatchObject({
      "access-control-allow-origin": "https://app.example",
      "access-control-allow-methods": "POST",
      "access-control-allow-headers": "authorization, content-type, idempotency-key",
    });
  });

  it("echoes only the exact allowed origin", async () => {
    const request = serve({ origins: ["https://app.example"] });
    const allowed = await request("/notebooks/n1/edits", json({ changes: [] }));
    expect(allowed.headers.get("access-control-allow-origin")).toBeNull();

    const response = await request("/notebooks/n1/edits", {
      ...json({ changes: [] }),
      headers: { ...json({}).headers, origin: "https://app.example" },
    });

    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://app.example",
    );

    const other = await request("/notebooks/n1/edits", {
      ...json({ changes: [] }),
      headers: { ...json({}).headers, origin: "https://app.example.evil" },
    });

    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("routing", () => {
  it("answers an unknown route with a not-found problem", async () => {
    const request = serve(
      {},
      { operations: Host.operations.filter((op) => op !== "runtime.execute") },
    );
    const response = await request("/conformance-missing-route");
    expect(response.status).toBe(404);
    expect(await problem(response)).toMatchObject({
      type: "urn:marimo:problem:not-found",
      status: 404,
    });
  });

  it("answers another method with method-not-allowed and the methods it accepts", async () => {
    const request = serve(
      {},
      { operations: Host.operations.filter((op) => op !== "runtime.execute") },
    );
    const response = await request("/notebooks/n1/runtime", { method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("DELETE, PUT");
    expect(await problem(response)).toMatchObject({
      type: "urn:marimo:problem:method-not-allowed",
    });
  });

  it("refuses HEAD on a stream without attaching to the notebook", async () => {
    const request = serve(
      {},
      { operations: Host.operations.filter((op) => op !== "runtime.execute") },
    );
    const head = await request("/notebooks/n1/events", { method: "HEAD" });
    expect(head.status).toBe(405);
    expect(head.headers.get("allow")).toBe("GET");

    const catalog = await readUntil(
      await request("/events?kinds=attachment"),
      "event: ready",
    );

    expect(catalog).not.toContain("event: attachment");
  });

  it.each([
    ["notebook.create", "POST", ""],
    ["notebook.delete", "DELETE", "/n1"],
    ["notebook.edit", "POST", "/n1/edits"],
    ["notebook.emit", "POST", "/n1/emit"],
    ["notebook.save", "POST", "/n1/save"],
    ["runtime.start", "PUT", "/n1/runtime"],
    ["runtime.stop", "DELETE", "/n1/runtime"],
    ["runtime.run", "POST", "/n1/runtime/runs"],
    ["runtime.execute", "POST", "/n1/runtime/execute"],
  ])(
    "answers %s unsupported before decoding the request when the host leaves it out",
    async (operation, method, path) => {
      const request = serve(
        {},
        { operations: Host.operations.filter((op) => op !== operation) },
      );
      const response = await request(`/notebooks${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: "{",
      });

      expect(response.status).toBe(501);
      expect(await problem(response)).toMatchObject({
        type: "urn:marimo:problem:unsupported-operation",
      });
    },
  );

  it("answers a missing or empty key and an unknown body member as invalid", async () => {
    const request = serve(
      {},
      { operations: Host.operations.filter((op) => op !== "runtime.execute") },
    );
    for (const init of [
      json({ changes: [] }, ""),
      { ...json({ changes: [] }), headers: { "content-type": "application/json" } },
      json({ changes: [], future: true }),
      json({ changes: [{ kind: "delete_cell", id: "a", base_etag: "*", extra: 1 }] }),
    ]) {
      const response = await request("/notebooks/n1/edits", init);
      expect(response.status).toBe(400);
      expect(await problem(response)).toMatchObject({
        type: "urn:marimo:problem:invalid-request",
      });
    }
  });

  it.each([
    [
      "an edit",
      "/notebooks/n1/edits",
      (code: string) => ({
        changes: [{ kind: "replace_cell", base_etag: "*", cell: { id: "a", code } }],
      }),
    ],
    [
      "a configuration",
      "/extensions/mori.notebook/notebooks/n1/app-config",
      (width: string) => ({ base_etag: "*", set: { "example.width": width } }),
    ],
  ])("marks the retry of %s whose change no longer stands", async (_, path, body) => {
    const request = serve();
    const send = async (value: string, key: string) => {
      const response = await request(path, json(body(value), key));
      expect(response.status).toBe(200);
      return response.headers.get("mori-replay");
    };

    expect(await send("mine", "first")).toBeNull();
    expect(await send("mine", "first")).toBeNull();
    expect(await send("theirs", "second")).toBeNull();
    expect(await send("mine", "first")).toBe("superseded");
    expect(await send("mine", "third")).toBeNull();
    expect(await send("mine", "first")).toBeNull();
  });

  it("answers a key reused for another request with a conflict", async () => {
    const request = serve(
      {},
      { operations: Host.operations.filter((op) => op !== "runtime.execute") },
    );
    const first = await request("/notebooks/n1/edits", json({ changes: [] }, "same"));
    expect(first.status).toBe(200);
    const second = await request("/notebooks/n1/save", json({}, "same"));
    expect(second.status).toBe(409);
    expect(await problem(second)).toMatchObject({
      type: "urn:marimo:problem:conflict",
    });
  });

  it("serves JSON successes and problem errors", async () => {
    const request = serve(
      {},
      { operations: Host.operations.filter((op) => op !== "runtime.execute") },
    );
    const created = await request(
      "/notebooks",
      json({ project_id: "p1", name: "Draft" }),
    );

    expect(created.status).toBe(201);
    expect(created.headers.get("content-type")).toContain("application/json");
    expect(await created.json()).toMatchObject({ name: "Draft", path: null });

    const stale = await request("/notebooks/n1/save", {
      ...json({}),
      headers: { ...json({}).headers, "if-match": '"0000000000000000"' },
    });

    expect(stale.status).toBe(412);
    expect(await problem(stale)).toMatchObject({
      type: "urn:marimo:problem:precondition-failed",
      index: 0,
      cell: null,
    });
  });

  it("answers a start with 202 and a later start with 200", async () => {
    const request = serve(
      {},
      { operations: Host.operations.filter((op) => op !== "runtime.execute") },
    );
    const started = await request("/notebooks/n1/runtime", {
      ...json({}),
      method: "PUT",
    });

    expect(started.status).toBe(202);
    expect(await started.json()).toMatchObject({ state: { status: "starting" } });
    await delay(20);

    const again = await request("/notebooks/n1/runtime", {
      ...json({}),
      method: "PUT",
    });

    expect(again.status).toBe(200);
  });
});

describe("custom events", () => {
  it("publishes an event of any type with its data, and leaves the keys it names alone", async () => {
    const request = serve();
    const stream = await request("/notebooks/n1/events?kinds=custom");
    const emitted = await request(
      "/notebooks/n1/emit",
      json({ type: "mori.ledger.settle", data: { key: "named" } }),
    );

    expect(emitted.status).toBe(204);
    expect(await readUntil(stream, "mori.ledger.settle")).toContain(
      String.raw`"type":"mori.ledger.settle","data":{"key":"named"}`,
    );

    // The key the event names is any other key, so a request under it is admitted.
    await request("/notebooks/n1/runtime", { ...json({}), method: "PUT" });
    await delay(20);
    expect(
      (
        await request(
          "/notebooks/n1/runtime/runs",
          json({ cells: [{ id: "a" }] }, "named"),
        )
      ).status,
    ).toBe(202);
  });
});

describe("streams", () => {
  it("serves the catalog as server-sent events and pings when idle", async () => {
    const request = serve();
    const response = await request("/events");
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await readUntil(response, ": ping");
    const frames = text.split("\n\n").filter((frame) => frame !== "");
    expect(frames[0]).toMatch(/^event: host\ndata: \{"host":\{"operations":\[/);
    expect(frames.find((frame) => frame.includes("event: ready"))).toMatch(
      /^id: [0-9a-f]+-\d+\nevent: ready\ndata: \{\}$/,
    );
    expect(frames.at(-1)).toBe(": ping");
  });

  it("validates stream parameters", async () => {
    const request = serve();
    for (const [path, headers] of [
      ["/events?kinds=nope", {}],
      ["/events", { "last-event-id": "" }],
      ["/notebooks/n1/events?run_id=", {}],
      ["/notebooks/n1/events", { "marimo-attachment-kind": "Not Valid" }],
    ] as const) {
      const response = await request(path, { headers });
      expect(response.status).toBe(400);
      expect(await problem(response)).toMatchObject({
        type: "urn:marimo:problem:invalid-request",
      });
    }

    const missing = await request("/notebooks/nope/events");
    expect(missing.status).toBe(404);
  });

  it("attaches a notebook stream with its headers and resets a foreign cursor", async () => {
    const request = serve();
    const response = await request("/notebooks/n1/events", {
      headers: {
        "last-event-id": "ffffffff-1",
        "marimo-attachment-kind": "agent",
        "marimo-attachment-name": "Notebook CLI",
      },
    });

    const frames = (await readUntil(response, "event: ready"))
      .split("\n\n")
      .filter((frame) => frame !== "")
      .map((frame) => ({
        event: /^event: (.*)$/m.exec(frame)?.[1],
        data: JSON.parse(/^data: (.*)$/m.exec(frame)?.[1] ?? "null"),
      }));
    // A foreign cursor resets the stream, which then replays the notebook.
    expect(frames.slice(0, 2).map((frame) => frame.event)).toEqual([
      "reset",
      "notebook",
    ]);
    expect(frames.find((frame) => frame.event === "attachment")?.data).toMatchObject({
      attachment: { notebook_id: "n1", kind: "agent", name: "Notebook CLI" },
    });
  });
});

describe("start decisions", () => {
  it("hands the decisions of a start to the backend and fingerprints them", async () => {
    const request = serve();
    const start = (decisions: Record<string, string>) =>
      request("/notebooks/n1/runtime", {
        ...json({ decisions }, "start-with-decisions"),
        method: "PUT",
      });
    expect((await start({ store: "overwrite" })).status).toBe(202);
    const changed = await start({ store: "reload" });
    expect(changed.status).toBe(409);
    expect((await start({ store: "overwrite" })).status).toBe(202);
  });
});

/** A host with one notebook behind a real `node:http` server. */
async function listen(host: Host.Options = {}, listener: Http.ListenerOptions = {}) {
  const mock = MockBackend.make();
  let service: Host.Interface | undefined;

  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      service = yield* Host.Service;
      yield* service.addProject(project, { backend: mock.backend });
      yield* service.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("n1"),
        name: "Revenue",
        cells: [cell("a", "let x = 1")],
        backend: mock.backend,
      });
    }),
  );

  const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer(host)), {
    token,
  });

  const server = NodeHttp.createServer(Http.nodeListener(app, listener));
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP listener");
  }

  return {
    mock,
    /** The host, once the first request has built it. */
    host: () => service!,
    port: address.port,
    url: `http://127.0.0.1:${address.port}/api/marimo/v1`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      await app.dispose();
    },
  };
}

describe("node listener", () => {
  it("answers 413 for a body over the limit, declared or streamed", async () => {
    const served = await listen({}, { maxBodyBytes: 1024 });

    try {
      const declared = await fetch(`${served.url}/notebooks/n1/edits`, {
        ...json({ changes: [], padding: "x".repeat(4096) }),
        headers: {
          ...json({}).headers,
          authorization: `Bearer ${token}`,
        },
      });

      expect(declared.status).toBe(413);

      const chunks = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < 8; i++) {
            controller.enqueue(new Uint8Array(512));
          }
          controller.close();
        },
      });

      const streamed = await fetch(`${served.url}/notebooks/n1/edits`, {
        method: "POST",
        headers: {
          ...json({}).headers,
          authorization: `Bearer ${token}`,
        },
        body: chunks,
        duplex: "half",
      } as RequestInit);

      expect(streamed.status).toBe(413);
    } finally {
      await served.close();
    }
  });

  it("refuses an unauthenticated body before reading it", async () => {
    const served = await listen();

    try {
      // The body never ends, so only a listener that skips it can answer.
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const request = NodeHttp.request(
          {
            host: "127.0.0.1",
            port: served.port,
            method: "POST",
            path: "/api/marimo/v1/notebooks/n1/edits",
            headers: { "content-type": "application/json", "idempotency-key": "k" },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
            request.destroy();
          },
        );

        request.on("error", reject);
        request.write('{"changes": [');
        setTimeout(() => reject(new Error("The listener waited for the body")), 2000);
      });

      expect(status).toBe(401);
    } finally {
      await served.close();
    }
  });

  it("lets go of an answer whose client left before it came", async () => {
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const server = NodeHttp.createServer(
      Http.nodeListener({
        handler: async () => {
          asked.resolve();
          await answer.promise;

          return new Response(
            new ReadableStream({ cancel: () => cancelled.resolve() }),
          );
        },
        dispose: () => Promise.resolve(),
      }),
    );
    onTestFinished(() => {
      server.closeAllConnections();
      server.close();
    });
    const closed = new Promise<void>((resolve) => {
      server.on("connection", (socket) => socket.on("close", () => resolve()));
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const request = NodeHttp.get({
      host: "127.0.0.1",
      port: typeof address === "object" ? address?.port : undefined,
    });
    request.on("error", () => undefined);

    await asked.promise;
    request.destroy();
    await closed;
    answer.resolve();
    await cancelled.promise;
  });

  it("keeps the stream of a client that stopped reading, which then catches up on it", async () => {
    const served = await listen({ backlog: 4 });

    try {
      const stalled = await new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
        NodeHttp.get(
          `${served.url}/notebooks/n1/events`,
          { headers: { authorization: `Bearer ${token}` } },
          resolve,
        ).on("error", reject);
      });

      stalled.pause();
      const data = "x".repeat(32 * 1024);

      for (let index = 0; index < 200; index++) {
        await Effect.runPromise(
          served.host().emit({
            key: `load-${index}`,
            notebookId: "n1",
            body: { type: "test.load", data },
          }),
        );

        // Lets the socket fill between appends, as a live host would.
        if (index % 20 === 0) {
          await delay(5);
        }
      }

      let text = "";
      stalled.setEncoding("utf8");
      stalled.on("data", (chunk: string) => (text += chunk));
      stalled.resume();
      await until(() => text.split("event: ready").length === 3);

      expect(text).not.toContain("event: reset");
      expect(
        [...text.matchAll(/"request_id":"load-(\d+)"/g)].map(([, n]) => n),
      ).toEqual(Array.from({ length: 200 }, (_, n) => String(n)));
      expect(stalled.readableEnded).toBe(false);
      stalled.destroy();
    } finally {
      await served.close();
    }
  }, 30_000);
});

/** Opens the catalog stream of a served host. */
const follow = (url: string) =>
  Effect.promise(() =>
    fetch(`${url}/events`, { headers: { authorization: `Bearer ${token}` } }),
  );

/** Waits until a stream ends, however it does. */
const ended = (stream: Response) =>
  Effect.promise(() => stream.text().then(String, () => "broken"));

describe("serving a host on a port", () => {
  it.live("answers its clients until the scope closes, which ends their streams", () =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const scope = yield* Scope.make();
      const served = yield* Http.serve({ host, token }).pipe(Scope.provide(scope));
      const stream = yield* follow(served.url);

      expect(stream.status).toBe(200);
      yield* Scope.close(scope, Exit.void);
      yield* ended(stream);
      expect(
        yield* Effect.flip(Effect.tryPromise(() => fetch(served.url))),
      ).toBeDefined();
      // The host is the caller's, and serves again.
      const again = yield* Http.serve({ host, token });
      expect((yield* follow(again.url)).status).toBe(200);
    }),
  );

  it.live("fails when another program has the port", () =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const { port: taken } = yield* Http.serve({ host, token });

      expect(
        yield* Effect.flip(Http.serve({ host, token, port: taken })),
      ).toMatchObject({
        _tag: "@mori/core/ListenError",
        port: taken,
        cause: { code: "EADDRINUSE" },
      });
    }),
  );
});
