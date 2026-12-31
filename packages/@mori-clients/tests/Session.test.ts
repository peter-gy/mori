import { assert, describe, it, vi } from "@effect/vitest";
import { Clock, Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  Client,
  EventUnreadable,
  NotebookRemoved,
  StreamRefused,
} from "../src/Client.ts";
import * as Freshness from "../src/Freshness.ts";
import * as Session from "../src/Session.ts";
import {
  clientOf,
  documentOf,
  ended,
  flush,
  frame,
  pass,
  run,
  streaming,
} from "./streams.ts";

const open = Effect.gen(function* () {
  const { client, connections } = yield* streaming;
  const session = yield* Effect.acquireRelease(
    Effect.sync(() => new Session.NotebookSession(client.notebook("n1"))),
    (opened) => Effect.sync(() => opened.close()),
  );
  yield* flush;
  return { client, connections, session };
});

const listed = (id: string) =>
  frame("notebook", {
    notebook: {
      id,
      project_id: "p1",
      path: null,
      name: id,
      operations: [],
      modified_at: null,
    },
  });

const ready = (id: string) => frame("ready", {}, id);
const cells = (session: Session.NotebookSession) => [...session.state.cells.keys()];

describe("events of a newer host", () => {
  it.effect("keeps kinds of run origin and outcome this version does not know", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(
        frame("run", { run: run("r1", { kind: "schedule", cron: "0 9 * * *" }) }),
        frame("execution", {
          execution: ended("e1", { kind: "timed-out", limit: 60 }),
        }),
        ready("1"),
      );
      yield* flush;

      const state = session.state;
      assert.strictEqual(state.phase, "live");
      assert.deepStrictEqual(state.runs.get("r1")?.origin, {
        kind: "unknown",
        name: "schedule",
      });
      const execution = state.executions.get("e1")?.state;
      assert.deepStrictEqual(
        execution?.status === "completed" ? execution.outcome : undefined,
        { kind: "unknown", name: "timed-out" },
      );
    }),
  );

  it.effect("ends the stream once at an event it cannot read, and names it", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(...documentOf("a"), ready("1"));
      yield* flush;
      // A known kind without the cells it must name.
      connections[0]?.send(frame("run", { run: run("r1", { kind: "cells" }) }, "2"));
      yield* flush;
      yield* pass(60, 5);

      assert.strictEqual(connections.length, 1);
      assert.strictEqual(session.state.status, "closed");
      assert.isTrue(Schema.is(EventUnreadable)(session.error));
      assert.include(session.error, { event: "run" });
      assert.deepStrictEqual(cells(session), ["a"]);
    }),
  );
});

/** An execution with an image of so many characters. */
const output = (characters: number) =>
  frame("execution", {
    execution: {
      ...ended("e1", { kind: "succeeded" }),
      outputs: [{ image: "x".repeat(characters) }],
    },
  });
const mebi = 1024 * 1024;

describe("large events", () => {
  it.effect("reads an output of many megabytes", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      const large = output(24 * mebi);
      connections[0]?.send(large.slice(0, -2), large.slice(-2), ready("1"));
      yield* flush;

      assert.strictEqual(session.state.phase, "live");
      assert.isTrue(session.state.executions.has("e1"));
    }),
  );

  it.effect("ends the stream at an event above the limit, and says so", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(...documentOf("a"), ready("1"));
      yield* flush;
      const large = output(64 * mebi);
      connections[0]?.send(large.slice(0, -2), large.slice(-2));
      yield* flush;
      yield* pass(60);

      assert.lengthOf(connections, 1);
      assert.strictEqual(session.state.status, "closed");
      assert.isTrue(Schema.is(EventUnreadable)(session.error));
      assert.include(session.error, { event: null });
      assert.deepStrictEqual(cells(session), ["a"]);
    }),
  );
});

describe("lost connections", () => {
  it.effect("retries an unreachable host with waits that grow to five seconds", () =>
    Effect.gen(function* () {
      let tries = 0;
      const client = yield* clientOf(() => {
        tries += 1;
        return Promise.reject(new TypeError("fetch failed"));
      });
      const session = new Session.NotebookSession(client.notebook("n1"));
      yield* flush;
      yield* pass(2);
      const early = tries;
      yield* pass(60);
      const minute = tries - early;
      session.close();

      assert.isAtLeast(early, 3);
      assert.isAtMost(early, 5);
      // Five seconds apart, give or take the jitter.
      assert.isAtLeast(minute, 10);
      assert.isAtMost(minute, 17);
      assert.isUndefined(session.error);
    }),
  );

  it.effect.each([
    ["accepts a connection and never answers", undefined],
    ["refuses it and never ends the refusal", 503],
  ] as const)("connects again when a host %s", ([, status]) =>
    Effect.gen(function* () {
      let tries = 0;
      const client = yield* clientOf((_input, init) => {
        tries += 1;
        if (tries > 1) {
          return Promise.resolve(
            new Response([...documentOf("a"), ready("1")].join(""), {
              headers: { "content-type": "text/event-stream" },
            }),
          );
        }
        return status === undefined
          ? new Promise((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(new Error("gone")));
            })
          : Promise.resolve(new Response(new ReadableStream(), { status }));
      });
      const session = new Session.NotebookSession(client.notebook("n1"));
      yield* flush;
      yield* pass(50, 1);

      assert.isAtLeast(tries, 2);
      assert.deepStrictEqual(cells(session), ["a"]);
      session.close();
    }),
  );

  it.effect.each([502, 503, 504])("waits for a host behind a %i", (status) =>
    Effect.gen(function* () {
      let tries = 0;
      let up = false;
      const client = yield* clientOf(() => {
        tries += 1;
        return Promise.resolve(
          up
            ? new Response([...documentOf("a"), ready("1")].join(""), {
                headers: { "content-type": "text/event-stream" },
              })
            : new Response(null, { status }),
        );
      });
      const session = new Session.NotebookSession(client.notebook("n1"));
      yield* flush;
      yield* pass(60);
      assert.isAtLeast(tries, 12);
      assert.isAtMost(tries, 22);
      assert.strictEqual(session.state.status, "connecting");
      assert.isUndefined(session.error);

      up = true;
      yield* pass(6);
      assert.deepStrictEqual(cells(session), ["a"]);
      session.close();
    }),
  );

  it.effect("waits for a host its gateway lost, and shows the notebook meanwhile", () =>
    Effect.gen(function* () {
      let tries = 0;
      const client = yield* clientOf(() => {
        tries += 1;
        return Promise.resolve(
          tries === 1
            ? new Response([...documentOf("a"), ready("1")].join(""), {
                headers: { "content-type": "text/event-stream" },
              })
            : Response.json(
                { code: "host-unavailable", error: "Gone" },
                { status: 404 },
              ),
        );
      });
      const session = new Session.NotebookSession(client.notebook("n1"));
      yield* flush;
      yield* pass(30);

      assert.isAtLeast(tries, 6);
      assert.isUndefined(session.error);
      assert.strictEqual(session.state.status, "connecting");
      assert.strictEqual(session.state.phase, "replay");
      assert.deepStrictEqual(cells(session), ["a"]);
      session.close();
    }),
  );

  it.effect("waits for the session a gateway asks for once it started again", () =>
    Effect.gen(function* () {
      let hasSession = true;
      let tries = 0;
      const client = yield* clientOf(() => {
        tries += 1;
        return Promise.resolve(
          hasSession
            ? new Response([...documentOf("a"), ready("1")].join(""), {
                headers: { "content-type": "text/event-stream" },
              })
            : Response.json({ code: "session-required" }, { status: 401 }),
        );
      });
      const session = new Session.NotebookSession(client.notebook("n1"));
      yield* flush;
      hasSession = false;
      yield* pass(30);

      assert.isAtLeast(tries, 6);
      assert.isUndefined(session.error);
      assert.strictEqual(session.state.status, "connecting");
      assert.deepStrictEqual(cells(session), ["a"]);
      session.close();
    }),
  );

  it.effect("stops after a fourth failure of the host itself in a row", () =>
    Effect.gen(function* () {
      let tries = 0;
      const client = yield* clientOf(() => {
        tries += 1;
        return Promise.resolve(new Response(null, { status: 500 }));
      });
      const session = new Session.NotebookSession(client.notebook("n1"));
      yield* flush;
      yield* pass(10);

      assert.strictEqual(tries, 4);
      assert.isTrue(Schema.is(StreamRefused)(session.error));
    }),
  );

  it.effect("tells a caller that waited too long why the host is out of reach", () =>
    Effect.gen(function* () {
      const client = yield* clientOf(() =>
        Promise.resolve(new Response(null, { status: 503 })),
      );
      const session = new Session.NotebookSession(client.notebook("n1"));
      const error = yield* Effect.flip(
        Effect.tryPromise({
          try: () => session.waitFor((state) => state.phase === "live", 50),
          catch: (cause) => cause,
        }),
      );
      session.close();

      assert.include(error, { status: 503 });
    }),
  );

  it.effect("ends with the reason a host gives for a refusal", () =>
    Effect.gen(function* () {
      const type = "urn:marimo:problem:not-found";
      const client = yield* clientOf(() =>
        Promise.resolve(
          Response.json({ type, title: "Not found", status: 404 }, { status: 404 }),
        ),
      );
      const session = new Session.NotebookSession(client.notebook("n1"));
      yield* flush;

      assert.include(session.error, { status: 404, reason: type });
    }),
  );

  /** A host whose answer to each request begins after the next of `waits`, in seconds. */
  const slow = Effect.fnUntraced(function* (waits: ReadonlyArray<number>) {
    /** What became of each request. */
    const asked: Array<"open" | "answered" | "given up"> = [];
    const clock = yield* TestClock.testClockWith((clock) => Effect.succeed(clock));
    const client = yield* clientOf((_input, init) => {
      const at = asked.push("open") - 1;
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          if (asked[at] === "open") {
            asked[at] = "given up";
            reject(new DOMException("Aborted", "AbortError"));
          }
        });
        void Effect.runPromise(
          Effect.sleep(`${waits[at] ?? 0} seconds`).pipe(
            Effect.provideService(Clock.Clock, clock),
          ),
        ).then(() => {
          if (asked[at] === "open") {
            asked[at] = "answered";
            resolve(
              new Response([...documentOf("a"), ready("1")].join(""), {
                headers: { "content-type": "text/event-stream" },
              }),
            );
          }
        });
      });
    });
    return { client, asked };
  });

  it.effect(
    "asks again after ten seconds when a notebook's stream gets no answer",
    () =>
      Effect.gen(function* () {
        const { client, asked } = yield* slow([1_000_000]);
        const session = new Session.NotebookSession(client.notebook("n1"));
        yield* pass(9);
        assert.deepStrictEqual(asked, ["open"]);
        yield* pass(2);

        assert.deepStrictEqual(asked.slice(0, 2), ["given up", "answered"]);
        assert.deepStrictEqual(cells(session), ["a"]);
        session.close();
      }),
  );

  it.effect("reaches a host that takes half a minute to begin each answer", () =>
    Effect.gen(function* () {
      const { client, asked } = yield* slow([30, 30, 30]);
      const session = new Session.NotebookSession(client.notebook("n1"));
      // Ten seconds, then twenty, then up to forty.
      yield* pass(64);

      assert.deepStrictEqual(asked.slice(0, 3), ["given up", "given up", "answered"]);
      assert.deepStrictEqual(cells(session), ["a"]);
      session.close();
    }),
  );

  it.effect("waits for a catalog that a host indexes before it answers", () =>
    Effect.gen(function* () {
      const { client, asked } = yield* slow([40]);
      const session = new Session.HostSession(client);
      yield* pass(39);
      assert.deepStrictEqual(asked, ["open"]);
      session.close();
    }),
  );

  it.effect("resumes a dropped stream from its cursor", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(...documentOf("a"), ready("7"));
      yield* flush;
      connections[0]?.end();
      yield* flush;

      assert.strictEqual(session.state.status, "connecting");
      assert.strictEqual(session.state.phase, "replay");
      yield* pass(1);
      assert.strictEqual(connections[1]?.cursor, "7");
    }),
  );
});

describe("a removed notebook", () => {
  it.effect("ends for good once the host ends its stream", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(
        ...documentOf("a"),
        ready("1"),
        frame("notebook.removed", { id: "n1" }, "2"),
      );
      connections[0]?.end();
      yield* flush;
      yield* pass(30, 5);

      assert.strictEqual(connections.length, 1);
      assert.isTrue(Schema.is(NotebookRemoved)(session.error));
      assert.isNull(session.state.notebook);
    }),
  );
});

describe("reset", () => {
  it.effect("shows the last complete notebook until the new snapshot is ready", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(...documentOf("a", "b"), ready("1"));
      yield* flush;
      const seen: Array<string> = [];
      session.subscribe(() => {
        const { state } = session;
        seen.push(`${state.phase} ${[...state.cells.keys()].join()}`);
      });

      connections[0]?.send(frame("reset", {}));
      yield* flush;
      assert.isNull(session.cursor);
      connections[0]?.send(...documentOf("b", "c"));
      yield* flush;
      connections[0]?.send(ready("9"));
      yield* flush;

      assert.deepStrictEqual([...new Set(seen)], ["replay a,b", "live b,c"]);
      assert.strictEqual(session.cursor, "9");
    }),
  );

  it.effect("keeps showing it when the connection drops before the snapshot ends", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(...documentOf("a", "b"), ready("1"));
      yield* flush;
      connections[0]?.send(frame("reset", {}), ...documentOf("c"));
      connections[0]?.end();
      yield* flush;
      yield* pass(1);

      assert.isNull(connections[1]?.cursor ?? null);
      assert.strictEqual(session.state.phase, "replay");
      assert.deepStrictEqual(cells(session), ["a", "b"]);
      connections[1]?.send(...documentOf("d"), ready("3"));
      yield* flush;
      assert.strictEqual(session.state.phase, "live");
      assert.deepStrictEqual(cells(session), ["d"]);
    }),
  );

  it.effect("never shows half of an edit whose rest was lost", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(...documentOf("a"), ready("1"));
      yield* flush;
      const shown = new Set<string>();
      session.subscribe(() => {
        const { state } = session;
        shown.add(`${state.document?.etag} ${[...state.cells.keys()].join()}`);
      });
      // An edit adds a cell, and its document never arrives.
      const [, , added = ""] = documentOf("a", "b");
      connections[0]?.send(added);
      yield* flush;
      connections[0]?.end();
      yield* pass(1);
      connections[1]?.send(frame("reset", {}), ...documentOf("a", "b"));
      yield* flush;
      connections[1]?.send(ready("1"));
      yield* flush;

      assert.deepStrictEqual([...shown], ["doc-a a", "doc-a-b a,b"]);
    }),
  );

  it.effect("keeps showing the catalog while its new snapshot arrives", () =>
    Effect.gen(function* () {
      const { client, connections } = yield* streaming;
      const session = new Session.HostSession(client);
      yield* flush;
      connections[0]?.send(listed("n1"), ready("1"), frame("reset", {}), listed("n2"));
      yield* flush;

      assert.strictEqual(session.state.phase, "replay");
      assert.deepStrictEqual([...session.state.notebooks.keys()], ["n1"]);
      connections[0]?.send(ready("2"));
      yield* flush;
      assert.deepStrictEqual([...session.state.notebooks.keys()], ["n2"]);
      session.close();
    }),
  );

  it.effect("drops a notebook's engines when the catalog says they left", () =>
    Effect.gen(function* () {
      const { client, connections } = yield* streaming;
      const session = new Session.HostSession(client);
      const composite = { id: "n1", document_etag: "e1", engines: [] };
      yield* flush;
      connections[0]?.send(
        listed("n1"),
        frame("mori.composite", { "mori.composite": composite }),
        ready("1"),
      );
      yield* flush;

      assert.deepStrictEqual([...session.state.composites], [["n1", composite]]);
      connections[0]?.send(frame("mori.composite.removed", { id: "n1" }, "2"));
      yield* flush;
      assert.deepStrictEqual([...session.state.composites], []);
      session.close();
    }),
  );
});

describe("requests", () => {
  it.effect("finds the run of each request, also of several that share one", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(
        ready("1"),
        frame("run", { run: run("r1"), request_id: "me-1" }, "2"),
        // Another commit joined the run while it waited.
        frame("run", { run: run("r1"), request_id: "other-4" }, "3"),
        frame("run", { run: run("r2", { kind: "runtime" }) }, "4"),
        frame("run", { run: run("r3"), request_id: "me-2" }, "5"),
        frame("run.removed", { id: "r3" }, "6"),
      );
      yield* flush;

      assert.deepStrictEqual(
        [...session.state.requests],
        [
          ["me-1", "r1"],
          ["other-4", "r1"],
        ],
      );
    }),
  );
});

const created = (id: string, cursor?: string) => frame("run", { run: run(id) }, cursor);
const completed = (id: string, cursor?: string) =>
  frame(
    "run",
    {
      run: {
        ...run(id),
        state: {
          status: "completed",
          started_at: null,
          completed_at: "2026-12-23T12:00:01Z",
          outcome: { kind: "cancelled" },
        },
      },
    },
    cursor,
  );

/** What a wait came to, or `waiting`. */
const outcome = (session: Session.NotebookSession, id: string) => {
  const seen = { current: "waiting" };
  session.settled(id, 2 ** 30).then(
    (settled) => {
      seen.current = settled.state.status;
    },
    (error: unknown) => {
      seen.current = Schema.is(Session.RunLost)(error) ? "lost" : String(error);
    },
  );
  return seen;
};

describe("a wait for a run", () => {
  it.effect("goes on while the run's events are still to come", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(ready("1"));
      yield* flush;
      const waited = outcome(session, "r1");
      // A resync that was under way when the reply came may predate the run.
      connections[0]?.send(frame("reset", {}), ready("2"));
      yield* flush;
      assert.strictEqual(waited.current, "waiting");
      connections[0]?.send(created("r1", "3"), completed("r1", "4"));
      yield* flush;
      assert.strictEqual(waited.current, "completed");
    }),
  );

  it.effect("ends once a restarted host shows that it lost the run", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(ready("1"), created("r1", "2"));
      yield* flush;
      const waited = outcome(session, "r1");
      connections[0]?.end();
      yield* pass(1);
      connections[1]?.send(frame("reset", {}), ...documentOf("a"));
      yield* flush;
      assert.strictEqual(waited.current, "waiting");
      connections[1]?.send(ready("1"));
      yield* flush;
      assert.strictEqual(waited.current, "lost");
    }),
  );

  it.effect("ends for a run whose events the stream never showed", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(ready("1"));
      yield* flush;
      connections[0]?.end();
      yield* flush;
      const waited = outcome(session, "r1");
      yield* pass(1);
      connections[1]?.send(frame("reset", {}), ready("1"));
      yield* flush;
      assert.strictEqual(waited.current, "lost");
    }),
  );

  it.effect("ends for a run the host removed before or during the wait", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(
        ready("1"),
        created("r1", "2"),
        completed("r1", "3"),
        frame("run.removed", { id: "r1" }, "4"),
        created("r2", "5"),
      );
      yield* flush;
      const waits = [outcome(session, "r1"), outcome(session, "r2")];
      connections[0]?.send(frame("run.removed", { id: "r2" }, "6"));
      yield* flush;
      assert.deepStrictEqual(
        waits.map(({ current }) => current),
        ["lost", "lost"],
      );
    }),
  );

  it.live("asks the host about a run that nothing on the stream explains", () =>
    Effect.gen(function* () {
      const asked: Array<string | null> = [];
      const client = new Client("http://127.0.0.1:2718/api/marimo/v1", {
        fetch: (input, init) => {
          const { url } = new Request(input, init);
          const id = new URL(url).searchParams.get("run_id");
          asked.push(id);
          const frames =
            id === "r2"
              ? [created("r2"), ready("1")]
              : [...documentOf("a"), ready("1")];
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start: (controller) =>
                  controller.enqueue(new TextEncoder().encode(frames.join(""))),
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
          );
        },
      });
      const session = new Session.NotebookSession(client.notebook("n1"));
      yield* Effect.promise(() => session.ready);
      const waits = [outcome(session, "r1"), outcome(session, "r2")];
      yield* Effect.sleep("1500 millis");

      // The host still keeps the second run, whose events are on their way.
      assert.deepStrictEqual(
        waits.map(({ current }) => current),
        ["lost", "waiting"],
      );
      assert.deepStrictEqual(asked, [null, "r1", "r2"]);
      session.close();
    }),
  );

  it.effect("says nothing of a run the session does not follow", () =>
    Effect.gen(function* () {
      const { client, connections } = yield* streaming;
      const session = new Session.NotebookSession(client.notebook("n1"), {
        kinds: ["document"],
      });
      yield* flush;
      connections[0]?.send(ready("1"));
      connections[0]?.end();
      const waited = outcome(session, "r1");
      yield* pass(1);
      connections[1]?.send(ready("1"));
      yield* flush;
      assert.strictEqual(waited.current, "waiting");
      session.close();
    }),
  );
});

describe("a host that took another's address", () => {
  it.effect("leaves nothing of the first one's syntax", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      connections[0]?.send(
        ...documentOf("a"),
        frame("mori.syntax", {
          "mori.syntax": {
            notebook_id: "n1",
            document_etag: "doc-a",
            engine: "sql",
            language: "sql",
            cells: {},
          },
        }),
        ready("1"),
      );
      yield* flush;
      assert.strictEqual(session.state.syntax?.language, "sql");
      connections[0]?.send(frame("reset", {}), ...documentOf("a"), ready("1"));
      yield* flush;
      assert.isNull(session.state.syntax);
    }),
  );
});

describe("a closed session", () => {
  it.effect.each([
    ["while it connects", 0],
    ["while it waits to connect again", 0.1],
  ] as const)("asks for nothing more when it closes %s", ([, seconds]) =>
    Effect.gen(function* () {
      let asked = 0;
      const client = yield* clientOf(() => {
        asked += 1;
        return seconds === 0
          ? new Promise(() => {})
          : Promise.reject(new TypeError("fetch failed"));
      });
      const session = new Session.NotebookSession(client.notebook("n1"));
      yield* flush;
      yield* pass(seconds, 0.1);
      const before = asked;
      session.close();
      yield* pass(60, 1);

      assert.strictEqual(asked, before);
      assert.strictEqual(session.state.status, "closed");
      assert.isUndefined(session.error);
    }),
  );

  it.effect(
    "tells its listeners nothing of the events behind the one it closed at",
    () =>
      Effect.gen(function* () {
        const { connections, session } = yield* open;
        const seen: Array<string> = [];
        session.subscribe((event) => {
          if (event !== null) {
            seen.push(event.event);
            session.close();
          }
        });
        connections[0]?.send([...documentOf("a", "b"), ready("1")].join(""));
        yield* flush;

        assert.deepStrictEqual(seen, ["notebook"]);
      }),
  );
});

describe("a wait whose condition fails", () => {
  it.effect("rejects with the condition's own error", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      const waited = yield* Effect.forkChild(
        Effect.result(
          Effect.tryPromise({
            try: () =>
              session.waitFor((state) => {
                if (state.document !== null) {
                  throw new RangeError("No such cell");
                }
                return false;
              }, 200),
            catch: String,
          }),
        ),
      );
      yield* flush;
      connections[0]?.send(...documentOf("a"), ready("1"));
      const result = yield* Fiber.join(waited);

      assert.strictEqual(
        result._tag === "Failure" ? result.failure : "",
        "RangeError: No such cell",
      );
    }),
  );
});

/** An execution of cell `a` in `state`. */
const executed = (id: string, state: unknown) =>
  frame("execution", {
    execution: { ...ended(id, { kind: "succeeded" }), state },
  });

describe("a cell's old result published again behind the new one", () => {
  it.effect("gives way once the new one completes", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      const { state } = ended("e1", { kind: "succeeded" });
      connections[0]?.send(
        ...documentOf("a"),
        executed("e2", { status: "running", started_at: "2026-12-23T12:00:00Z" }),
        executed("e1", state),
        ready("1"),
      );
      yield* flush;
      const latest = () => Freshness.compute(session.state).get("a");
      assert.include(latest(), { status: "running", executionId: "e2" });
      connections[0]?.send(executed("e2", state));
      yield* flush;

      assert.include(latest(), { status: "current", executionId: "e2" });
    }),
  );
});

describe("the maps of a state", () => {
  it.effect("are copied once for each time somebody reads them", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;
      const ids = Array.from({ length: 300 }, (_, i) => `c${i}`);
      // Copying a map sets each of its entries again.
      using set = vi.spyOn(Map.prototype, "set");

      connections[0]?.send(...ids.flatMap((id) => documentOf(id)), ready("1"));
      yield* Effect.promise(() => session.ready);

      assert.strictEqual(session.state.cells.size, 300);
      assert.isBelow(set.mock.calls.length, 20 * ids.length);
    }),
  );

  it.effect("stay as they were once somebody read them, also within a snapshot", () =>
    Effect.gen(function* () {
      const { connections, session } = yield* open;

      connections[0]?.send(...documentOf("a"));
      yield* flush;
      const partial = session.state;

      connections[0]?.send(...documentOf("b"), ready("1"));
      yield* flush;
      const complete = session.state;

      connections[0]?.send(...documentOf("c"));
      yield* flush;

      assert.strictEqual(partial.phase, "snapshot");
      assert.deepStrictEqual(
        [partial, complete, session.state].map((state) => [...state.cells.keys()]),
        [["a"], ["a", "b"], ["a", "b", "c"]],
      );
    }),
  );
});
