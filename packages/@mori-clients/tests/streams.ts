/**
 * A scripted host for tests of the client on the test clock.
 *
 * @module
 */
import type { Clock } from "effect";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { Client } from "../src/Client.ts";

/** One server-sent event. */
export const frame = (event: string, data: unknown, id?: string) =>
  `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** A connection to an event stream that the test writes and ends. */
interface Connection {
  readonly cursor: string | null;
  readonly send: (...frames: ReadonlyArray<string>) => void;
  readonly end: () => void;
}

const turn = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    }),
);

/** Lets the fetches and streams that wait on promises come to rest. */
export const flush = Effect.repeat(turn, { times: 20 });

/** Moves the test clock on in steps, so work that waits on both clocks proceeds. */
export const pass = (seconds: number, step = 0.25) =>
  Effect.forEach(
    Array.from({ length: Math.ceil(seconds / step) }),
    () => Effect.andThen(TestClock.adjust(`${step} seconds`), turn),
    { discard: true },
  );

const url = "http://127.0.0.1:2718/api/marimo/v1";

/** A client on the test clock that sends its requests to `fetch`. */
export const clientOf = (fetch: typeof globalThis.fetch, sessionId = "me") =>
  Effect.map(
    TestClock.testClockWith((clock) => Effect.succeed<Clock.Clock>(clock)),
    (clock) => new Client(url, { fetch, sessionId, clock }),
  );

/** A client whose event streams are the `connections` it opens, in order. */
export const streaming = Effect.gen(function* () {
  const connections: Array<Connection> = [];
  const encoder = new TextEncoder();
  const client = yield* clientOf((_input, init) =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            connections.push({
              cursor: new Headers(init?.headers).get("last-event-id"),
              send: (...frames) => {
                for (const text of frames) {
                  controller.enqueue(encoder.encode(text));
                }
              },
              end: () => controller.close(),
            });
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    ),
  );
  return { client, connections };
});

const time = "2026-12-23T12:00:00Z";
const settings = {
  column: null,
  disabled: false,
  hide_code: false,
  expand_output: false,
};

/** The frames of a document with one cell per id, up to its `document`. */
export const documentOf = (...ids: ReadonlyArray<string>) => [
  frame("notebook", {
    notebook: {
      id: "n1",
      project_id: "p1",
      path: null,
      name: "Revenue",
      operations: ["notebook.edit"],
      modified_at: null,
    },
  }),
  ...ids.map((id) =>
    frame("cell", {
      cell: {
        id,
        notebook_id: "n1",
        code: `${id} = 1`,
        name: "_",
        config: settings,
        etag: `etag-${id}`,
        code_fingerprint: `fp-${id}`,
        version: 1,
      },
    }),
  ),
  frame("document", {
    document: {
      notebook_id: "n1",
      order: ids,
      app_config: {},
      etag: `doc-${ids.join("-")}`,
      saved_etag: null,
      order_etag: "order",
      app_config_etag: "config",
      version: 1,
    },
  }),
];

/** A run of cell `a`, as a host's `run` event carries it. */
export const run = (
  id: string,
  origin: unknown = { kind: "cells", cell_ids: ["a"] },
) => ({
  id,
  notebook_id: "n1",
  runtime_id: "rt1",
  origin,
  created_at: time,
  state: { status: "queued" },
});

/** A completed execution of cell `a` that ended with `outcome`. */
export const ended = (id: string, outcome: unknown) => ({
  id,
  run_id: "r1",
  runtime_id: "rt1",
  caused_by_id: null,
  cell_id: "a",
  code_fingerprint: "fp-a",
  created_at: time,
  state: {
    status: "completed",
    started_at: time,
    completed_at: time,
    outcome,
    depends_on: {},
  },
});
