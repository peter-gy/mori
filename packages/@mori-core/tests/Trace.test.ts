/**
 * What an operator reads of a host at work: a span for each request and backend call
 * with the ids it works for, and a log line for a call that died or never returned, a
 * reader that was cut off, and a request that failed.
 */
import { describe as group, expect, it, onTestFinished } from "@effect/vitest";
import { Deferred, Effect, Layer, Option, Stream } from "effect";
import type { Tracer } from "effect";
import { TestClock } from "effect/testing";
import type * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Http from "../src/Http.ts";
import { Schemas } from "../src/Protocol.ts";
import { cell, cellId, project, projectId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";
import * as Observed from "./Observed.ts";

const n1 = Schemas.NotebookId.make("n1");
const run = { cells: [{ id: cellId("a") }] };

/** A host whose notebook's backend has `replaced` in place of the mock's own calls. */
const world = Effect.fnUntraced(function* (
  replaced: Partial<Backend.Backend> = {},
  options: Host.Options = {},
) {
  const host = yield* Host.make(options);
  const mock = MockBackend.make();

  yield* host.addProject(project, { backend: mock.backend });
  const notebook = yield* host.registerNotebook({
    projectId,
    id: n1,
    name: "Observed",
    cells: [cell("a", "let secret_name = secret_value")],
    backend: (context) =>
      Effect.map(mock.backend(context), (engine) => ({ ...engine, ...replaced })),
  });
  const start = Effect.gen(function* () {
    const { runtime } = yield* host.start({ key: "begin", notebookId: n1, body: {} });
    yield* notebook.awaitRuntime(runtime.id);

    return runtime.id;
  });

  return { host, notebook, start };
});

const parentOf = (span: Tracer.Span | undefined) =>
  span === undefined ? undefined : Option.getOrUndefined(span.parent)?.spanId;

group("a backend call", () => {
  it.effect("logs a defect with its stack and the ids it worked for", () => {
    const observed = Observed.make();

    return Effect.gen(function* () {
      const { host, notebook } = yield* world({
        start: () => {
          throw new Error("the kernel is gone");
        },
      });
      const { runtime } = yield* host.start({
        key: "begin",
        notebookId: n1,
        body: {},
      });
      yield* notebook.awaitEnded(runtime.id);

      const [line, ...more] = observed.logged("mori.backend.call_failed");
      expect(more).toEqual([]);
      expect(line).toMatchObject({
        level: "Error",
        fields: {
          operation: "start",
          notebook_id: "n1",
          runtime_id: runtime.id,
          request_id: "begin",
        },
      });
      expect(line?.cause).toMatch(/the kernel is gone[\s\S]+Trace\.test\.ts/);
    }).pipe(Effect.scoped, observed.provide);
  });

  it.effect("is logged once while it stalls, with what it is and for whom", () => {
    const observed = Observed.make();

    return Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      const { host, start } = yield* world({
        runCells: () => Deferred.await(release),
      });
      const runtimeId = yield* start;
      const { id } = yield* host.run({ key: "stuck", notebookId: n1, body: run });
      const slow = () => observed.logged("mori.backend.call_slow");

      yield* TestClock.adjust("9 seconds");
      expect(slow()).toEqual([]);

      yield* TestClock.adjust("5 minutes");
      expect(slow()).toMatchObject([
        {
          level: "Warn",
          fields: {
            operation: "runCells",
            notebook_id: "n1",
            runtime_id: runtimeId,
            run_id: id,
            request_id: "stuck",
          },
        },
      ]);
      // The span has not ended, so no exporter has it yet.
      expect(observed.named("Backend.runCells")[0]?.status._tag).toBe("Started");
      yield* Deferred.succeed(release, undefined);
    }).pipe(Effect.scoped, observed.provide);
  });

  it.effect(
    "belongs to the request it serves, not to the one that started the runtime",
    () => {
      const observed = Observed.make();

      return Effect.gen(function* () {
        const { host, notebook, start } = yield* world();
        yield* start;

        for (const key of ["first", "second"]) {
          const { id } = yield* host.run({ key, notebookId: n1, body: run });
          yield* notebook.awaitRun(id);
        }

        const requests = observed.named("runtime.run");
        const calls = observed.named("Backend.runCells");

        expect(requests.map((span) => span.attributes.get("request_id"))).toEqual([
          "first",
          "second",
        ]);
        expect(calls.map((span) => span.attributes.get("request_id"))).toEqual([
          "first",
          "second",
        ]);
        expect(calls.map(parentOf)).toEqual(requests.map((span) => span.spanId));
      }).pipe(Effect.scoped, observed.provide);
    },
  );
});

group("a stream", () => {
  it.effect("logs a reader that is cut off for falling behind", () => {
    const observed = Observed.make();

    return Effect.gen(function* () {
      const { host } = yield* world({}, { backlog: 2 });
      const open = yield* Deferred.make<void>();
      const stream = yield* host.events({ notebookId: n1 });

      // The reader takes everything up to `ready` and nothing after it.
      yield* Stream.runForEach(stream, (entry) =>
        entry.event === "ready"
          ? Effect.andThen(Deferred.succeed(open, undefined), Effect.never)
          : Effect.void,
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(open);

      for (let sent = 0; sent < 5; sent++) {
        yield* host.emit({
          key: null,
          notebookId: n1,
          body: { type: "example.tick", data: sent },
        });
      }
      yield* Effect.yieldNow;

      expect(observed.logged("mori.stream.reader_behind")).toMatchObject([
        { level: "Warn", fields: { notebook_id: "n1", backlog: 2 } },
      ]);
    }).pipe(Effect.scoped, observed.provide);
  });
});

group("the host API", () => {
  const token = "token-that-stays-here";

  it("reports to the program that serves it, and never a token, source, or value", async () => {
    const observed = Observed.make();
    const mock = MockBackend.make();
    const seeded = Layer.effectDiscard(
      Effect.gen(function* () {
        const host = yield* Host.Service;
        yield* host.addProject(project, { backend: mock.backend });
        yield* host.registerNotebook({
          projectId,
          id: n1,
          name: "Observed",
          cells: [cell("a", "let secret_name = secret_value")],
          backend: (context) =>
            Effect.map(mock.backend(context), (engine) => ({
              ...engine,
              save: () => Effect.die(new Error("the disk is full")),
            })),
        });
      }),
    );
    const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer()), {
      token,
      context: observed.context,
    });
    onTestFinished(() => app.dispose());
    const send = (method: string, path: string, body: unknown) =>
      app.handler(
        new Request(`http://127.0.0.1:2718/api/marimo/v1/notebooks/n1${path}`, {
          method,
          headers: {
            host: "127.0.0.1:2718",
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        }),
        { remoteAddress: "127.0.0.1", localPort: 2718 },
      );

    expect((await send("PUT", "/runtime", {})).status).toBe(202);
    await expect
      .poll(async () => (await send("POST", "/runtime/runs", run)).status, {
        timeout: 3000,
      })
      .toBe(202);
    expect((await send("POST", "/save", {})).status).toBe(500);

    expect(observed.logged("mori.http.failed")).toMatchObject([
      {
        level: "Error",
        fields: {
          operation: "notebook.save",
          notebook_id: "n1",
          detail: "the disk is full",
        },
      },
    ]);
    expect(observed.logged("mori.backend.call_failed")[0]?.cause).toMatch(
      /the disk is full[\s\S]+Trace\.test\.ts/,
    );
    await expect
      .poll(() => observed.named("Backend.runCells").length, { timeout: 3000 })
      .toBe(1);

    for (const hidden of [token, "secret_name", "secret_value"]) {
      expect(observed.text()).not.toContain(hidden);
    }
  });
});
