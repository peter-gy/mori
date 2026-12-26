import type * as Protocol from "@mori/protocol/Schemas";
import { assert, describe, it, vi } from "@effect/vitest";
import { Effect, Exit, Fiber, Layer, Redacted, Scheduler, Scope, Stream } from "effect";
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
      Notebook.Run.layer,
      Notebook.Edit.layer,
      Notebook.Write.layer,
      Notebook.Settle.layer,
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
            setImmediate(resolve);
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

/** A host response that sends each part `after` milliseconds from the one before. */
const paced = (parts: ReadonlyArray<{ after: number; text: string }>) => () =>
  new Response(
    new ReadableStream({
      async start(controller) {
        for (const { after, text } of parts) {
          await new Promise((resolve) => {
            setTimeout(resolve, after);
          });
          controller.enqueue(new TextEncoder().encode(text));
        }
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

/** The phase and the cells of each state a view gets until the stream is live. */
const drawn = (host: ReturnType<typeof scripted>) =>
  Effect.gen(function* () {
    const follow = yield* Notebook.ScratchRun;
    const states = yield* Stream.runCollect(
      follow({ target, run: run.id }).pipe(
        Stream.takeUntil(({ phase }) => phase === "live"),
      ),
    );
    return [...states].map(({ phase, cells }) => [phase, cells.length]);
  }).pipe(Effect.provide(host.layer));

/** Lets what waits on promises and the event loop go on. */
const turn = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

describe("the first draw of a notebook", () => {
  const growth = cell("growth", "growth = 0.08");
  const order = { ...document("doc-1", "doc-1"), order: ["growth"] };
  const cells = frame("cell", { cell: growth }, 1);
  const rest = frame("document", { document: order }, 2) + frame("ready", {}, 3);

  it.live("waits for a snapshot that arrives in pieces", () =>
    Effect.gen(function* () {
      const host = scripted([
        paced([
          { after: 0, text: cells },
          { after: 60, text: rest },
        ]),
      ]);
      assert.deepStrictEqual(yield* drawn(host), [
        ["snapshot", 0],
        ["live", 1],
      ]);
    }),
  );

  // A page asks for the notebook before the app has loaded, so the whole snapshot can
  // arrive at once, while the app is between any two of its own steps.
  it.live("misses no snapshot that arrives between two of its steps", () =>
    Effect.promise(async () => {
      let waiting = false;

      for (let steps = 0; !waiting; steps++) {
        const tasks: Array<() => void> = [];
        /** Takes the page's next step, or waits for one. */
        const step = () => {
          const task = tasks.shift();
          task?.();
          return task === undefined ? turn() : Promise.resolve();
        };
        const answer = Promise.withResolvers<void>();
        const host = scripted([() => answer.promise.then(opened([growth]))]);
        const seen: Array<unknown> = [];
        Effect.runFork(
          drawn(host).pipe(
            Effect.tap((states) => Effect.sync(() => seen.push(...states))),
            Effect.provideService(Scheduler.Scheduler, {
              executionMode: "async",
              shouldYield: () => true,
              makeDispatcher: () => ({
                scheduleTask: (task) => tasks.push(task),
                flush: () => undefined,
              }),
            }),
          ),
        );
        while (host.requests.length === 0) {
          await step();
        }
        for (let taken = 0; taken < steps && !waiting; taken++) {
          await step();
          waiting = tasks.length === 0;
        }
        answer.resolve();
        for (let at = 0; at < 20; at++) {
          await turn();
        }
        for (let quiet = 0; quiet < 20 && seen.length === 0;) {
          quiet = tasks.length === 0 ? quiet + 1 : 0;
          await step();
        }

        assert.deepStrictEqual(seen.at(-1), ["live", 1], `after ${steps} steps`);
      }
      assert.isTrue(waiting);
    }),
  );

  it.live("shows what a slow host has sent so far", () =>
    Effect.gen(function* () {
      const host = scripted([
        paced([
          { after: 0, text: cells },
          { after: 700, text: rest },
        ]),
      ]);
      assert.deepStrictEqual(yield* drawn(host), [
        ["snapshot", 0],
        ["snapshot", 1],
        ["live", 1],
      ]);
    }),
  );
});

/** The event that says that a run ended. */
const ended = (id: string, at: number) =>
  frame(
    "run",
    {
      run: {
        ...run,
        id,
        state: {
          status: "completed",
          started_at: time,
          completed_at: time,
          outcome: { kind: "succeeded" },
        },
      },
    },
    at,
  );

describe("the draw of a run", () => {
  const snapshot =
    frame("run", { run }, 1) +
    frame("document", { document: document("doc-1", "doc-1") }, 2) +
    frame("ready", {}, 3);
  const queued = frame("run", { run: { ...run, id: "next" } }, 9);

  /** How many runs ended and how many wait, in each state until the next one is queued. */
  const states = (...parts: ReadonlyArray<{ after: number; text: string }>) =>
    Effect.gen(function* () {
      const follow = yield* Notebook.ScratchRun;
      const all = yield* Stream.runCollect(
        follow({ target, run: run.id }).pipe(
          Stream.takeUntil(({ runs }) => runs.some(({ id }) => id === "next")),
        ),
      );

      return [...all].flatMap(({ phase, runs }) => {
        const ends = runs.filter(({ status }) => status === "completed").length;

        return phase === "live" ? [[ends, runs.length - ends]] : [];
      });
    }).pipe(
      Effect.provide(scripted([paced([{ after: 0, text: snapshot }, ...parts])]).layer),
    );

  it.live("comes at once when the run ends", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* states(
          { after: 60, text: ended(run.id, 4) },
          { after: 30, text: queued },
        ),
        [
          [0, 1],
          [1, 0],
          [1, 1],
        ],
      );
    }),
  );

  it.live("is shared by runs that end in a row", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* states({
          after: 60,
          text: ended(run.id, 4) + ended("run-b", 5) + ended("run-c", 6) + queued,
        }),
        [
          [0, 1],
          [1, 0],
          [3, 1],
        ],
      );
    }),
  );
});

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

/** What the tab sends for one cell on Shift+Enter: the code, then its run and the save. */
const writing = Notebook.Write.make({
  target,
  cell: { id: "growth", code: "growth = 0.09", name: "_", config: { column: 2 } },
  base: "etag-1",
  key: "job",
}).effect;
const settling = Notebook.Settle.make({
  target,
  cells: [{ id: "growth", etag: "etag-2" }],
  document: "doc-2",
  key: "job",
}).effect;

describe("Notebook.Write", () => {
  it.effect("replaces the whole cell without waiting for the stream", () => {
    const host = scripted([taken]);

    return Effect.gen(function* () {
      const accepted = yield* writing;
      assert.deepStrictEqual(accepted.cells, [
        { id: "growth", etag: "etag-2", version: 2 },
      ]);
      assert.deepStrictEqual(sent(host.requests), ["POST /edits"]);
      assert.deepStrictEqual(JSON.parse(host.requests[0]?.body ?? "{}").changes, [
        {
          kind: "replace_cell",
          base_etag: "etag-1",
          cell: {
            id: "growth",
            code: "growth = 0.09",
            name: "_",
            config: { column: 2 },
          },
        },
      ]);
    }).pipe(Effect.provide(host.layer));
  });
});

describe("Notebook.Settle", () => {
  it.effect("runs the revision an edit wrote, then saves that document", () => {
    const host = scripted([() => json(202, run), stored]);

    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* settling, { run: null, save: null });
      assert.deepStrictEqual(sent(host.requests), ["POST /runtime/runs", "POST /save"]);
      assert.deepStrictEqual(JSON.parse(host.requests[0]?.body ?? "{}").cells, [
        { id: "growth", etag: "etag-2" },
      ]);
      assert.strictEqual(host.requests[1]?.headers.get("if-match"), '"doc-2"');
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("leaves the save to whoever changed the cell before its run", () => {
    const host = scripted([
      () =>
        problem(412, "urn:marimo:problem:precondition-failed", "Precondition failed", {
          index: 0,
          cell: cell("growth", "growth = 0.1"),
          document: document("doc-3", null),
        }),
    ]);

    return Effect.gen(function* () {
      const done = yield* settling;
      assert.strictEqual(done.run?.status, 412);
      assert.isNull(done.save);
      assert.strictEqual(sent(host.requests).at(-1), "POST /runtime/runs");
    }).pipe(Effect.provide(host.layer));
  });
});

/** A page of the tab with this storage, until its scope closes. */
const load = (host: ReturnType<typeof scripted>, tab: TabStorage.WebStorage) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(host.layer, scope);
    return { context, close: Scope.close(scope, Exit.void) };
  }).pipe(Effect.provideService(TabStorage.TabStorage, tab));
const keysOf = (host: ReturnType<typeof scripted>) =>
  host.requests.flatMap(({ method, headers }) =>
    method === "POST" ? [headers.get("idempotency-key")] : [],
  );

const ask = (key: string) =>
  Notebook.Settle.make({
    target,
    cells: [{ id: "growth", etag: "etag-2" }],
    document: null,
    key,
  }).effect;
const unanswered = () => new Response("{}", { status: 502 });

describe("a page that loads again", () => {
  it.live("sends a request again under the key the host knows it by", () =>
    Effect.gen(function* () {
      const tab = storage();
      const before = scripted([
        unanswered,
        unanswered,
        unanswered,
        unanswered,
        () => new Promise<Response>(() => {}),
      ]);
      const first = yield* load(before, tab);
      // Nobody knows whether the first run landed, so the second takes its key.
      yield* ask("job1").pipe(Effect.provide(first.context));
      yield* Effect.forkChild(ask("job2").pipe(Effect.provide(first.context)));
      yield* Effect.promise(() =>
        vi.waitFor(() => assert.strictEqual(before.requests.length, 5)),
      );
      yield* first.close;

      const after = scripted([() => json(202, run)]);
      const second = yield* load(after, tab);
      yield* ask("job2").pipe(Effect.provide(second.context));
      assert.deepStrictEqual(
        new Set([...keysOf(before), ...keysOf(after)]),
        new Set(["job1-run"]),
      );
      yield* second.close;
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
