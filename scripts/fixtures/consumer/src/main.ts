/**
 * Plays an application's day against its own host and prints what it saw as JSON.
 *
 * Every evaluation waits until the program lets it go, so each step finds the host in a
 * state it chose. Name another build of `Client.ts` as the argument to play with that one.
 *
 * @module
 */
import * as NodeAssert from "node:assert/strict";
import { Effect, Queue } from "effect";
import type * as Session from "mori/clients/Session";
import * as Records from "mori/core/Records";
import * as ChartHost from "./ChartHost.ts";
import * as Sandbox from "./Sandbox.ts";

const client: typeof import("./Client.ts") = await import(
  process.argv[2] ?? "./Client.ts"
);
const token = "secret";

/** The local sandbox, whose queries each wait for a permit once they arrived. */
const gated = Effect.gen(function* () {
  const arrived = yield* Queue.unbounded<string>();
  const permits = yield* Queue.unbounded<void>();
  const sandbox: Sandbox.Sandbox = {
    ...Sandbox.local,
    query: (code) =>
      Queue.offer(arrived, code).pipe(
        Effect.andThen(Queue.take(permits)),
        Effect.andThen(Sandbox.local.query(code)),
      ),
  };
  return {
    sandbox,
    /** The query of the next evaluation, once it waits. */
    arrival: Queue.take(arrived),
    /** Lets one evaluation go. */
    release: Queue.offer(permits, undefined),
  };
});

/** What a session holds of the document itself, leaving out who else is attached. */
const records = ({
  document,
  cells,
  runtime,
  runs,
  executions,
  outputs,
  variables,
}: Session.NotebookState) => ({
  document,
  cells,
  runtime,
  runs,
  executions,
  outputs,
  variables,
});

/** A `fetch` that fails while the network is away. */
const network = () => {
  let away = false;
  const send: typeof fetch = (input, init) =>
    away ? Promise.reject(new TypeError("Network away")) : fetch(input, init);
  return {
    fetch: send,
    set: (next: boolean) => {
      away = next;
    },
  };
};

const program = Effect.gen(function* () {
  const { sandbox, arrival, release } = yield* gated;
  const history: Array<Records.Written> = [];
  const { draft, url, disconnect } = yield* ChartHost.serve({
    sandbox,
    token,
    record: (written) => history.push(written),
  });
  const connection = { url, token };

  const follow = (to: Parameters<typeof client.follow>[0], id = "draft") =>
    Effect.acquireRelease(
      Effect.promise(() => client.follow(to, id)),
      (session) => Effect.sync(() => session.close()),
    );
  const line = network();
  const session = yield* follow({ ...connection, fetch: line.fetch });
  const write = (...edit: [name: "query" | "chart", code: string]) =>
    Effect.promise(() => client.write(session, ...edit));
  const run = Effect.promise(() => client.run(session));
  const settled = (runId: string) => Effect.promise(() => session.settled(runId));
  const shown = Effect.sync(() => client.show(session.state));
  /** Runs the document and answers what it then shows. */
  const evaluate = Effect.gen(function* () {
    const runId = yield* run;
    yield* arrival;
    yield* release;
    yield* settled(runId);
    return yield* shown;
  });

  // A result, and what an edit makes of it.
  const first = yield* evaluate;
  yield* write("query", "a 3");
  const edited = yield* shown;

  // A mistake in either cell, and its repair.
  yield* write("chart", "pie");
  const unknownMark = yield* evaluate;
  yield* write("chart", "bar");
  yield* write("query", "a three");
  const badRow = yield* evaluate;
  yield* write("query", "a 3");
  const repaired = yield* evaluate;

  // A run of the query alone draws nothing.
  const before = history.length;
  const queried = yield* Effect.promise(() => client.run(session, ["query"]));
  yield* arrival;
  yield* release;
  yield* settled(queried);
  const queryAlone = {
    drawn: history.slice(before).filter(({ event }) => event === "output").length,
    shown: yield* shown,
  };

  // Each run evaluates the document it was accepted with, whether an edit comes while it
  // is evaluated or while it waits for another run.
  yield* write("query", "a 4");
  const evaluated = yield* run;
  yield* arrival;
  yield* write("query", "a 5");
  const waiting = yield* run;
  yield* Effect.promise(() =>
    session.waitFor(({ runs }) => runs.get(waiting)?.state.status === "queued"),
  );
  yield* write("query", "a 9");
  yield* release;
  yield* settled(evaluated);
  const running = yield* shown;
  yield* arrival;
  yield* release;
  yield* settled(waiting);
  const queued = yield* shown;

  // A run ends while the sandbox works on it.
  const abandoned = yield* run;
  yield* arrival;
  yield* Effect.promise(() => session.client.cancel({ runId: abandoned }));
  const { state: cancelled } = yield* settled(abandoned);

  // The client loses its connection while runs complete, and then catches up.
  const seen: Array<string> = [];
  session.subscribe((event) => {
    if (event?.event === "output" && event.data.output.media !== null) {
      seen.push(event.data.output.media.data);
    }
  });
  const recorded = history.length;
  line.set(true);
  yield* disconnect;
  yield* Effect.promise(() => session.waitFor(({ status }) => status === "connecting"));
  const colleague = yield* follow(connection);
  let last = "";
  for (const query of ["a 6", "a 7", "a 8"]) {
    last = yield* Effect.promise(async () => {
      await client.write(colleague, "query", query);
      return client.run(colleague);
    });
    yield* arrival;
    yield* release;
    yield* draft.awaitRun(last);
  }
  line.set(false);
  yield* settled(last);
  yield* Effect.promise(() => session.waitFor(({ phase }) => phase === "live"));
  const fresh = yield* follow(connection);
  NodeAssert.deepEqual(records(session.state), records(fresh.state));
  const drawn = history
    .slice(recorded)
    .flatMap((written) => Records.recordOf("output", written)?.media?.data ?? []);

  // What the host refuses, whatever a client sends.
  const published = yield* follow(connection, "published");
  const send = (method: string, path: string, body?: object, secret = token) =>
    Effect.promise(async () => {
      const response = await fetch(`${url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${secret}`,
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      const problem: unknown = await response.json();
      return `${response.status} ${String(Reflect.get(Object(problem), "type"))}`;
    });
  const cells = [{ id: "chart" }];
  const refused = {
    create: yield* send("POST", "/notebooks", { project_id: "charts", name: "new" }),
    delete: yield* send("DELETE", "/notebooks/draft"),
    save: yield* send("POST", "/notebooks/draft/save", {}),
    emit: yield* send("POST", "/notebooks/draft/emit", { type: "app.note", data: 1 }),
    execute: yield* send("POST", "/notebooks/draft/runtime/execute", { code: "a 9" }),
    stop: yield* send("DELETE", "/notebooks/draft/runtime"),
    addCell: yield* send("POST", "/notebooks/draft/edits", {
      changes: [{ kind: "create_cell", cell: { id: "note", code: "" } }],
    }),
    runPublished: yield* send("POST", "/notebooks/published/runtime/runs", { cells }),
    wrongToken: yield* send(
      "POST",
      "/notebooks/draft/runtime/runs",
      { cells },
      "wrong",
    ),
    wrongTokenStream: yield* Effect.promise(() =>
      client.follow({ url, token: "wrong" }, "draft").then(
        () => "followed",
        (error: unknown) => String(Reflect.get(Object(error), "status")),
      ),
    ),
  };

  return {
    first,
    edited,
    unknownMark,
    badRow,
    repaired,
    queryAlone,
    snapshots: { running, queued },
    cancelled: cancelled.status === "completed" ? cancelled.outcome.kind : null,
    reconnect: { seen, drawn, shown: yield* shown },
    operations: {
      draft: session.state.notebook?.operations,
      published: published.state.notebook?.operations,
    },
    refused,
  };
});

process.stdout.write(
  `${JSON.stringify(await Effect.runPromise(Effect.scoped(program)), null, 2)}\n`,
);
