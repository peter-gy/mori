import * as Fs from "node:fs/promises";
import { expect, it } from "@effect/vitest";
import * as Client from "@mori/protocol/Client";
import * as Relations from "@mori/protocol/Relations";
import { Deferred, Effect, Fiber, Layer, Schedule, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Http from "../src/Http.ts";
import * as Ids from "../src/Ids.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import { cell, cellId, project, projectId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const notebookId = Schemas.NotebookId.make("table");
const apiUrl = "http://127.0.0.1:2718/api/marimo/v1";
const token = "test-token";
const columns = [{ name: "n", type: "BIGINT" }];
const descriptor = { revision: Relations.Revision.make("v1"), columns, rows: 1 };
const page = { kind: "page", offset: 0, limit: 1 } satisfies Relations.Query;
const firstPage = {
  kind: "page",
  offset: 0,
  total: 1,
  rows: [["9007199254740993"]],
} satisfies Relations.Result;
const profile = {
  kind: "profile",
  column: 0,
  total: 1,
  distinct: 1,
  nulls: 0,
  min: "9007199254740993",
  max: "9007199254740993",
  top: [{ value: "9007199254740993", count: 1 }],
} satisfies Relations.Result;

/** The output record an event carries. */
const tableOutput = (entry: Records.Entry | undefined) =>
  Schema.decodeUnknownSync(Schemas.Output)(entry?.data["output"]);

/** The table an output event's record describes, addressed by its output. */
const tableOf = (entry: Records.Entry | undefined) => {
  const output = Schema.decodeUnknownSync(Schemas.Output)(entry?.data["output"]);
  const { descriptor } = Relations.detach(output.media);
  return Schema.decodeUnknownSync(Relations.Relation)({
    ...descriptor,
    id: output.id,
    execution_id: output.execution_id,
  });
};

const setup = Effect.fnUntraced(function* (
  host: Host.Interface,
  queryRelation: NonNullable<Backend.Backend["queryRelation"]> = (
    _id,
    _revision,
    query,
  ) => Effect.succeed(query.kind === "page" ? firstPage : profile),
  operations?: ReadonlyArray<string>,
  exportRelation?: Backend.Backend["exportRelation"],
) {
  const mock = MockBackend.make();
  const calls: Array<Relations.Query> = [];
  const backend: Backend.Make = (context) =>
    Effect.map(mock.backend(context), (base) => ({
      ...base,
      exportRelation,
      queryRelation: (id, revision, query) =>
        Effect.sync(() => calls.push(query)).pipe(
          Effect.andThen(queryRelation(id, revision, query)),
        ),
      runCells: Effect.fnUntraced(function* ({ runId, document }) {
        const source = document.cells.get(cellId("a"))!;
        const id = Ids.execution();
        yield* context.report(
          Backend.Event.Planned({
            runId,
            executions: [
              { id, cellId: source.id, codeFingerprint: source.code_fingerprint },
            ],
          }),
        );
        yield* context.report(Backend.Event.Started({ executionId: id }));
        yield* context.report(
          Backend.Event.OutputDisplayed({ executionId: id, relation: descriptor }),
        );
        yield* context.report(
          Backend.Event.Completed({ executionId: id, outcome: { kind: "succeeded" } }),
        );
        yield* context.report(Backend.Event.RunDone({ runId, outcome: "succeeded" }));
      }),
    }));
  yield* host.addProject(project, { backend });
  const book = yield* host.registerNotebook({
    projectId,
    id: notebookId,
    name: "Table",
    backend,
    operations,
    cells: [cell("a", "SELECT 9007199254740993")],
  });
  const { runtime } = yield* host.start({ key: "start", notebookId, body: {} });
  yield* book.awaitRuntime(runtime.id);

  const run = (key: string) =>
    host.run({ key, notebookId, body: { cells: [{ id: cellId("a") }] } });
  const events = (runId: string, cursor?: string) =>
    host
      .events({ notebookId, kinds: "output,execution", runId, cursor })
      .pipe(
        Effect.flatMap((stream) =>
          Stream.runCollect(
            stream.pipe(Stream.takeUntil((entry) => entry.event === "ready")),
          ),
        ),
      );
  const started = yield* run("run");
  yield* book.awaitRun(started.id);
  const snapshot = yield* events(started.id);
  const relation = tableOf(snapshot.find((entry) => entry.event === "output"));

  return {
    book,
    calls,
    events,
    report: mock.instances.get(notebookId)!.report,
    run,
    started,
    snapshot,
    relation,
  };
});

const serve = Effect.fnUntraced(function* (host: Host.Interface) {
  const app = yield* Effect.acquireRelease(
    Effect.sync(() => Http.toWebHandler(Layer.succeed(Host.Service, host), { token })),
    (app) => Effect.promise(() => app.dispose()),
  );
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    request.headers.set("host", new URL(request.url).host);
    return app.handler(request, { remoteAddress: "127.0.0.1", localPort: 2718 });
  };
  const request = (
    executionId: string,
    body?: unknown,
    signal?: AbortSignal,
    action: "query" | "export" = "query",
  ) =>
    Effect.promise(() =>
      fetch(
        `${apiUrl}/extensions/mori.relation/notebooks/${notebookId}/executions/${executionId}/${action}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: body === undefined ? "{" : JSON.stringify(body),
          signal: signal ?? null,
        },
      ),
    );
  return { fetch, request };
});

it.live(
  "replays table replacement, clear and retirement under the output's stable id",
  () =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const { book, events, relation, report, run, started, snapshot } =
        yield* setup(host);
      const executionId = relation.execution_id;
      const cursor = snapshot.at(-1)!.id!;
      expect(snapshot.map((entry) => entry.event)).toEqual([
        "execution",
        "output",
        "ready",
      ]);
      // The table came without media, so stock clients draw its shape as text.
      expect(Relations.detach(tableOutput(snapshot[1]).media).media).toEqual({
        mimetype: "text/plain",
        data: "n (1 row)",
      });
      expect(relation).toEqual({
        id: relation.id,
        execution_id: executionId,
        ...descriptor,
      });
      expect((yield* run("run")).id).toBe(started.id);
      expect(yield* book.queryRelation(executionId, "v1", page)).toEqual(firstPage);

      yield* report(
        Backend.Event.OutputDisplayed({
          executionId,
          relation: { ...descriptor, revision: Relations.Revision.make("v2") },
        }),
      );
      expect(
        yield* Effect.flip(book.queryRelation(executionId, "v1", page)),
      ).toMatchObject({
        _tag: "StaleRelationProblem",
        revision: "v2",
      });
      const replacement = yield* events(started.id, cursor);
      expect(replacement.map((entry) => entry.event)).toEqual(["output", "ready"]);
      expect(tableOf(replacement[0])).toMatchObject({
        id: relation.id,
        revision: "v2",
      });

      yield* report(Backend.Event.OutputDisplayed({ executionId, media: null }));
      expect(
        (yield* Effect.flip(book.queryRelation(executionId, "v2", page)))._tag,
      ).toBe("NotFoundProblem");
      const cleared = yield* events(started.id, replacement.at(-1)!.id);
      expect(cleared.map((entry) => entry.event)).toEqual(["output", "ready"]);
      expect(tableOutput(cleared[0])).toEqual({
        id: relation.id,
        execution_id: executionId,
        media: null,
      });

      yield* report(
        Backend.Event.OutputDisplayed({
          executionId,
          relation: { ...descriptor, revision: Relations.Revision.make("v3") },
        }),
      );
      expect(yield* book.queryRelation(executionId, "v3", page)).toEqual(firstPage);
      const restored = yield* events(started.id);
      const successor = yield* run("rerun");
      yield* book.awaitRun(successor.id);
      expect(
        (yield* Effect.flip(book.queryRelation(executionId, "v3", page)))._tag,
      ).toBe("NotFoundProblem");
      const retired = yield* events(started.id, restored.at(-1)!.id);
      expect(retired.map((entry) => entry.event)).toEqual([
        "execution.removed",
        "ready",
      ]);
      expect(retired[0]?.data.id).toBe(executionId);
    }).pipe(Effect.scoped),
);

it.live(
  "serves bounded page and profile requests and rejects invalid addresses over HTTP",
  () =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const { relation, calls, report } = yield* setup(host);
      const { request, fetch } = yield* serve(host);
      const executionId = relation.execution_id;
      const send = (query: unknown, revision = "v1") =>
        request(executionId, { query, revision });
      expect(host.record(notebookId)?.operations).toContain("mori.relation.query");
      for (const [query, expected] of [
        [page, firstPage],
        [{ kind: "profile", column: 0 }, profile],
      ] as const) {
        const response = yield* send(query);
        expect(response.status).toBe(200);
        expect(yield* Effect.promise(() => response.json())).toEqual(expected);
      }
      const client = yield* Client.make(apiUrl, token).pipe(
        Effect.provide(FetchHttpClient.layer),
      );
      expect(
        yield* client["mori.relation"]
          .query({
            params: { notebookId, executionId },
            payload: { revision: relation.revision, query: page },
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
      ).toEqual(firstPage);
      for (const query of [
        { ...page, limit: 1001 },
        { ...page, columns: [0, 0] },
        { ...page, sort: [{ column: 1, direction: "asc" }] },
        { ...page, filters: [{ column: -1, op: "is_null" }] },
        { ...page, filters: [{ column: 1, op: "is_null" }] },
        { kind: "profile", column: 1 },
      ]) {
        expect((yield* send(query)).status).toBe(400);
      }
      expect(
        (yield* Effect.flip(
          host.queryRelation(notebookId, executionId, "v1", {
            ...page,
            limit: 1001,
          }),
        ))._tag,
      ).toBe("InvalidRequestProblem");
      const stale = yield* send(page, "old");
      expect(stale.status).toBe(412);
      expect(stale.headers.get("content-type")).toContain("application/problem+json");
      expect(yield* Effect.promise(() => stale.json())).toMatchObject({
        type: "urn:mori:problem:stale-relation",
        revision: "v1",
      });
      yield* report(
        Backend.Event.OutputDisplayed({
          executionId,
          media: { mimetype: "text/plain", data: "Table replaced" },
        }),
      );
      expect((yield* send(page)).status).toBe(404);
      expect(calls).toEqual([page, { kind: "profile", column: 0 }, page]);
    }).pipe(Effect.scoped),
);

it.live(
  "checks relation capabilities before decoding HTTP bodies or calling the backend",
  () =>
    Effect.gen(function* () {
      const unavailable = yield* Host.make({
        operations: Host.operations.filter((op) => op !== "mori.relation.query"),
      });
      const { request: unavailableRequest } = yield* serve(unavailable);
      expect((yield* unavailableRequest("execution")).status).toBe(501);

      const restricted = yield* Host.make();
      const { relation, calls } = yield* setup(restricted, undefined, [
        "runtime.start",
        "runtime.run",
      ]);
      const { request } = yield* serve(restricted);
      expect((yield* request(relation.execution_id)).status).toBe(403);
      expect(
        (yield* Effect.flip(
          restricted.queryRelation(
            notebookId,
            relation.execution_id,
            relation.revision,
            page,
          ),
        ))._tag,
      ).toBe("ForbiddenProblem");
      expect(calls).toEqual([]);
    }).pipe(Effect.scoped),
);

it.live("rechecks the displayed revision after an in-flight query", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const host = yield* Host.make();
    const { relation, report } = yield* setup(host, () =>
      Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as(firstPage),
      ),
    );
    const executionId = relation.execution_id;
    const { request } = yield* serve(host);
    const reading = yield* Effect.forkChild(
      request(executionId, { revision: "v1", query: page }),
    );
    yield* Deferred.await(entered);
    yield* report(
      Backend.Event.OutputDisplayed({
        executionId,
        relation: { ...descriptor, revision: Relations.Revision.make("v2") },
      }),
    );
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(reading)).status).toBe(412);
  }).pipe(Effect.scoped),
);

it.live("interrupts the backend query when the HTTP request is aborted", () =>
  Effect.gen(function* () {
    const pending = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    const host = yield* Host.make();
    const { relation } = yield* setup(host, () =>
      Deferred.succeed(pending, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
      ),
    );
    const { request } = yield* serve(host);
    const controller = new AbortController();
    const abortable = yield* Effect.forkChild(
      request(
        relation.execution_id,
        { revision: relation.revision, query: page },
        controller.signal,
      ),
    );
    yield* Deferred.await(pending);
    controller.abort();
    yield* Deferred.await(interrupted);
    expect((yield* Fiber.join(abortable)).status).toBe(499);
  }).pipe(Effect.scoped),
);

it.live("discards a Parquet file when the relation changes during export", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<string>();
    const release = yield* Deferred.make<void>();
    const host = yield* Host.make();
    const { relation, report } = yield* setup(
      host,
      undefined,
      undefined,
      (_id, _revision, _format, _selection, path) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => Fs.writeFile(path, "partial"));
          yield* Deferred.succeed(entered, path);
          yield* Deferred.await(release);
          return true;
        }),
    );
    expect(host.record(notebookId)?.operations).toContain("mori.relation.export");
    const { request } = yield* serve(host);
    const exporting = yield* Effect.forkChild(
      request(
        relation.execution_id,
        { revision: relation.revision, format: "parquet", selection: {} },
        undefined,
        "export",
      ),
    );
    const path = yield* Deferred.await(entered);
    yield* report(
      Backend.Event.OutputDisplayed({
        executionId: relation.execution_id,
        relation: { ...descriptor, revision: Relations.Revision.make("v2") },
      }),
    );
    yield* Deferred.succeed(release, undefined);
    const response = yield* Fiber.join(exporting);
    expect(response.status).toBe(412);
    expect(yield* Effect.promise(() => response.json())).toMatchObject({
      revision: "v2",
    });
    yield* Effect.tryPromise(() => Fs.stat(path)).pipe(
      Effect.flip,
      Effect.retry({ times: 20, schedule: Schedule.spaced("5 millis") }),
    );
  }).pipe(Effect.scoped),
);
