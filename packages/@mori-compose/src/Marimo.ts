/**
 * Stock `marimo edit`, run from a marimo checkout: as a host of its own, and as the
 * composite's private Python engine.
 *
 * {@link serve} starts the process for the lifetime of a scope and answers its API
 * and token from the discovery record it publishes. `mori demo` serves its Python
 * notebooks this way, and {@link engine} runs one process at a time for a composite
 * host, with its record in a private state directory that clients never scan.
 *
 * The engine reaches its process over loopback HTTP with the client `@mori/protocol`
 * derives from the host contract, the same client every mori client uses. An answer
 * can be lost on the way, so
 * it treats the process as a **generation** that any ambiguity retires: a request
 * whose answer is lost, a service error, a request that outlasts its bound, a stream
 * that resets or breaks, or a probe that fails. Retiring ends the process with
 * `SIGTERM`, then `SIGKILL` after a grace period, and every child notebook in it
 * reports that its owner's account of it is gone. Each request goes once, under a key
 * of its own, and is never sent again, so nothing a retired process admitted can run.
 * The next child opens a fresh process on a new port with a new token.
 *
 * marimo serves `input()` to a run only when its request names the session behind the
 * notebook's runtime, `host-<runtime id>`, so the engine submits runs and input
 * replies with that session. Before a generation serves children, a probe cell writes
 * a file the engine reads back and asks for a line the engine answers, which proves
 * the shared filesystem and the session rule.
 *
 * @module
 */
import * as NodeChild from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeUrl from "node:url";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import { mayHaveRun } from "@mori/clients/Mutations";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import { ClientApi } from "@mori/protocol";
import { discoverHosts } from "@marimo-team/client/node";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Schedule,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { Sse } from "effect/encoding";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientResponse } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Child from "./Child.ts";
import type * as Engines from "./internal/engines.ts";
import * as Python from "./Python.ts";

/** marimo did not start. */
export class MarimoError extends Schema.TaggedError<MarimoError>()(
  "@mori/compose/MarimoError",
  {
    message: Schema.String,
  },
) {}

/** How to run `marimo edit`. */
export interface ServeOptions {
  /** A marimo checkout at the revision whose protocol mori vendors. */
  readonly checkout: string;
  /** The directory of notebooks to serve. */
  readonly notebooks: string;
  /**
   * The `XDG_STATE_HOME` marimo publishes its host record under. Defaults to the
   * shared one, where every local client discovers it.
   */
  readonly state?: string | undefined;
}

/** A running `marimo edit`. */
export interface Server {
  /** The host API's base URL, such as `http://127.0.0.1:2718/api/marimo/v1`. */
  readonly url: string;
  readonly token: string;
}

const freePort = Effect.tryPromise({
  try: () =>
    new Promise<number>((resolve, reject) => {
      const server = NodeNet.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => {
          if (address === null || typeof address === "string") {
            reject(new Error("No TCP address"));
          } else {
            resolve(address.port);
          }
        });
      });
    }),
  catch: () => new MarimoError({ message: "Could not find a free port" }),
});

const readyRecord = (port: number, stateDir: string | undefined) =>
  Effect.tryPromise({
    try: async (signal) => {
      for await (const record of discoverHosts(
        stateDir === undefined ? {} : { stateDir },
      )) {
        if (new URL(record.url).port === String(port)) {
          // marimo writes discovery during ASGI startup, before the HTTP listener opens.
          const response = await fetch(record.url + "/events?kinds=host", {
            headers: {
              authorization: `Bearer ${record.token}`,
              accept: "text/event-stream",
            },
            redirect: "error",
            signal,
          });
          await response.body?.cancel();
          if (!response.ok) {
            throw new Error(`Catalog returned HTTP ${response.status}`);
          }
          return record;
        }
      }

      throw new Error(`No discovery record for port ${port} yet`);
    },
    catch: () => new MarimoError({ message: "marimo did not open its catalog" }),
  });

/**
 * Starts `marimo edit` on `options.notebooks` and answers its API once it published
 * its discovery record.
 *
 * Closing the scope or losing the parent process sends `SIGTERM` to the owned
 * process group. The supervisor gives it ten seconds before sending `SIGKILL`.
 */
export const serve = Effect.fnUntraced(function* (options: ServeOptions) {
  const port = yield* freePort;
  const stateDir =
    options.state === undefined ? undefined : NodePath.join(options.state, "marimo");
  const { child, ended } = yield* Effect.acquireRelease(
    Effect.sync(() => {
      // EOF on this private pipe also closes the group after an uncatchable parent exit.
      const child = NodeChild.spawn(
        process.execPath,
        [
          NodeUrl.fileURLToPath(new URL("./supervise.mjs", import.meta.url)),
          "run",
          "--no-dev",
          "--extra",
          "sql",
          "--project",
          options.checkout,
          "marimo",
          "edit",
          options.notebooks,
          "--headless",
          "--port",
          String(port),
        ],
        {
          detached: true,
          stdio: ["pipe", "ignore", "pipe"],
          env:
            options.state === undefined
              ? process.env
              : { ...process.env, XDG_STATE_HOME: options.state },
        },
      );
      const ended = new Promise<void>((resolve) => {
        child.once("close", () => resolve());
        child.once("error", () => resolve());
      });
      return { child, ended };
    }),
    ({ child, ended }) =>
      Effect.promise(() => {
        child.stdin.end();
        return ended;
      }),
  );
  let exited = false;
  void ended.then(() => {
    exited = true;
  });
  let errors = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    errors = (errors + chunk.toString()).slice(-4000);
  });
  const record = yield* readyRecord(port, stateDir).pipe(
    Effect.retry(Schedule.spaced("250 millis").pipe(Schedule.while(() => !exited))),
    Effect.timeout("60 seconds"),
    Effect.mapError(
      () =>
        new MarimoError({
          message: `marimo edit did not start${errors ? `:\n${errors}` : ""}`,
        }),
    ),
  );

  const server: Server = { url: record.url, token: record.token };

  return server;
});

/** How the composite runs its Python engine. */
export interface EngineOptions extends Engines.Launch {
  /** A marimo checkout at the revision whose protocol mori vendors. */
  readonly checkout: string;
  /** Sends each request to the process, as tests that lose answers do. */
  readonly fetch?: typeof globalThis.fetch | undefined;
  /** How long a request may take before it retires the process. Defaults to 30 seconds. */
  readonly bound?: Duration.Input | undefined;
}

/** One process and the child notebooks in it. */
interface Generation {
  readonly root: string;
  readonly server: Server;
  /** The contract-derived client of the process. */
  readonly client: Api;
  readonly projectId: string;
  state: "live" | "retiring" | "retired";
  /** How each open child learns that the process was retired. */
  readonly children: Set<(message: string) => void>;
  /** Done once the process has exited. */
  readonly retired: Deferred.Deferred<void>;
  /** Closing it ends the process and removes its folder. */
  readonly scope: Scope.Closeable;
}

/** marimo's own runtime settings for the private root, which make every run lazy. */
const pyproject = `[tool.marimo.runtime]
on_cell_change = "lazy"
auto_instantiate = false
`;

const config = {
  column: null,
  disabled: false,
  hide_code: false,
  expand_output: false,
};

/**
 * The contract-derived client of a process. A client for a runtime's session names it
 * in `Marimo-Session-Id`, which marimo requires before it serves `input()` to a run.
 */
const connect = (server: Server, session?: string) =>
  HttpApiClient.make(ClientApi, {
    baseUrl: server.url,
    transformClient: (client) =>
      HttpClient.mapRequest(client, (request) => {
        const authorized = HttpClientRequest.bearerToken(request, server.token);
        const streaming = request.url.endsWith("/events")
          ? HttpClientRequest.setHeader(authorized, "accept", "text/event-stream")
          : authorized;

        return session === undefined
          ? streaming
          : HttpClientRequest.setHeader(streaming, "Marimo-Session-Id", session);
      }),
  }).pipe(Effect.provide(FetchHttpClient.layer));

type Api = Effect.Success<ReturnType<typeof connect>>;

const key = () => NodeCrypto.randomUUID();

/** The frames of an event stream, decoded from its body until it ends or goes silent. */
const frames = (response: HttpClientResponse.HttpClientResponse) =>
  response.stream.pipe(
    Stream.timeout("45 seconds"),
    Stream.decodeText(),
    Stream.pipeThroughChannel(Sse.decode()),
    Stream.map((frame) => ({ event: frame.event, data: parse(frame.data) })),
  );

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

/** A frame's data as JSON, or its text when it is not JSON, as an unknown event's may be. */
const parse = (text: string): Schema.Json => {
  try {
    return decodeJson(text);
  } catch {
    return text;
  }
};

/** How far a run has come, so a cancellation can wait for the stream to catch up. */
const progress = { queued: 0, running: 1, completed: 2 } as const;

/** A problem a marimo request answered with. */
interface Problem {
  readonly _tag: string;
  readonly status: number;
  readonly detail?: string | undefined;
}

const isProblem = (error: unknown): error is Problem =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  typeof error._tag === "string" &&
  error._tag.endsWith("Problem") &&
  "status" in error &&
  typeof error.status === "number";

type Answer<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly problem: Problem };

/** The client error a definite refusal stands for. */
const refusal = (problem: Problem) =>
  new Child.ChildError({ message: problem.detail ?? problem._tag });

const isChildError = Schema.is(Child.ChildError);

const processLost =
  "The Python engine stopped. Run the cell again to start a new Python process.";

const unavailable = (message: string) =>
  new Child.ChildError({ message: `The python engine is unavailable: ${message}` });

/**
 * Starts the Python engine: a process opened when a child first needs one, retired at
 * the first ambiguity, and opened afresh for the next child after that.
 */
export const engine = Effect.fnUntraced(function* (options: EngineOptions) {
  const scope = yield* Scope.Scope;
  const once = yield* Semaphore.make(1);
  const fetcher = options.fetch ?? globalThis.fetch;
  const bound = Duration.fromInputUnsafe(options.bound ?? "30 seconds");
  let current: Generation | null = null;
  let count = 0;

  yield* Effect.promise(() =>
    NodeFs.mkdir(options.directory, { recursive: true, mode: 0o700 }),
  );

  /** Ends a live generation's process. Each child in it reports that it is lost. */
  const retire = (generation: Generation, reason: string) =>
    Effect.suspend(() => {
      if (generation.state !== "live") {
        return Effect.void;
      }

      generation.state = "retiring";

      for (const lose of generation.children) {
        lose(processLost);
      }

      return Effect.logWarning("mori.python.retired").pipe(
        Effect.annotateLogs({ reason }),
        Effect.andThen(Scope.close(generation.scope, Exit.void)),
        Effect.ensuring(
          Effect.sync(() => {
            generation.state = "retired";
            Deferred.doneUnsafe(generation.retired, Exit.void);
          }),
        ),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    });

  const lost = (generation: Generation, reason: string) =>
    Effect.andThen(
      retire(generation, reason),
      Effect.fail(new Child.ChildError({ message: processLost })),
    );

  /** Runs a request with the engine's `fetch`, as every request of the engine does. */
  const fetching = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.provideService(effect, FetchHttpClient.Fetch, fetcher);

  /**
   * Sends one request, once. An answer that is lost, a service error, or a request that
   * outlasts the bound retires the generation, so a submission never runs unaccounted.
   * `client` is the generation's client unless the request names a session.
   */
  const send = <A>(
    generation: Generation,
    operation: string,
    call: (api: Api) => Effect.Effect<A, unknown>,
    client: Api = generation.client,
  ): Effect.Effect<Answer<A>, Child.ChildError> =>
    Effect.suspend(() => {
      if (generation.state !== "live") {
        return Effect.fail(new Child.ChildError({ message: processLost }));
      }

      return fetching(call(client)).pipe(
        Effect.map((data): Answer<A> => ({ ok: true, data })),
        Effect.timeoutOrElse({
          duration: bound,
          orElse: () =>
            lost(
              generation,
              `lost the answer to ${operation}: outlasted ${Duration.format(bound)}`,
            ),
        }),
        Effect.catch((error) =>
          isChildError(error)
            ? Effect.fail(error)
            : !isProblem(error)
              ? lost(generation, `lost the answer to ${operation}: ${String(error)}`)
              : mayHaveRun(error.status)
                ? lost(
                    generation,
                    `answered ${operation} with ${error.status}: ${error.detail ?? error._tag}`,
                  )
                : Effect.succeed<Answer<A>>({ ok: false, problem: error }),
        ),
      );
    });

  /** A request whose outcome does not matter, such as a cleanup's, within the bound. */
  const quietly = (effect: Effect.Effect<unknown, unknown>) =>
    fetching(effect).pipe(Effect.timeout(bound), Effect.ignore);

  /** Opens a child notebook in `generation`, following its stream from its creation. */
  const open = Effect.fnUntraced(function* (
    generation: Generation,
    owner: Child.Options,
  ) {
    const records = yield* Child.inbox(owner);
    /** The runtime and runs as the stream last showed them, for waits the owner makes. */
    let runtime: Protocol.Runtime | null = null;
    const runs = new Map<string, Protocol.Run["state"]["status"]>();
    /**
     * The cancellations in flight, each with the furthest status the stream showed for
     * its run since the request went out. The stream can complete and remove a run
     * before the cancellation's answer arrives, so each keeps that evidence itself.
     */
    const cancelling = new Set<{
      readonly runId: string;
      furthest: Protocol.Run["state"]["status"];
    }>();
    const watchers = new Set<{
      readonly test: () => boolean;
      readonly done: Deferred.Deferred<void, Child.ChildError>;
    }>();
    let gone: string | null = null;

    const settle = () => {
      for (const watcher of watchers) {
        if (watcher.test()) {
          Deferred.doneUnsafe(watcher.done, Exit.void);
          watchers.delete(watcher);
        }
      }
    };

    /** Done once the stream's opening snapshot is complete, or failed once the child is lost. */
    const ready = Deferred.makeUnsafe<void, Child.ChildError>();

    const lose = (message: string) => {
      gone = message;
      records.lose(message);
      Deferred.doneUnsafe(ready, Exit.fail(new Child.ChildError({ message })));

      for (const watcher of watchers) {
        Deferred.doneUnsafe(watcher.done, Exit.fail(new Child.ChildError({ message })));
      }

      watchers.clear();
    };

    /** Waits until the stream shows what `test` asks for, within the bound. */
    const until = (test: () => boolean, waiting: string) =>
      Effect.suspend(() => {
        if (gone !== null) {
          return Effect.fail(new Child.ChildError({ message: gone }));
        }

        if (test()) {
          return Effect.void;
        }

        const watcher = { test, done: Deferred.makeUnsafe<void, Child.ChildError>() };

        watchers.add(watcher);

        return Deferred.await(watcher.done).pipe(
          Effect.timeoutOrElse({
            duration: bound,
            orElse: () =>
              lost(generation, `did not show ${waiting} in ${Duration.format(bound)}`),
          }),
          Effect.ensuring(Effect.sync(() => watchers.delete(watcher))),
        );
      });

    const created = yield* Effect.acquireRelease(
      send(generation, "notebook.create", (api) =>
        api.Host.create({
          payload: {
            project_id: Protocol.Schemas.ProjectId.make(generation.projectId),
            path: `${owner.name}.py`,
          },
          headers: { idempotencyKey: key() },
        }),
      ).pipe(
        Effect.flatMap((answer) =>
          answer.ok
            ? Effect.succeed(answer.data)
            : Effect.fail(refusal(answer.problem)),
        ),
      ),
      (record) =>
        Effect.suspend(() => {
          generation.children.delete(lose);

          if (generation.state !== "live") {
            return Effect.void;
          }

          // Each request carries a key of its own: marimo fingerprints a keyed request
          // by its operation and refuses a second operation under the same key.
          const params = { notebookId: record.id };

          return quietly(
            generation.client.Notebook.stop({
              params,
              headers: { idempotencyKey: key() },
            }),
          ).pipe(
            Effect.andThen(
              quietly(
                generation.client.Notebook.delete({
                  params,
                  headers: { idempotencyKey: key() },
                }),
              ),
            ),
          );
        }),
    );
    const notebookId = created.id;

    generation.children.add(lose);

    // The coordinator is the child's only writer, so it keeps the document as its
    // edits left it, starting from the snapshot the stream opens with.
    let contents: Child.Contents = { cells: new Map(), etag: "", orderEtag: "" };
    const snapshot = new Map<string, Child.Cell>();
    /** The document frame of the opening snapshot, which may come before its cells. */
    let opening: Protocol.Document | null = null;
    let snapshotted = false;
    let closing = false;

    const broke = (reason: string) =>
      closing ? Effect.void : retire(generation, reason);

    /** Takes one frame of the child's stream, answering why it breaks the stream. */
    const receive = (frame: Child.Entry): string | undefined => {
      if (gone !== null) {
        return;
      }

      const data = frame.data;

      if (frame.event === "reset") {
        return "its stream reset";
      }

      if (frame.event === "ready") {
        if (!snapshotted && opening !== null) {
          const document = opening;
          contents = {
            cells: new Map(
              document.order.flatMap((id) => {
                const cell = snapshot.get(id);

                return cell === undefined ? [] : [[id, cell] as const];
              }),
            ),
            etag: document.etag,
            orderEtag: document.order_etag,
          };
        }
        snapshotted = true;
        Deferred.doneUnsafe(ready, Exit.void);

        return;
      }

      const decoded = Child.decodeSafely({ event: frame.event, data });

      if (decoded?._tag === "Invalid") {
        return decoded.message;
      }

      if (!snapshotted) {
        if (frame.event === "cell") {
          const cell = Schema.decodeUnknownSync(
            Schema.Struct({ cell: Protocol.Schemas.Cell }),
          )(data).cell;

          snapshot.set(cell.id, {
            id: cell.id,
            code: cell.code ?? "",
            name: cell.name,
            config: cell.config,
            etag: cell.etag,
          });
        } else if (frame.event === "document") {
          // The protocol lets the document frame come before or after its cells, so the
          // contents are assembled once `ready` ends the snapshot.
          opening = Schema.decodeUnknownSync(
            Schema.Struct({ document: Protocol.Schemas.Document }),
          )(data).document;
        }
      }

      if (decoded?._tag === "Runtime") {
        runtime = decoded.runtime;
      } else if (decoded?._tag === "Run") {
        const { id, state } = decoded.run;

        runs.set(id, state.status);
        for (const cancellation of cancelling) {
          if (
            cancellation.runId === id &&
            progress[state.status] > progress[cancellation.furthest]
          ) {
            cancellation.furthest = state.status;
          }
        }
      } else if (frame.event === "run.removed") {
        // The child releases only a completed run.
        const { id } = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))(
          data,
        );

        runs.delete(id);
        for (const cancellation of cancelling) {
          if (cancellation.runId === id) {
            cancellation.furthest = "completed";
          }
        }
      }

      records.deliver({ event: frame.event, data });
      settle();
    };

    // The stream is one connection: it never resumes, since a resumed or reset stream
    // could hide what the process admitted meanwhile, so its end retires the process.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const response = yield* fetching(
          generation.client.Notebook.events({
            params: { notebookId },
            query: {},
            headers: {},
            responseMode: "response-only",
          }),
        );

        if (response.status !== 200) {
          return yield* broke(`its stream answered ${response.status}`);
        }

        yield* frames(response).pipe(
          Stream.runForEach((frame) =>
            Effect.suspend(() => {
              const broken = receive(frame);

              return broken === undefined ? Effect.void : broke(broken);
            }),
          ),
        );
        yield* broke("its stream ended");
      }),
    ).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : broke(`its stream broke: ${Cause.pretty(cause)}`),
      ),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          closing = true;
        }),
      ),
      Effect.forkScoped,
    );

    yield* Deferred.await(ready).pipe(
      Effect.timeoutOrElse({
        duration: bound,
        orElse: () => lost(generation, "did not open a child's stream"),
      }),
    );

    const incoming = yield* options.files.incoming(notebookId);
    const api = generation.client.Notebook;
    const params = { notebookId };
    /** The client of a runtime's session, which runs and input replies need. */
    const session = (runtimeId: string) =>
      connect(generation.server, `host-${runtimeId}`);
    const runtimeOf = () =>
      runtime !== null && runtime.state.status !== "ended" ? runtime : null;

    /** Brings the kept document to what an accepted edit made of it. */
    const apply = (
      changes: ReadonlyArray<Protocol.Change>,
      answer: Protocol.EditResponse,
    ) => {
      const cells = new Map(contents.cells);

      for (const change of changes) {
        if (change.kind === "create_cell" || change.kind === "replace_cell") {
          const known = cells.get(change.cell.id);

          cells.set(change.cell.id, {
            id: change.cell.id,
            code: change.cell.code,
            name: change.cell.name ?? known?.name ?? "_",
            config: { ...config, ...known?.config, ...change.cell.config },
            etag: answer.cells[change.cell.id]?.etag ?? known?.etag ?? "",
          });
        } else if (change.kind === "delete_cell") {
          cells.delete(change.id);
        }
      }

      contents = {
        cells: new Map(
          answer.document.order.flatMap((id) => {
            const cell = cells.get(id);

            return cell === undefined ? [] : [[id, cell] as const];
          }),
        ),
        etag: answer.document.etag,
        orderEtag: answer.document.order_etag,
      };
    };

    const child: Child.Child = {
      id: notebookId,
      forms: Python.bound({
        incoming,
        path: options.files.path,
        limit: options.spool.limit,
      }),
      document: Effect.sync(() => contents),
      edit: (changes) =>
        send(generation, "notebook.edit", () =>
          api.edit({
            params,
            headers: { idempotencyKey: key() },
            payload: { changes },
          }),
        ).pipe(
          Effect.flatMap((answer) => {
            if (!answer.ok) {
              return Effect.fail(refusal(answer.problem));
            }

            apply(changes, answer.data);

            return Effect.succeed(answer.data);
          }),
        ),
      live: Effect.sync(runtimeOf),
      start: Effect.gen(function* () {
        const answer = yield* send(generation, "runtime.start", () =>
          api.start({ params, headers: { idempotencyKey: key() }, payload: {} }),
        );

        if (!answer.ok) {
          return yield* refusal(answer.problem);
        }

        const started = answer.data.body;

        yield* until(
          () => runtime?.id === started.id && runtime.state.status !== "starting",
          `runtime ${started.id} ready`,
        );

        const settled = runtimeOf();

        if (settled?.id !== started.id || settled.state.status !== "ready") {
          return yield* new Child.ChildError({
            message:
              runtime?.state.status === "ended" &&
              runtime.state.outcome.kind === "failed"
                ? (runtime.state.outcome.message ?? `${owner.name} could not start`)
                : `${owner.name} could not start`,
          });
        }

        return settled;
      }),
      stop: Effect.gen(function* () {
        const answer = yield* send(generation, "runtime.stop", () =>
          api.stop({ params, headers: { idempotencyKey: key() } }),
        );

        if (!answer.ok) {
          return answer.problem._tag === "NoRuntimeProblem"
            ? undefined
            : yield* refusal(answer.problem);
        }

        const stopped = answer.data;

        yield* until(
          () => runtime?.id !== stopped.id || runtime.state.status === "ended",
          `runtime ${stopped.id} ended`,
        );
      }),
      run: (cells) =>
        Effect.gen(function* () {
          const held = runtimeOf();

          if (held === null) {
            return yield* new Child.ChildError({
              message: `${owner.name} has no runtime`,
            });
          }

          const client = yield* session(held.id);
          const answer = yield* send(
            generation,
            "runtime.run",
            (sessioned) =>
              sessioned.Notebook.run({
                params,
                headers: { idempotencyKey: key() },
                payload: {
                  cells: cells.map((cell) => ({
                    id: Protocol.Schemas.CellId.make(cell.id),
                    etag: Protocol.Schemas.Etag.make(cell.etag),
                  })),
                },
              }),
            client,
          );

          return answer.ok ? answer.data : yield* refusal(answer.problem);
        }),
      // A cancellation has taken effect once the stream shows the run as far as the
      // answer did, or once the process has exited. It watches the stream from before
      // the request, so a run the child completed and removed meanwhile counts.
      cancel: (runId) =>
        Effect.suspend(() => {
          const cancellation = { runId, furthest: runs.get(runId) ?? "queued" };

          cancelling.add(cancellation);

          return Effect.gen(function* () {
            const answer = yield* send(generation, "runtime.cancel", () =>
              api.cancel({
                params: { ...params, runId: Protocol.Schemas.RunId.make(runId) },
                headers: { idempotencyKey: key() },
              }),
            );

            if (!answer.ok) {
              return;
            }

            const run = answer.data;

            yield* until(
              () => progress[cancellation.furthest] >= progress[run.state.status],
              `run ${runId} ${run.state.status}`,
            );
          }).pipe(Effect.ensuring(Effect.sync(() => cancelling.delete(cancellation))));
        }).pipe(
          Effect.catch(() =>
            generation.state === "live"
              ? Effect.void
              : Deferred.await(generation.retired),
          ),
        ),
      reply: (inputId, value) =>
        Effect.gen(function* () {
          const held = runtimeOf();

          if (held === null) {
            return yield* new Protocol.Problems.NotFoundProblem({
              detail: `${owner.name} has no runtime`,
            });
          }

          const client = yield* session(held.id);
          const answer = yield* send(
            generation,
            "input.reply",
            (sessioned) =>
              sessioned.Notebook.reply({
                params: { ...params, inputId: Protocol.Schemas.ItemId.make(inputId) },
                headers: { idempotencyKey: key() },
                payload: { value },
              }),
            client,
          );

          if (answer.ok) {
            return;
          }

          const detail = answer.problem.detail ?? answer.problem._tag;

          return yield* answer.problem._tag === "ConflictProblem"
            ? Effect.fail(new Protocol.Problems.ConflictProblem({ detail }))
            : answer.problem._tag === "NotFoundProblem"
              ? Effect.fail(new Protocol.Problems.NotFoundProblem({ detail }))
              : Effect.fail(refusal(answer.problem));
        }),
      analysis: records.analysis,
      drain: records.drain,
      lost: records.lost,
    };

    return child;
  });

  /**
   * Runs a cell that writes a file the engine reads back and asks for a line the engine
   * answers, under the session of the runtime the engine started.
   */
  const probe = (generation: Generation) =>
    Effect.gen(function* () {
      const marker = NodePath.join(generation.root, "probe.txt");
      const asked = Deferred.makeUnsafe<Protocol.Input>();
      const finished = Deferred.makeUnsafe<Protocol.Run>();
      const child = yield* open(generation, {
        name: Ids.make("mori-probe"),
        observe: (record) =>
          Effect.sync(() => {
            if (record._tag === "Input" && record.input.status === "pending") {
              Deferred.doneUnsafe(asked, Exit.succeed(record.input));
            } else if (
              record._tag === "Run" &&
              record.run.state.status === "completed"
            ) {
              Deferred.doneUnsafe(finished, Exit.succeed(record.run));
            }
          }),
        locked: (effect) => effect,
      });
      const code = [
        `with open(${JSON.stringify(marker)}, "w") as _probe:`,
        `    _probe.write("ok")`,
        `assert input("mori probe") == "ok"`,
      ].join("\n");
      const edited = yield* child.edit([
        {
          kind: "create_cell",
          cell: { id: Protocol.Schemas.CellId.make("probe"), code, name: "_", config },
        },
      ]);

      yield* child.start;
      yield* child.run([{ id: "probe", etag: edited.cells["probe"]?.etag ?? "" }]);

      const input = yield* Deferred.await(asked).pipe(Effect.timeout(bound));

      yield* child.reply(input.id, "ok");

      const run = yield* Deferred.await(finished).pipe(Effect.timeout(bound));
      const written = yield* Effect.promise(() =>
        NodeFs.readFile(marker, "utf8").catch(() => null),
      );

      if (run.state.status !== "completed" || run.state.outcome.kind !== "succeeded") {
        return yield* new Child.ChildError({
          message: `the probe cell did not succeed: ${
            run.state.status === "completed"
              ? run.state.outcome.kind === "failed"
                ? (run.state.outcome.message ?? "failed")
                : run.state.outcome.kind
              : run.state.status
          }`,
        });
      }

      if (written !== "ok") {
        return yield* new Child.ChildError({
          message: "the probe cell's file did not reach the composite",
        });
      }

      yield* child.stop;
    }).pipe(Effect.scoped);

  /** Starts a process in a folder of its own and proves it with the probe. */
  const spawn = Effect.gen(function* () {
    count += 1;

    const root = NodePath.join(options.directory, `g${count}`);
    const notebooks = NodePath.join(root, "notebooks");
    const own = yield* Scope.fork(scope);

    const generation = yield* Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.promise(async () => {
          await NodeFs.mkdir(notebooks, { recursive: true, mode: 0o700 });
          await NodeFs.writeFile(NodePath.join(notebooks, "pyproject.toml"), pyproject);
        }),
        () => Effect.promise(() => NodeFs.rm(root, { recursive: true, force: true })),
      );

      const server = yield* serve({
        checkout: options.checkout,
        notebooks,
        state: NodePath.join(root, "state"),
      }).pipe(Effect.mapError((error) => unavailable(error.message)));
      const client = yield* connect(server);
      const projectId = yield* Effect.scoped(
        Effect.gen(function* () {
          const response = yield* fetching(
            client.Host.events({
              query: { kinds: "project" },
              headers: {},
              responseMode: "response-only",
            }),
          );
          const found = yield* frames(response).pipe(
            Stream.takeUntil((frame) => frame.event === "ready"),
            Stream.runCollect,
          );

          for (const frame of found) {
            if (frame.event === "project") {
              return Schema.decodeUnknownSync(
                Schema.Struct({ project: Protocol.Schemas.Project }),
              )(frame.data).project.id;
            }
          }

          return yield* unavailable("marimo serves no project");
        }),
      ).pipe(
        Effect.timeoutOrElse({
          duration: bound,
          orElse: () => Effect.fail(unavailable("marimo did not list its project")),
        }),
        Effect.catch((error) =>
          Effect.fail(isChildError(error) ? error : unavailable(String(error))),
        ),
      );

      return {
        root,
        server,
        client,
        projectId,
        state: "live",
        children: new Set(),
        retired: Deferred.makeUnsafe<void>(),
        scope: own,
      } satisfies Generation;
    }).pipe(
      Scope.provide(own),
      Effect.onError(() => Scope.close(own, Exit.void)),
    );

    yield* probe(generation).pipe(
      Effect.catch((error) =>
        Effect.andThen(
          retire(generation, `its probe failed: ${error.message}`),
          Effect.fail(unavailable(error.message)),
        ),
      ),
      // No later open finds a process whose probe a stop interrupted, so it ends here.
      Effect.onInterrupt(() => retire(generation, "its start was interrupted")),
    );

    current = generation;

    return generation;
  });

  /** The live generation, starting one when there is none. */
  const live = once.withPermits(1)(
    Effect.suspend(() =>
      current !== null && current.state === "live" ? Effect.succeed(current) : spawn,
    ),
  );

  const remote: Engines.Remote = {
    open: (options) => Effect.flatMap(live, (generation) => open(generation, options)),
  };

  return remote;
});
