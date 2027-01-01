/** What a program learns when it follows, edits and runs a served document with effects. */
import { expect, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Scope } from "effect";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import { Schemas } from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Client from "../src/Client.ts";
import * as Edit from "../src/Edit.ts";
import * as Session from "../src/Session.ts";
import { notebookId, serve, token } from "./fixtures.ts";

const served = Effect.acquireRelease(
  Effect.promise(() =>
    serve([
      ["a", "let x = 1"],
      ["b", "use x"],
    ]),
  ),
  ({ close }) => Effect.promise(close),
);
const connect = (url: string, secret = token) =>
  Session.connect({ url, token: secret }).notebook(notebookId);
const replace = (id: string, code: string): Edit.Change => ({
  kind: "replace_cell",
  cell: { id, code },
});

it.live("follows a document until the scope closes", () =>
  Effect.gen(function* () {
    const { url } = yield* served;
    const scope = yield* Scope.make();
    const session = yield* Session.follow(connect(url)).pipe(Scope.provide(scope));

    expect(Session.cells(session.state).map(({ id }) => id)).toEqual(["a", "b"]);
    yield* Scope.close(scope, Exit.void);
    expect(session.state.status).toBe("closed");
  }),
);

it.live("says why a document cannot be followed", () =>
  Effect.gen(function* () {
    const { url } = yield* served;

    expect(yield* Effect.flip(Session.follow(connect(url, "wrong")))).toMatchObject({
      _tag: "@mori/clients/SessionFailed",
      cause: { _tag: "@mori/clients/StreamRefused", status: 401 },
    });
  }),
);

it.live("shows an edit that another client's edit overtakes before its answer", () =>
  Effect.gen(function* () {
    const { url } = yield* served;
    const other = yield* Session.follow(connect(url));
    let overtake = Effect.void;
    const session = yield* Session.follow(
      Session.connect({
        url,
        token,
        fetch: async (input, init) => {
          const answer = await fetch(input, init);
          if ((await new Response(init?.body).text()).includes("let x = 2")) {
            await Effect.runPromise(overtake);
          }
          return answer;
        },
      }).notebook(notebookId),
    );
    overtake = Effect.gen(function* () {
      yield* Session.waitFor(
        other,
        ({ cells }) => cells.get("a")?.code === "let x = 2",
      );
      yield* Edit.apply(other, [replace("b", "show x")]);
      yield* Session.waitFor(session, ({ cells }) => cells.get("b")?.code === "show x");
    }).pipe(Effect.orDie);
    const edited = yield* Edit.apply(session, [replace("a", "let x = 2")]);

    expect(session.state.document?.etag).not.toBe(edited.document.etag);
    expect(session.state.cells.get("a")).toMatchObject({
      code: "let x = 2",
      etag: edited.cells["a"]?.etag,
    });
  }),
);

/** A host that starts again on the same port, where its document has version 1 anew. */
const restarting = Effect.gen(function* () {
  const start = Effect.fnUntraced(function* (code: string, port?: number) {
    const scope = yield* Effect.acquireRelease(Scope.make(), (opened) =>
      Scope.close(opened, Exit.void),
    );
    const serving = yield* Effect.gen(function* () {
      const host = yield* Host.make();
      const { backend } = MockBackend.make();
      const projectId = Schemas.ProjectId.make("p");
      yield* host.addProject(
        {
          id: projectId,
          name: "P",
          root: null,
          status: "indexed",
          message: null,
          operations: [],
        },
        { backend },
      );
      yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make(notebookId),
        name: "N",
        cells: [{ id: Schemas.CellId.make("a"), code }],
        backend,
      });
      return yield* Http.serve({ host, token, port });
    }).pipe(Scope.provide(scope));
    return { ...serving, close: Scope.close(scope, Exit.void) };
  });
  const first = yield* start("let x = 1");

  return {
    url: first.url,
    restart: (code: string) => Effect.andThen(first.close, start(code, first.port)),
  };
});

it.live("shows an edit that a host accepted after it started again", () =>
  Effect.gen(function* () {
    const { url, restart } = yield* restarting;
    const session = yield* Session.follow(connect(url));
    yield* Edit.apply(session, [replace("a", "let x = 7")]);
    yield* Edit.apply(session, [replace("a", "let x = 1")]);
    yield* restart("let x = 1");
    yield* Session.waitFor(session, ({ status }) => status !== "connected");
    yield* Edit.apply(session, [replace("a", "let x = 2")]);

    expect(session.state.cells.get("a")?.code).toBe("let x = 2");
  }),
);

/** A `fetch` over a line that can be cut, which ends its streams and its requests. */
const network = () => {
  let line = new AbortController();
  const send: typeof globalThis.fetch = (input, init) => {
    const signals = [line.signal, ...(init?.signal ? [init.signal] : [])];
    return fetch(input, { ...init, signal: AbortSignal.any(signals) });
  };
  return {
    fetch: send,
    cut: () => line.abort(new TypeError("Network away")),
    restore: () => {
      line = new AbortController();
    },
  };
};

it.live("shows an edit that outlived the host that accepted it", () =>
  Effect.gen(function* () {
    const { url, restart } = yield* restarting;
    const context = yield* Effect.context<Scope.Scope>();
    const line = network();
    const session = yield* Session.follow(
      Session.connect({
        url,
        token,
        fetch: async (input, init) => {
          const body = await new Response(init?.body).text();
          if (!body.includes("let x = 3")) {
            return line.fetch(input, init);
          }
          // The session learns of this edit from its answer and the next host alone.
          line.cut();
          const answer = await fetch(input, init);
          const answered = new Response(await answer.text(), answer);
          await Effect.runPromiseWith(context)(restart("let x = 3"));
          line.restore();
          return answered;
        },
      }).notebook(notebookId),
    );
    yield* Edit.apply(session, [replace("a", "let x = 2")]);
    yield* Edit.apply(session, [replace("a", "let x = 3")]);

    expect(session.state.cells.get("a")?.code).toBe("let x = 3");
  }),
);

it.live("leaves a cell as it is that changed after the edit was decided", () =>
  Effect.gen(function* () {
    const { url } = yield* served;
    const session = yield* Session.follow(connect(url));
    const { state } = session;
    yield* Edit.apply(session, [replace("a", "let x = 2")]);
    const refused = yield* Effect.flip(
      Edit.apply(session, [replace("a", "let x = 3")], state),
    );

    expect(refused).toMatchObject({
      _tag: "@mori/clients/RequestRefused",
      status: 412,
      message: "Cell a has changed since it was read",
      problem: { cell: { code: "let x = 2" } },
    });
    expect(session.state.cells.get("a")?.code).toBe("let x = 2");
  }),
);

it.live("runs cells only as the program read them", () =>
  Effect.gen(function* () {
    const { url } = yield* served;
    const session = yield* Session.follow(connect(url));
    yield* Session.readyRuntime(session);
    const { state } = session;
    const run = (read: Session.NotebookState) =>
      Client.answer((signal) =>
        session.client.run({ cells: Session.revisions(read, ["a", "b"]), signal }),
      );
    const { id } = yield* run(state);
    yield* Effect.promise(() => session.settled(id));
    yield* Edit.apply(session, [replace("a", "let x = 2")]);

    expect(yield* Effect.flip(run(state))).toMatchObject({ status: 412 });
    yield* run(session.state);
  }),
);

it.effect("tells a request without an answer from a refused one", () =>
  Effect.gen(function* () {
    const away = new TypeError("Network away");

    expect(yield* Effect.flip(Client.answer(() => Promise.reject(away)))).toMatchObject(
      {
        _tag: "@mori/clients/RequestUnanswered",
        message: "Network away",
        cause: away,
      },
    );
  }),
);

it.effect("gives up a request that is interrupted", () =>
  Effect.gen(function* () {
    let sent: AbortSignal | undefined;
    const asked = yield* Client.answer((signal) => {
      sent = signal;
      return new Promise(() => {});
    }).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Fiber.interrupt(asked);

    expect(sent?.aborted).toBe(true);
  }),
);
