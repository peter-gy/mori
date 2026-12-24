import type * as EditPlan from "@mori/clients/Edit";
import type * as Protocol from "@mori/protocol/Schemas";
import { assert, describe, it, vi } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Redacted, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { TestQuery } from "effect/ui/testing";
import * as Gateway from "../src/Gateway.ts";
import * as Notebook from "../src/Notebook.ts";
import * as Snapshot from "../src/Snapshot.ts";
import * as TabStorage from "../src/TabStorage.ts";
import { cell, state } from "./fixtures.ts";

const target = { host: "sql", notebook: "n1" };
const time = "2026-11-27T12:00:00.000Z";

/** The fields some problems carry besides their type, title, and status. */
interface ProblemFields {
  readonly detail?: string;
  readonly index?: number;
  readonly cell?: Protocol.CellOutput | null;
  readonly document?: Protocol.DocumentOutput;
  readonly decisions?: ReadonlyArray<{
    readonly id: string;
    readonly prompt: string;
    readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  }>;
}

const problem = (
  status: number,
  type: string,
  title: string,
  extra: ProblemFields = {},
) =>
  new Response(JSON.stringify({ type, title, status, ...extra }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });

/** A body the host protocol answers with. */
type Answer =
  | Protocol.RuntimeOutput
  | Protocol.RunOutput
  | Protocol.InputOutput
  | {
      readonly document: Protocol.DocumentOutput;
      readonly cells: (typeof Protocol.Schemas.EditResponse.Encoded)["cells"];
    };

const json = (status: number, body: Answer) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const runtime: Protocol.RuntimeOutput = {
  id: "rt1",
  notebook_id: "n1",
  marimo_version: null,
  created_at: time,
  state: { status: "starting", message: null },
};

const run: Protocol.RunOutput = {
  id: "run1",
  notebook_id: "n1",
  runtime_id: "rt1",
  origin: { kind: "cells", cell_ids: ["growth"] },
  created_at: time,
  state: { status: "queued" },
};

/** An answer the gateway sends itself, in its own JSON shape, not a host problem. */
const gatewayAnswer = (status: number, code: string) =>
  new Response(
    JSON.stringify({ code, error: "Could not reach sql. It may have stopped." }),
    {
      status,
      headers: { "content-type": "application/json" },
    },
  );

const catalog = {
  dialect: "duckdb",
  version: "1.4.0",
  schemas: ["main"],
  relations: [],
};

/** The session storage of one tab, in memory. */
const storage = (): TabStorage.WebStorage => {
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
};

/** A gateway whose host answers each request with the next scripted response. */
const scripted = (answers: ReadonlyArray<() => Response | Promise<Response>>) => {
  const requests: Array<{
    readonly method: string;
    readonly path: string;
    readonly body: string;
    readonly headers: Headers;
  }> = [];
  let next = 0;

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : "href" in input ? input.href : input.url,
    );
    requests.push({
      method: init?.method ?? "GET",
      path: url.pathname.replace("/api/hosts/sql/marimo", ""),
      body: await new Response(init?.body).text(),
      headers: new Headers(init?.headers),
    });
    const answer = answers[next++];

    return answer === undefined
      ? problem(500, "urn:marimo:problem:internal", "Unscripted")
      : answer();
  };

  return {
    requests,
    layer: Layer.mergeAll(
      Notebook.Live.layer,
      Notebook.Run.layer,
      Notebook.Edit.layer,
      Notebook.Submit.layer,
      Notebook.Save.layer,
      Notebook.Reply.layer,
      Notebook.ScratchRun.layer,
      Notebook.SqlCatalog.layer,
    ).pipe(
      Layer.provide(
        Gateway.layer({ origin: "http://127.0.0.1:2780", identity: "tab", fetch }),
      ),
      Layer.merge(TestQuery.layer()),
    ),
  };
};

describe("Notebook.Run", () => {
  it.effect(
    "answers the host's startup decision and waits for a ready runtime event",
    () => {
      const requested = Promise.withResolvers<void>();
      const encoder = new TextEncoder();
      const frame = (event: string, data: Protocol.JsonValueOutput, id: number) =>
        encoder.encode(`event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`);
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
      const host = scripted([
        () => problem(409, "urn:marimo:problem:no-runtime", "No runtime"),
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                stream = controller;
                stream.enqueue(
                  frame(
                    "notebook",
                    {
                      notebook: {
                        id: "n1",
                        project_id: "p1",
                        path: "model.py",
                        name: "Model",
                        operations: ["runtime.start", "input.reply"],
                        modified_at: null,
                      },
                    },
                    1,
                  ),
                );
                stream.enqueue(frame("ready", {}, 2));
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
        () =>
          problem(409, "urn:marimo:problem:decision-required", "Decision required", {
            decisions: [
              {
                id: "environment",
                prompt: "Choose an environment",
                options: [
                  { id: "local", label: "Local" },
                  { id: "other", label: "Other" },
                ],
              },
            ],
          }),
        () => {
          requested.resolve();
          return json(202, runtime);
        },
        () => json(202, run),
      ]);

      return Effect.gen(function* () {
        const running = yield* Effect.forkChild(
          Notebook.Run.make({ target, cells: [{ id: "growth" }] }).effect,
        );
        yield* Effect.promise(() => requested.promise);
        assert.strictEqual(host.requests.length, 4);
        assert.include(host.requests[3]?.body, '"environment":"local"');
        stream?.enqueue(
          frame(
            "runtime",
            {
              runtime: {
                ...runtime,
                marimo_version: "0.1.0",
                state: { status: "ready" },
              },
            },
            3,
          ),
        );
        const id = yield* Fiber.join(running);

        assert.strictEqual(id, "run1");
        assert.isNull(host.requests[0]?.headers.get("Marimo-Session-Id"));
        assert.strictEqual(
          host.requests[4]?.headers.get("Marimo-Session-Id"),
          "host-rt1",
        );
        assert.deepStrictEqual(
          host.requests.map((request) => `${request.method} ${request.path}`),
          [
            "POST /notebooks/n1/runtime/runs",
            "GET /notebooks/n1/events",
            "PUT /notebooks/n1/runtime",
            "PUT /notebooks/n1/runtime",
            "POST /notebooks/n1/runtime/runs",
          ],
        );
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect("reports a refusal with the host's problem", () => {
    const host = scripted([
      () => problem(403, "urn:marimo:problem:forbidden", "Forbidden"),
    ]);

    return Effect.gen(function* () {
      const error = yield* Notebook.Run.make({
        target,
        cells: [{ id: "growth" }],
      }).effect.pipe(Effect.flip);

      assert.strictEqual(error.status, 403);
      assert.strictEqual(error.title, "Forbidden");
    }).pipe(Effect.provide(host.layer));
  });
});

/** Runs `effect` while the test clock moves through every wait it meets. */
const ticking = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(Effect.exit(effect));

    for (let step = 0; step < 200 && fiber.pollUnsafe() === undefined; step++) {
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
          }),
      );
      yield* TestClock.adjust("1 second");
    }
    return yield* Effect.flatten(Fiber.join(fiber));
  });

const lost = () => {
  throw new TypeError("fetch failed");
};
const keys = (host: ReturnType<typeof scripted>) =>
  host.requests.map((request) => request.headers.get("idempotency-key"));

describe("an outcome nobody knows", () => {
  it.effect("says so, and runs a cell once when it is asked to again", () => {
    const host = scripted([lost, lost, lost, lost, () => json(202, run)]);
    const again = Notebook.Run.make({ target, cells: [{ id: "growth" }] }).effect;

    return Effect.gen(function* () {
      const error = yield* ticking(Effect.flip(again));
      assert.strictEqual(error.status, 0);
      assert.strictEqual(error.title, "The host did not confirm this");
      assert.strictEqual(yield* ticking(again), "run1");

      assert.lengthOf(host.requests, 5);
      assert.lengthOf(new Set(keys(host)), 1);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "retries a lost save by itself, without a conflict with its own write",
    () => {
      const host = scripted([
        lost,
        () => json(200, { document: document("doc-2", "doc-2"), cells: {} }),
      ]);

      return Effect.gen(function* () {
        const saved = yield* ticking(
          Notebook.Save.make({ target, etag: "doc-2" }).effect,
        );
        assert.strictEqual(saved, "doc-2");
        assert.lengthOf(host.requests, 2);
        assert.lengthOf(new Set(keys(host)), 1);
      }).pipe(Effect.provide(host.layer));
    },
  );
});

const document = (etag: string, saved: string | null): Protocol.DocumentOutput => ({
  notebook_id: "n1",
  order: ["growth"],
  app_config: {},
  etag,
  saved_etag: saved,
  order_etag: "order-1",
  app_config_etag: "config-1",
  version: 2,
});

/** A host response carrying `frames` as a complete event stream body. */
const eventStream =
  (...frames: ReadonlyArray<string>) =>
  () =>
    new Response(frames.join(""), {
      headers: { "content-type": "text/event-stream" },
    });

describe("Notebook.ScratchRun", () => {
  it.effect(
    "ends with the run gone once a reconnect resets and the stream drops again",
    () => {
      // Each response ends after `ready`, so the session reconnects at once and leaves the
      // live state as soon as it reaches it.
      const host = scripted([
        eventStream(
          `event: run\ndata: ${JSON.stringify({ run })}\n\n`,
          "id: initial\nevent: ready\ndata: {}\n\n",
        ),
        eventStream(
          "event: reset\ndata: {}\n\n",
          "id: resumed\nevent: ready\ndata: {}\n\n",
        ),
      ]);

      return Effect.gen(function* () {
        const follow = yield* Notebook.ScratchRun;
        const states = yield* ticking(
          Stream.runCollect(follow({ target, run: run.id })),
        );
        const last = states.at(-1);

        assert.strictEqual(last?.phase, "live");
        assert.strictEqual(last?.connection, "connected");
        assert.deepStrictEqual(last?.runs, []);
        assert.deepStrictEqual(
          host.requests.map((request) => `${request.method} ${request.path}`),
          ["GET /notebooks/n1/events", "GET /notebooks/n1/events"],
        );
      }).pipe(Effect.provide(host.layer));
    },
  );
});

const ends = (answer: () => Response) => {
  const host = scripted([answer]);
  return Effect.gen(function* () {
    const follow = yield* Notebook.ScratchRun;
    const error = yield* ticking(
      Effect.flip(Stream.runDrain(follow({ target, run: run.id }))),
    );
    assert.lengthOf(host.requests, 1);
    return error;
  }).pipe(Effect.provide(host.layer));
};

describe("a stream that ends for good", () => {
  it.effect("says that the notebook is gone", () =>
    Effect.gen(function* () {
      const error = yield* ends(
        eventStream('event: notebook.removed\ndata: {"id":"n1"}\n\n'),
      );
      assert.strictEqual(error.reason, "removed");
      assert.strictEqual(error.message, "This document was deleted from its host.");
    }),
  );

  it.effect("says that a host does not have the notebook", () =>
    Effect.gen(function* () {
      const type = "urn:marimo:problem:not-found";
      const error = yield* ends(() =>
        Response.json({ type, title: "Not found", status: 404 }, { status: 404 }),
      );
      assert.strictEqual(error.reason, "removed");
      assert.strictEqual(error.message, "This document is no longer on its host.");
    }),
  );

  it.effect("calls no notebook gone for another refusal", () =>
    Effect.gen(function* () {
      const error = yield* ends(() =>
        Response.json({ error: "No such route." }, { status: 404 }),
      );
      assert.strictEqual(error.reason, "failed");
    }),
  );

  it.effect("names the event it could not read", () =>
    Effect.gen(function* () {
      const error = yield* ends(
        eventStream('event: run\ndata: {"run":{"id":"r1"}}\n\n'),
      );
      assert.strictEqual(error.reason, "failed");
      assert.include(error.message, 'a "run" event');
    }),
  );
});

/** One server-sent event with its id. */
const frame = (event: string, data: unknown, id: number) =>
  `event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * A host response that opens a notebook's stream with `cells` in one document and
 * stays open, as the session an edit plans against reads it.
 */
const opened = (cells: ReadonlyArray<Protocol.CellOutput>) => () => {
  const body = [
    ...cells.map((entry, index) => frame("cell", { cell: entry }, index + 1)),
    frame(
      "document",
      {
        document: {
          ...document("doc-1", "doc-1"),
          order: cells.map((entry) => entry.id),
        },
      },
      cells.length + 1,
    ),
    frame("ready", {}, cells.length + 2),
  ].join("");
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
};

const documentAt = (version: number, etag: string) => ({
  document: { ...document(etag, etag), version },
});
/** Changes `growth`, read as `read`. */
const edit = (change: EditPlan.Change, read: string) =>
  Notebook.Edit.make({
    target,
    read: { cells: { growth: read }, order: null, appConfig: null },
    changes: [change],
  }).effect;

describe("Notebook.Edit", () => {
  it.effect(
    "keeps a cell's settings and returns the etags the host gave the edit",
    () => {
      const growth = cell("growth", "growth = 0.08", "_", {
        disabled: true,
        column: 2,
      });
      const shown = Snapshot.fromState(state({ cells: [growth], graph: {} }));
      const host = scripted([
        opened([growth]),
        () =>
          json(200, {
            document: document("doc-2", "doc-1"),
            cells: { growth: { etag: "etag-2", code_fingerprint: "fp-2", version: 2 } },
          }),
      ]);

      return Effect.gen(function* () {
        const accepted = yield* Notebook.Edit.make({
          target,
          read: Snapshot.read(shown),
          changes: [
            { kind: "replace_cell", cell: { id: "growth", code: "growth = 0.09" } },
          ],
        }).effect;

        assert.deepStrictEqual(accepted, {
          document: "doc-2",
          version: 2,
          cells: [{ id: "growth", etag: "etag-2", version: 2 }],
        });
        assert.deepStrictEqual(JSON.parse(host.requests[1]?.body ?? "{}"), {
          changes: [
            {
              kind: "replace_cell",
              base_etag: "etag-growth = 0.08",
              cell: {
                id: "growth",
                code: "growth = 0.09",
                name: "_",
                config: {
                  column: 2,
                  disabled: true,
                  hide_code: false,
                  expand_output: false,
                },
              },
            },
          ],
        });
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.live("changes part of a cell it just wrote once the stream shows it", () => {
    const before = cell("growth", "growth = 0.08");
    const after = { ...cell("growth", "growth = 0.09"), etag: "etag-2" };
    const shows = Promise.withResolvers<void>();
    const host = scripted([
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const send = (...frames: ReadonlyArray<string>) =>
                controller.enqueue(new TextEncoder().encode(frames.join("")));
              send(
                frame("cell", { cell: before }, 1),
                frame("document", documentAt(1, "doc-1"), 2),
                frame("ready", {}, 3),
              );
              void shows.promise.then(() =>
                send(
                  frame("cell", { cell: after }, 4),
                  frame("document", documentAt(2, "doc-2"), 5),
                ),
              );
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
      taken,
      taken,
    ]);

    return Effect.gen(function* () {
      // The page keeps the notebook open, as a view does.
      const live = yield* Notebook.Live;
      const open = yield* Effect.forkChild(Stream.runDrain(live(target)));
      yield* edit(
        { kind: "replace_cell", cell: { id: "growth", code: "growth = 0.09" } },
        before.etag,
      );
      const renaming = yield* Effect.forkChild(
        edit({ kind: "replace_cell", cell: { id: "growth", name: "rate" } }, "etag-2"),
      );
      yield* Effect.sleep("50 millis");
      assert.strictEqual(host.requests.length, 2);
      shows.resolve();
      yield* Fiber.join(renaming);
      const { changes } = JSON.parse(host.requests[2]?.body ?? "{}");
      assert.strictEqual(changes.length, 1);
      assert.strictEqual(changes[0].base_etag, "etag-2");
      assert.strictEqual(changes[0].cell.code, "growth = 0.09");
      yield* Fiber.interrupt(open);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("replaces a cell's code against the etag the view read", () => {
    const growth = cell("growth", "growth = 0.08");
    const shown = Snapshot.fromState(state({ cells: [growth], graph: {} }));
    const host = scripted([
      opened([growth]),
      () =>
        problem(412, "urn:marimo:problem:precondition-failed", "Precondition failed", {
          index: 0,
          cell: cell("growth", "growth = 0.1"),
          document: document("doc-2", null),
        }),
    ]);

    return Effect.gen(function* () {
      const error = yield* Notebook.Edit.make({
        target,
        read: Snapshot.read(shown),
        changes: [
          {
            kind: "replace_cell",
            cell: { id: "growth", code: "growth = 0.09" },
            base_etag: "etag-draft-base",
          },
        ],
      }).effect.pipe(Effect.flip);

      assert.strictEqual(error.status, 412);
      assert.strictEqual(error.cell, "growth");
      assert.strictEqual(error.current, "etag-growth = 0.1");
      assert.strictEqual(
        JSON.parse(host.requests[1]?.body ?? "{}").changes[0].base_etag,
        "etag-draft-base",
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "refuses a change the planner cannot make before it reaches the host",
    () => {
      const hidden = { ...cell("growth", "growth = 0.08"), code: null };
      const shown = Snapshot.fromState(state({ cells: [hidden], graph: {} }));
      const host = scripted([opened([hidden])]);

      return Effect.gen(function* () {
        const error = yield* Notebook.Edit.make({
          target,
          read: Snapshot.read(shown),
          changes: [
            {
              kind: "replace_cell",
              cell: { id: "growth", config: { hide_code: true } },
            },
          ],
        }).effect.pipe(Effect.flip);

        assert.strictEqual(error.status, 400);
        assert.strictEqual(error.cell, "growth");
        assert.deepStrictEqual(
          host.requests.map((request) => `${request.method} ${request.path}`),
          ["GET /notebooks/n1/events"],
        );
      }).pipe(Effect.provide(host.layer));
    },
  );
});

/** The host took the code of `growth` as `etag-2`. */
const taken = () =>
  json(200, {
    document: document("doc-2", "doc-1"),
    cells: { growth: { etag: "etag-2", code_fingerprint: "fp-2", version: 2 } },
  });
const stored = () => json(200, { document: document("doc-2", "doc-2"), cells: {} });
/** The requests of the notebook in order. */
const sent = (requests: ReturnType<typeof scripted>["requests"]) =>
  requests.map(({ method, path }) => `${method} ${path.replace("/notebooks/n1", "")}`);

describe("Notebook.Submit", () => {
  const growth = cell("growth", "growth = 0.08");
  const shown = Snapshot.fromState(state({ cells: [growth], graph: {} }));
  const submit = Notebook.Submit.make({
    target,
    read: Snapshot.read(shown),
    cell: "growth",
    code: "growth = 0.09",
    base: "etag-growth = 0.08",
    save: true,
  }).effect;

  it.effect("runs the revision the edit wrote, then saves that document", () => {
    const host = scripted([opened([growth]), taken, () => json(202, run), stored]);

    return Effect.gen(function* () {
      const done = yield* submit;
      assert.strictEqual(done.accepted.document, "doc-2");
      assert.isNull(done.run);
      assert.isNull(done.save);
      assert.deepStrictEqual(sent(host.requests), [
        "GET /events",
        "POST /edits",
        "POST /runtime/runs",
        "POST /save",
      ]);
      assert.deepStrictEqual(JSON.parse(host.requests[2]?.body ?? "{}").cells, [
        { id: "growth", etag: "etag-2" },
      ]);
      assert.strictEqual(host.requests[3]?.headers.get("if-match"), '"doc-2"');
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("runs in a page served over plain HTTP, which has no randomUUID", () => {
    const host = scripted([opened([growth]), taken, () => json(202, run), stored]);
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(7),
    });

    return submit.pipe(
      Effect.provide(host.layer),
      Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals())),
    );
  });

  it.effect("leaves the save to whoever changed the cell before its run", () => {
    const host = scripted([
      opened([growth]),
      taken,
      () =>
        problem(412, "urn:marimo:problem:precondition-failed", "Precondition failed", {
          index: 0,
          cell: cell("growth", "growth = 0.1"),
          document: document("doc-3", null),
        }),
    ]);

    return Effect.gen(function* () {
      const done = yield* submit;
      assert.strictEqual(done.run?.status, 412);
      assert.isNull(done.save);
      assert.strictEqual(sent(host.requests).at(-1), "POST /runtime/runs");
    }).pipe(Effect.provide(host.layer));
  });

  it.live("goes on once nobody waits for it", () => {
    const left = Deferred.makeUnsafe<void>();
    const host = scripted([
      opened([growth]),
      taken,
      async () => {
        await Effect.runPromise(Deferred.await(left));
        return json(202, run);
      },
      stored,
    ]);

    return Effect.gen(function* () {
      const waiting = yield* Effect.forkChild(submit);
      const reached = (count: number) =>
        Effect.promise(() =>
          vi.waitFor(() => assert.strictEqual(host.requests.length, count)),
        );
      yield* reached(3);
      yield* Fiber.interrupt(waiting);
      yield* Deferred.succeed(left, undefined);
      yield* reached(4);
      assert.strictEqual(sent(host.requests).at(-1), "POST /save");
    }).pipe(Effect.provide(host.layer));
  });
});

const posts = (requests: ReturnType<typeof scripted>["requests"]) =>
  requests.flatMap(({ method, path, headers, body }) =>
    method === "POST" ? [{ path, key: headers.get("idempotency-key"), body }] : [],
  );
const silent = () => new Promise<Response>(() => {});
/** A page of the tab with this storage, until its scope closes. */
const load = (host: ReturnType<typeof scripted>, tab: TabStorage.WebStorage) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(host.layer, scope);
    return { context, close: Scope.close(scope, Exit.void) };
  }).pipe(Effect.provideService(TabStorage.TabStorage, tab));
const until = (check: () => void) => Effect.promise(() => vi.waitFor(check));

describe("a page that loads again while code is on its way", () => {
  const growth = cell("growth", "growth = 0.08");
  const shown = Snapshot.fromState(state({ cells: [growth], graph: {} }));
  const submit = Notebook.Submit.make({
    target,
    read: Snapshot.read(shown),
    cell: "growth",
    code: "growth = 0.09",
    base: "etag-growth = 0.08",
    save: true,
  }).effect;
  it.live.each([1, 2, 3])("sends all of it, when %i requests had gone out", (out) =>
    Effect.gen(function* () {
      const tab = storage();
      const answers = [taken, () => json(202, run), stored];
      const before = scripted([opened([growth]), ...answers.slice(0, out - 1), silent]);
      const first = yield* load(before, tab);
      yield* Effect.forkChild(submit.pipe(Effect.provide(first.context)));
      yield* until(() => assert.strictEqual(posts(before.requests).length, out));
      yield* first.close;

      const after = scripted(answers);
      const second = yield* load(after, tab);
      yield* until(() => assert.strictEqual(posts(after.requests).length, 3));
      const sent = posts(after.requests);
      assert.deepStrictEqual(
        sent.map(({ path }) => path),
        ["/notebooks/n1/edits", "/notebooks/n1/runtime/runs", "/notebooks/n1/save"],
      );
      assert.deepStrictEqual(sent.slice(0, out), posts(before.requests));
      yield* until(() => assert.isNull(tab.getItem("mori-web-outbox")));
      yield* second.close;
    }),
  );

  it.effect("sends nothing the host may have forgotten", () =>
    Effect.gen(function* () {
      const tab = storage();
      const before = scripted([opened([growth]), silent]);
      const first = yield* load(before, tab);
      yield* Effect.forkChild(submit.pipe(Effect.provide(first.context)));
      yield* until(() => assert.strictEqual(posts(before.requests).length, 1));
      yield* first.close;
      yield* TestClock.adjust("5 minutes");
      const after = scripted([]);
      yield* load(after, tab);
      assert.isNull(tab.getItem("mori-web-outbox"));
      assert.deepStrictEqual(after.requests, []);
    }),
  );
});

describe("Notebook.Save", () => {
  it.effect("saves only the document the view names", () => {
    const host = scripted([
      () => json(200, { document: document("doc-2", "doc-2"), cells: {} }),
      () =>
        problem(412, "urn:marimo:problem:precondition-failed", "Precondition failed", {
          index: 0,
          cell: null,
          document: document("doc-3", "doc-2"),
        }),
    ]);

    return Effect.gen(function* () {
      const saved = yield* Notebook.Save.make({ target, etag: "doc-2" }).effect;
      const stale = yield* Notebook.Save.make({ target, etag: "doc-2" }).effect.pipe(
        Effect.flip,
      );

      assert.strictEqual(saved, "doc-2");
      assert.strictEqual(host.requests[0]?.path, "/notebooks/n1/save");
      assert.strictEqual(host.requests[0]?.headers.get("if-match"), '"doc-2"');
      assert.strictEqual(stale.status, 412);
      assert.strictEqual(stale.current, "doc-3");
    }).pipe(Effect.provide(host.layer));
  });
});

describe("Notebook.Reply", () => {
  it.effect("answers an input with the value as typed", () => {
    const host = scripted([
      () =>
        json(200, {
          id: "i1",
          execution_id: "e1",
          seq: 1,
          prompt: "Name? ",
          password: false,
          status: "answered",
        }),
    ]);

    return Effect.gen(function* () {
      yield* Notebook.Reply.make({
        target,
        input: "i1",
        value: Redacted.make("Ada "),
      }).effect;

      assert.strictEqual(
        host.requests[0]?.path,
        "/notebooks/n1/runtime/inputs/i1/reply",
      );
      assert.deepStrictEqual(JSON.parse(host.requests[0]?.body ?? "{}"), {
        value: "Ada ",
      });
    }).pipe(Effect.provide(host.layer));
  });
});

describe("Notebook.SqlCatalog", () => {
  const args = { target, revision: "", session: "rt1", refresh: 0 };

  /** Reads the catalog through every backoff wait. */
  const readCatalog = Effect.gen(function* () {
    const read = yield* Notebook.SqlCatalog;
    return yield* ticking(Effect.result(read(args)));
  });

  it.effect(
    "reads the catalog after the gateway answers 502 once during a restart",
    () => {
      const host = scripted([
        () => gatewayAnswer(502, "host-unreachable"),
        () => Response.json(catalog),
      ]);

      return Effect.gen(function* () {
        const result = yield* readCatalog;

        assert.strictEqual(result._tag, "Success");
        assert.deepStrictEqual(
          host.requests.map((request) => request.path),
          [
            "/extensions/mori.sql/notebooks/n1/catalog",
            "/extensions/mori.sql/notebooks/n1/catalog",
          ],
        );
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect(
    "reads the catalog after the host can't be reached and the gateway fails once",
    () => {
      const host = scripted([
        () => {
          throw new TypeError("fetch failed");
        },
        () => gatewayAnswer(500, "gateway-failed"),
        () => Response.json(catalog),
      ]);

      return Effect.gen(function* () {
        const result = yield* readCatalog;

        assert.strictEqual(result._tag, "Success");
        assert.strictEqual(host.requests.length, 3);
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect("fails after four tries while the gateway keeps answering 502", () => {
    const host = scripted(
      Array.from({ length: 6 }, () => () => gatewayAnswer(502, "host-unreachable")),
    );

    return Effect.gen(function* () {
      const result = yield* readCatalog;

      assert.strictEqual(result._tag, "Failure");
      assert.strictEqual(host.requests.length, 4);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("fails at once when the gateway no longer has the host", () => {
    const host = scripted([
      () => gatewayAnswer(404, "host-unavailable"),
      () => Response.json(catalog),
    ]);

    return Effect.gen(function* () {
      const result = yield* readCatalog;

      assert.strictEqual(result._tag, "Failure");
      assert.strictEqual(host.requests.length, 1);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("fails at once when the host answers its own 500 problem", () => {
    const host = scripted([
      () => problem(500, "urn:marimo:problem:internal", "The catalog query failed"),
      () => Response.json(catalog),
    ]);

    return Effect.gen(function* () {
      const result = yield* readCatalog;

      assert.strictEqual(result._tag, "Failure");
      assert.strictEqual(host.requests.length, 1);
    }).pipe(Effect.provide(host.layer));
  });
});
