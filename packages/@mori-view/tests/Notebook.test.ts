import type * as Protocol from "@mori/protocol/Schemas";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Redacted } from "effect";
import * as Gateway from "../src/Gateway.ts";
import * as Notebook from "../src/Notebook.ts";
import * as Snapshot from "../src/Snapshot.ts";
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

/** A gateway whose host answers each request with the next scripted response. */
const scripted = (answers: ReadonlyArray<() => Response>) => {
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
      Notebook.Save.layer,
      Notebook.Reply.layer,
    ).pipe(
      Layer.provide(
        Gateway.layer({ origin: "http://127.0.0.1:2780", identity: "tab", fetch }),
      ),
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
                        operations: ["runtime.start"],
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
          frame("runtime", { runtime: { ...runtime, state: { status: "ready" } } }, 3),
        );
        const id = yield* Fiber.join(running);

        assert.strictEqual(id, "run1");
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

describe("Notebook.Edit", () => {
  it.effect(
    "keeps a cell's settings and returns the etags the host gave the edit",
    () => {
      const hidden = Snapshot.fromState(
        state({
          cells: [cell("growth", "growth = 0.08", "_", { disabled: true, column: 2 })],
          graph: {},
        }),
      ).cells[0];
      const host = scripted([
        () =>
          json(200, {
            document: document("doc-2", "doc-1"),
            cells: { growth: { etag: "etag-2", code_fingerprint: "fp-2", version: 2 } },
          }),
      ]);

      return Effect.gen(function* () {
        assert.isDefined(hidden);
        const accepted = yield* Notebook.Edit.make({
          target,
          changes: [Notebook.replace(hidden, "growth = 0.09")],
        }).effect;

        assert.deepStrictEqual(accepted, {
          document: "doc-2",
          cells: [{ id: "growth", etag: "etag-2" }],
        });
        assert.deepStrictEqual(JSON.parse(host.requests[0]?.body ?? "{}"), {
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
    const growth = Snapshot.fromState(
      state({ cells: [cell("growth", "growth = 0.08")], graph: {} }),
    ).cells[0];
    const host = scripted([
      () =>
        problem(412, "urn:marimo:problem:precondition-failed", "Precondition failed", {
          index: 0,
          cell: cell("growth", "growth = 0.1"),
          document: document("doc-2", null),
        }),
    ]);

    return Effect.gen(function* () {
      assert.isDefined(growth);
      const error = yield* Notebook.Edit.make({
        target,
        changes: [Notebook.replace(growth, "growth = 0.09", "etag-draft-base")],
      }).effect.pipe(Effect.flip);

      assert.strictEqual(error.status, 412);
      assert.strictEqual(error.cell, "growth");
      assert.strictEqual(error.current, "etag-growth = 0.1");
      assert.strictEqual(
        JSON.parse(host.requests[0]?.body ?? "{}").changes[0].base_etag,
        "etag-draft-base",
      );
    }).pipe(Effect.provide(host.layer));
  });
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
