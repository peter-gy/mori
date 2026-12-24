/**
 * What clients of a host learn as it stops: every request gets an answer, none of them a
 * refusal that only says that the host's parts are gone, and every stream ends.
 */
import { describe as group, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect";
import type * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Http from "../src/Http.ts";
import { Schemas } from "../src/Protocol.ts";
import { cell, project, projectId, setup } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const connection: Http.Connection = { remoteAddress: "127.0.0.1", localPort: 2718 };

/** A served host whose saves and value reads wait until the test releases them. */
const serve = Effect.gen(function* () {
  const entered = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const wait = Effect.andThen(
    Deferred.succeed(entered, undefined),
    Deferred.await(release),
  );
  const mock = MockBackend.make({ save: () => wait });
  const backend: Backend.Make = (context) =>
    Effect.map(mock.backend(context), (made) => ({
      ...made,
      readValue: () => Effect.as(wait, null),
    }));
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      yield* host.addProject(project, { backend });
      yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("n1"),
        name: "Revenue",
        cells: [cell("a", "let x = 1")],
        backend,
      });
    }),
  );
  const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer()), {
    token: "secret",
  });
  yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));

  const send = (path: string, init: RequestInit = {}) =>
    Effect.promise(() =>
      app.handler(
        new Request(`http://127.0.0.1:2718/api/marimo/v1${path}`, {
          ...init,
          headers: {
            host: "127.0.0.1:2718",
            authorization: "Bearer secret",
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
          },
        }),
        connection,
      ),
    );

  return { app, send, entered, release };
});

const save = { method: "POST", body: "{}" };
const stopped = { status: 503, detail: "The host is stopping, so ask again" };
const read = (response: Response) =>
  Effect.promise(async () => {
    expect(response.headers.get("content-type")).toContain("application/problem+json");
    const answer: unknown = await response.json();

    return answer;
  });

group("a host that stops", () => {
  it.live("answers 503 to a mutation it was working on", () =>
    Effect.gen(function* () {
      const { app, send, entered, release } = yield* serve;
      const saving = yield* Effect.forkChild(send("/notebooks/n1/save", save));

      yield* Deferred.await(entered);
      const stopping = app.dispose();
      yield* Deferred.succeed(release, undefined);

      expect(yield* read(yield* Fiber.join(saving))).toMatchObject(stopped);
      yield* Effect.promise(() => stopping);
    }).pipe(Effect.scoped),
  );

  it.live("answers 503 to requests that arrive once it began", () =>
    Effect.gen(function* () {
      const { app, send } = yield* serve;

      expect((yield* send("/notebooks/n1/save", { ...save, body: "[]" })).status).toBe(
        400,
      );
      yield* Effect.promise(() => app.dispose());

      for (const [path, init] of [
        ["/notebooks/n1/save", save],
        ["/events", {}],
        ["/notebooks/n1/events", {}],
        ["/extensions/mori.output/notebooks/n1/outputs/o/text?revision=r", {}],
      ] as const) {
        expect(yield* read(yield* send(path, init))).toMatchObject(stopped);
      }
    }).pipe(Effect.scoped),
  );

  it.live("answers 503 to a read whose engine it released meanwhile", () =>
    Effect.gen(function* () {
      const { app, send, entered, release } = yield* serve;

      yield* send("/notebooks/n1/runtime", { method: "PUT", body: "{}" });
      const run = send("/notebooks/n1/runtime/runs", {
        method: "POST",
        body: JSON.stringify({ cells: [{ id: "a" }] }),
      });
      // The runtime becomes ready a moment after its start was accepted.
      while ((yield* run).status !== 202) {
        yield* Effect.sleep(1);
      }
      const stream = yield* send("/notebooks/n1/events");
      const bound = yield* Effect.promise(async () => {
        let text = "";
        for await (const chunk of stream.body ?? []) {
          text += new TextDecoder().decode(chunk);
          const found = /"revision":\{"execution_id":"([^"]+)","update":0\}/.exec(text);
          if (found !== null) {
            return found[1];
          }
        }
        return undefined;
      });
      const reading = yield* Effect.forkChild(
        send(
          `/extensions/mori.value/notebooks/n1/value?name=x&execution_id=${bound}&update=0`,
        ),
      );

      yield* Deferred.await(entered);
      const stopping = app.dispose();
      yield* Deferred.succeed(release, undefined);

      // The engine answers that it holds no such value, which is true only of a host that
      // lets go of it.
      expect(yield* read(yield* Fiber.join(reading))).toMatchObject(stopped);
      yield* Effect.promise(() => stopping);
    }).pipe(Effect.scoped),
  );

  it.live("ends its streams before it waits for its engines", () =>
    Effect.gen(function* () {
      const { app, send, entered, release } = yield* serve;
      const catalog = yield* send("/events");
      const notebook = yield* send("/notebooks/n1/events");
      const saving = yield* Effect.forkChild(send("/notebooks/n1/save", save));

      yield* Deferred.await(entered);
      const stopping = app.dispose();

      for (const response of [catalog, notebook]) {
        expect(yield* Effect.promise(() => response.text())).toContain("event: ready");
      }
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(saving);
      yield* Effect.promise(() => stopping);
    }).pipe(Effect.scoped),
  );

  it.live("takes no change from code that holds it", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const { host, notebook } = yield* setup().pipe(Scope.provide(scope));
      const before = yield* notebook.document;
      const following = yield* Effect.forkChild(
        Effect.flatMap(host.events({ notebookId: "n1" }), Stream.runDrain),
      );

      expect(host.stopping()).toBe(false);
      yield* Scope.close(scope, Exit.void);
      expect(host.stopping()).toBe(true);
      yield* Fiber.join(following);

      for (const key of ["k", null]) {
        const edit = host.edit({
          key,
          notebookId: "n1",
          body: { changes: [{ kind: "create_cell", cell: cell("z", "late") }] },
        });
        expect(Exit.hasInterrupts(yield* Effect.exit(edit))).toBe(true);
      }
      expect(yield* notebook.document).toBe(before);
    }).pipe(Effect.scoped),
  );
});
