import * as NodeTimers from "node:timers/promises";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Result } from "effect";
import * as Session from "../src/Session.ts";
import { clientOf, flush, frame, pass } from "./streams.ts";

const time = "2026-12-23T12:00:00Z";
const outcomes = {
  stopped: { kind: "stopped" },
  failed: { kind: "failed", message: "No kernel" },
};
const states = {
  starting: { status: "starting", message: null },
  ready: { status: "ready", started_at: time },
  stopping: { status: "stopping" },
  stopped: { status: "ended", ended_at: time, outcome: outcomes.stopped },
  failed: { status: "ended", ended_at: time, outcome: outcomes.failed },
};
const runtime = (id: string, state: keyof typeof states) => ({
  id,
  notebook_id: "n1",
  marimo_version: null,
  created_at: time,
  state: states[state],
});

const notebook = frame("notebook", {
  notebook: {
    id: "n1",
    project_id: "p1",
    path: null,
    name: "Revenue",
    operations: ["runtime.start"],
    modified_at: null,
  },
});
const shows = (id: string, state: keyof typeof states) =>
  frame("runtime", { runtime: runtime(id, state) }, "2");
const removes = (id: string) => frame("runtime.removed", { id }, "2");

/** A session whose stream the test writes, and whose starts `answer` settles. */
const opened = (
  answer: () => Promise<Response>,
  snapshot: ReadonlyArray<string> = [],
  /** How long each of the session's waits lasts, in milliseconds, when not its own. */
  limit?: number,
  options: Session.RuntimeOptions = {},
) =>
  Effect.gen(function* () {
    let events: ReadableStreamDefaultController<Uint8Array> | undefined;
    const starts: Array<string> = [];
    const down = { current: false };
    const client = yield* clientOf((_input, init) => {
      const key = new Headers(init?.headers).get("idempotency-key");
      if (key !== null) {
        starts.push(key);
        return answer();
      }
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          events = controller;
        },
      });
      return down.current
        ? Promise.resolve(new Response(null, { status: 502 }))
        : Promise.resolve(
            new Response(body, { headers: { "content-type": "text/event-stream" } }),
          );
    });
    const session = yield* Effect.acquireRelease(
      Effect.sync(() => new Session.NotebookSession(client.notebook("n1"))),
      (held) => Effect.sync(() => held.close()),
    );
    if (limit !== undefined) {
      const waitFor = session.waitFor.bind(session);
      session.waitFor = (check, _timeout, signal) => waitFor(check, limit, signal);
    }
    yield* flush;
    const send = (...frames: ReadonlyArray<string>) =>
      Effect.andThen(
        Effect.sync(() => events?.enqueue(new TextEncoder().encode(frames.join("")))),
        flush,
      );
    yield* send(notebook, ...snapshot, frame("ready", {}, "1"));
    const waiting = yield* Effect.forkChild(
      Effect.result(Session.readyRuntime(session, options)),
    );
    yield* flush;
    const outcome = Effect.map(
      Fiber.join(waiting),
      Result.match({
        onSuccess: (found) => found?.id ?? null,
        onFailure: ({ message }) => message,
      }),
    );
    /** Breaks the connection, and answers for the host with 502 while it is `out`. */
    const drop = (out: boolean) =>
      Effect.andThen(
        Effect.sync(() => {
          down.current = out;
          events?.close();
        }),
        flush,
      );
    return { session, send, drop, starts, outcome, waiting };
  });

const accepts = (id: string) => () =>
  Promise.resolve(Response.json(runtime(id, "starting"), { status: 202 }));
const conflicts = () =>
  Promise.resolve(
    Response.json(
      { type: "urn:marimo:problem:conflict", title: "Conflict", status: 409 },
      { status: 409, headers: { "content-type": "application/problem+json" } },
    ),
  );
const loses = () => Promise.reject(new TypeError("fetch failed"));

describe("readyRuntime while another client acts", () => {
  it.effect("starts a runtime once the one that is stopping has ended", () =>
    Effect.gen(function* () {
      const { send, starts, outcome } = yield* opened(accepts("rt2"), [
        shows("rt1", "stopping"),
      ]);
      assert.strictEqual(starts.length, 0);
      yield* send(shows("rt1", "stopped"));
      assert.strictEqual(starts.length, 1);
      yield* send(removes("rt1"), shows("rt2", "starting"), shows("rt2", "ready"));

      assert.strictEqual(yield* outcome, "rt2");
    }),
  );

  it.effect("takes the runtime a restart puts in place of the one it stops", () =>
    Effect.gen(function* () {
      const { send, outcome } = yield* opened(accepts("rt2"), [
        shows("rt1", "stopping"),
      ]);
      yield* send(shows("rt1", "stopped"), removes("rt1"), shows("rt2", "starting"));
      yield* send(shows("rt2", "ready"));

      assert.strictEqual(yield* outcome, "rt2");
    }),
  );

  it.effect("joins a start whose conflict arrives before its runtime", () =>
    Effect.gen(function* () {
      const { send, outcome } = yield* opened(conflicts);
      yield* send(shows("rt1", "starting"));
      yield* send(shows("rt1", "ready"));

      assert.strictEqual(yield* outcome, "rt1");
    }),
  );

  it.live("reports a conflict that no runtime explains", () =>
    Effect.gen(function* () {
      const { outcome } = yield* opened(conflicts);

      assert.strictEqual(yield* outcome, "Conflict");
    }),
  );

  it.effect("goes on with the runtime of a start whose answer was lost", () =>
    Effect.gen(function* () {
      const { send, outcome } = yield* opened(loses);
      yield* send(shows("rt1", "starting"));
      yield* pass(8);
      yield* send(shows("rt1", "ready"));

      assert.strictEqual(yield* outcome, "rt1");
    }),
  );

  it.effect("reports why a runtime it waited for failed", () =>
    Effect.gen(function* () {
      const { send, outcome } = yield* opened(accepts("rt1"));
      yield* send(shows("rt1", "starting"), shows("rt1", "failed"));

      assert.strictEqual(yield* outcome, "No kernel");
    }),
  );
});

describe("how long readyRuntime waits", () => {
  const limit = 40;
  const starting = [shows("rt1", "starting")];
  const windows = (count: number) =>
    Effect.promise(() => NodeTimers.setTimeout(count * limit));

  it.effect("goes on for as long as the host shows the runtime starting", () =>
    Effect.gen(function* () {
      const { send, outcome } = yield* opened(accepts("rt1"), starting, limit);
      yield* windows(4);
      yield* send(shows("rt1", "ready"));

      assert.strictEqual(yield* outcome, "rt1");
    }),
  );

  it.effect("goes on over a connection that broke for a moment", () =>
    Effect.gen(function* () {
      const { send, drop, outcome } = yield* opened(accepts("rt1"), starting, 400);
      yield* Effect.promise(() => NodeTimers.setTimeout(300));
      yield* drop(false);
      // The wait's window ends here, while the session is still connecting.
      yield* Effect.promise(() => NodeTimers.setTimeout(200));
      yield* pass(1);
      yield* send(shows("rt1", "starting"), frame("ready", {}, "3"));
      yield* send(shows("rt1", "ready"));

      assert.strictEqual(yield* outcome, "rt1");
    }),
  );

  it.effect("ends once a host is out of reach", () =>
    Effect.gen(function* () {
      const { drop, outcome } = yield* opened(accepts("rt1"), starting, limit);
      yield* drop(true);

      assert.include(yield* outcome, "Could not confirm runtime readiness");
    }),
  );

  it.effect("ends at once when a restarted host has no runtime", () =>
    Effect.gen(function* () {
      const { send, drop, outcome } = yield* opened(accepts("rt1"), starting);
      yield* drop(false);
      yield* pass(1);
      yield* send(frame("reset", {}), notebook, frame("ready", {}, "1"));

      assert.include(yield* outcome, "ended before it became ready");
    }),
  );

  it.effect("keeps to a timeout its caller chose", () =>
    Effect.gen(function* () {
      const { outcome } = yield* opened(accepts("rt1"), starting, undefined, {
        timeout: limit,
      });

      assert.include(yield* outcome, `Timed out after ${limit}ms`);
    }),
  );

  it.effect("ends with its caller", () =>
    Effect.gen(function* () {
      const { session, waiting } = yield* opened(accepts("rt1"), starting, limit);
      let waits = 0;
      const waitFor = session.waitFor;
      yield* Fiber.interrupt(waiting);
      session.waitFor = (...wait) => {
        waits += 1;
        return waitFor(...wait);
      };
      yield* windows(3);

      assert.strictEqual(waits, 0);
    }),
  );
});
