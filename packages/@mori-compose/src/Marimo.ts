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
 * that resets or breaks, a probe that fails, or an exit. Retiring ends the process with
 * `SIGTERM`, then `SIGKILL` after a grace period, and every child notebook in it
 * reports that its owner's account of it is gone. Each request goes once, under a key
 * of its own, and is never sent again, so nothing a retired process admitted can run.
 * The next child opens a fresh process on a new port with a new token. A request that
 * changes a child runs to its end though whoever asked for it is interrupted, so giving
 * up on one is no ambiguity.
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
import * as Value from "@mori/core/Value";
import { ClientApi } from "@mori/protocol";
import { discoverHosts } from "@marimo-team/client/node";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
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
import * as Scratch from "./Scratch.ts";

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
  /** marimo settings that win over the person's own, as `MARIMO_<PATH>` variables. */
  readonly settings?: Readonly<Record<string, string>> | undefined;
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
export const serve = (options: ServeOptions) =>
  Effect.map(supervised(options), ({ server }) => server);

/**
 * Starts `marimo edit` as {@link serve} does, with a wait for the process to exit. Another
 * program can take the free port before marimo listens on it, so it then looks for one again.
 */
const supervised = (options: ServeOptions) =>
  Effect.retry(spawned(options), {
    times: 2,
    while: (error) => /address already in use/i.test(error.message),
  });

const spawned = Effect.fnUntraced(function* (options: ServeOptions) {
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
          env: {
            ...process.env,
            // A clock time without a zone reads as the same moment on every server.
            TZ: "UTC",
            ...(options.state !== undefined && { XDG_STATE_HOME: options.state }),
            ...options.settings,
          },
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
    Effect.retry(Schedule.spaced("250 millis")),
    // marimo publishes its record before it listens, so another program that holds the
    // port can get the request and never answer it.
    Effect.raceFirst(
      Effect.andThen(
        Effect.promise(() => ended),
        Effect.fail(new MarimoError({ message: "marimo exited" })),
      ),
    ),
    Effect.timeout("60 seconds"),
    Effect.mapError(
      () =>
        new MarimoError({
          message: `marimo edit did not start${exited ? "" : " in 60 seconds"}${errors ? `:\n${errors}` : ""}`,
        }),
    ),
  );

  const server: Server = { url: record.url, token: record.token };

  return { server, exited: Effect.promise(() => ended) };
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

/**
 * marimo's own runtime settings for a private process, which make every run lazy.
 *
 * The composite decides what runs. A kernel that ran the readers of a cell by itself would
 * do so before the composite gave them the values of other engines. A project file would
 * only count in the folder mori was started from, so the settings go in the environment.
 */
const settings = {
  MARIMO_RUNTIME_ON_CELL_CHANGE: "lazy",
  MARIMO_RUNTIME_AUTO_INSTANTIATE: "false",
};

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

const processGone = Effect.fail(new Child.ChildError({ message: processLost }));

/** How long a run may go on after it was cancelled, as long as a cell of any engine. */
const grace = Duration.seconds(1);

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
  /** How long all the requests of a process's probe may take together. */
  const patience = Duration.times(bound, 2);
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
    Effect.andThen(retire(generation, reason), processGone);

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
        return processGone;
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

  /**
   * Stops the runtime of a notebook and deletes it. A process that does not answer either
   * is retired, which ends what the notebook ran, and a retired one has nothing to remove.
   */
  const remove = (generation: Generation, id: string) => {
    const api = generation.client.Notebook;
    const params = { notebookId: Protocol.Schemas.NotebookId.make(id) };

    // Each request carries a key of its own: marimo fingerprints a keyed request by its
    // operation and refuses a second operation under the same key.
    return send(generation, "runtime.stop", () =>
      api.stop({ params, headers: { idempotencyKey: key() } }),
    ).pipe(
      Effect.andThen(
        send(generation, "notebook.delete", () =>
          api.delete({ params, headers: { idempotencyKey: key() } }),
        ),
      ),
      Effect.ignore,
    );
  };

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
    /** The values the child's names hold, as the stream last showed them. */
    const variables = new Map<string, Protocol.Variable>();
    /** The scratch executions the stream shows, by id. */
    const scratches = new Map<string, Protocol.Execution>();
    /** Who hears of each record. */
    const listeners = new Set<() => void>();
    const watchers = new Set<{
      readonly test: () => boolean;
      readonly done: Deferred.Deferred<void, Child.ChildError>;
    }>();
    let gone: string | null = null;

    const settle = () => {
      for (const changed of listeners) {
        changed();
      }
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

    /** Waits until the stream shows what `test` asks for, or the child is lost. */
    const shown = (test: () => boolean) =>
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
          Effect.ensuring(Effect.sync(() => watchers.delete(watcher))),
        );
      });
    /** Waits as {@link shown} does, within the bound. */
    const until = (test: () => boolean, waiting: string) =>
      Effect.timeoutOrElse(shown(test), {
        duration: bound,
        orElse: () =>
          lost(generation, `did not show ${waiting} in ${Duration.format(bound)}`),
      });

    // The child learns of a retirement from before its first request, since a process that
    // is ending can still answer one.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        generation.children.add(lose);

        if (generation.state !== "live") {
          lose(processLost);
        }
      }),
      () => Effect.sync(() => generation.children.delete(lose)),
    );

    const created = yield* Child.lend(
      generation.scope,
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
      (record) => remove(generation, record.id),
      processGone,
    );
    const notebookId = created.id;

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
      } else if (decoded?._tag === "Variable") {
        variables.set(decoded.variable.id, decoded.variable);
      } else if (decoded?._tag === "VariableRemoved") {
        variables.delete(decoded.id);
      } else if (decoded?._tag === "Execution") {
        if (decoded.execution.cell_id === null) {
          scratches.set(decoded.execution.id, decoded.execution);
        }
      } else if (decoded?._tag === "ExecutionRemoved") {
        scratches.delete(decoded.id);
        for (const [id, variable] of variables) {
          if (variable.execution_id === decoded.id) {
            variables.delete(id);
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

    const api = generation.client.Notebook;
    const params = { notebookId };
    /** The client of a runtime's session, which runs and input replies need. */
    const session = (runtimeId: string) =>
      connect(generation.server, `host-${runtimeId}`);
    const runtimeOf = () =>
      gone === null && runtime !== null && runtime.state.status !== "ended"
        ? runtime
        : null;

    /**
     * Sends a request that changes the child, after the ones before it, and to its end
     * though its caller goes away. So the kept document stays what the process holds, and
     * a stop reaches the process after the start it takes back.
     */
    const change = <A>(
      turns: Semaphore.Semaphore,
      operation: string,
      call: () => Effect.Effect<A, unknown>,
      accepted: (data: A) => void = () => {},
    ) =>
      Child.within(
        generation.scope,
        turns.withPermits(1)(
          Effect.tap(send(generation, operation, call), (answer) =>
            Effect.sync(() => {
              if (answer.ok) {
                accepted(answer.data);
              }
            }),
          ),
        ),
        processGone,
      );
    const writes = yield* Semaphore.make(1);
    const lifecycle = yield* Semaphore.make(1);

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

    /**
     * Cancels a run, done once the stream shows the run as far as the answer did, or once
     * the process has exited.
     *
     * marimo sends one signal for a cancellation, and its kernel can miss the one that
     * comes as the run starts. A run that goes on for {@link grace} is cancelled again.
     */
    const cancel = (runId: string) =>
      Effect.suspend(() => {
        // It watches the stream from before the request, so a run the child completed and
        // removed meanwhile counts.
        const cancellation = { runId, furthest: runs.get(runId) ?? "queued" };
        const accepted = Deferred.makeUnsafe<void, Child.ChildError>();

        cancelling.add(cancellation);

        const asking = Effect.gen(function* () {
          for (;;) {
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
            Deferred.doneUnsafe(accepted, Exit.void);
            // A run that is still queued leaves the queue when its cancellation arrives.
            yield* shown(() => cancellation.furthest !== "queued");
            const ended = yield* Effect.timeoutOption(
              shown(() => cancellation.furthest === "completed"),
              grace,
            );

            if (Option.isSome(ended)) {
              return;
            }
          }
        }).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              cancelling.delete(cancellation);
              if (Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)) {
                Deferred.doneUnsafe(accepted, exit);
              }
            }),
          ),
        );

        return Effect.flatMap(Effect.forkIn(asking, generation.scope), (fiber) =>
          Effect.raceFirst(
            Deferred.await(accepted),
            Effect.flatMap(Fiber.await(fiber), () =>
              Deferred.isDoneUnsafe(accepted) ? Deferred.await(accepted) : processGone,
            ),
          ),
        );
      }).pipe(
        Effect.catch(() =>
          generation.state === "live"
            ? Effect.void
            : Deferred.await(generation.retired),
        ),
      );

    const place: Scratch.Place<Child.ChildError> = {
      executions: () => scratches.values(),
      revision: (name) =>
        variables.values().find((variable) => variable.name === name)?.revision,
      watch: (changed) => {
        listeners.add(changed);

        return () => listeners.delete(changed);
      },
      until: shown,
      // marimo can admit the run after the reader left, so the request goes to its end, and
      // a run that nobody waits for is cancelled once its answer names it.
      submit: (code) =>
        Child.lend(
          generation.scope,
          Effect.flatMap(
            send(generation, "runtime.execute", () =>
              api.execute({
                params,
                headers: { idempotencyKey: key() },
                payload: { code },
              }),
            ),
            (answer) =>
              answer.ok
                ? Effect.succeed(answer.data.id)
                : Effect.fail(refusal(answer.problem)),
          ),
          (id) => (runs.get(id) === "completed" ? Effect.void : cancel(id)),
          processGone,
        ),
    };
    const read = (name: string, revision: Protocol.Revision) =>
      Effect.gen(function* () {
        if (runtimeOf() === null) {
          return null;
        }
        const answer = yield* Scratch.read(place, name, yield* options.files.export);

        switch (answer._tag) {
          case "Value":
            // The coordinator alone submits work to the child, so nothing else can have
            // changed the value in place.
            return Scratch.same(answer.revision, revision) ? answer.value : null;
          case "Refused":
            return { refused: answer.message };
          default:
            return null;
        }
      }).pipe(
        Effect.scoped,
        Effect.catchTag("@mori/core/TransferError", ({ message }) =>
          Effect.fail(new Child.ChildError({ message })),
        ),
      );

    const child: Child.Child = {
      id: notebookId,
      forms: Python.bound(options.files),
      readValue: (name, revision, accept) =>
        Value.accepts(accept, "json")
          ? read(name, revision)
          : Effect.succeed({ encoding: "json", mode: "sample" }),
      // A write whose caller went away may still be on its way.
      document: writes.withPermits(1)(Effect.sync(() => contents)),
      edit: (changes) =>
        change(
          writes,
          "notebook.edit",
          () =>
            api.edit({
              params,
              headers: { idempotencyKey: key() },
              payload: { changes },
            }),
          (answer) => apply(changes, answer),
        ).pipe(
          Effect.flatMap((answer) =>
            answer.ok
              ? Effect.succeed(answer.data)
              : Effect.fail(refusal(answer.problem)),
          ),
        ),
      live: Effect.sync(runtimeOf),
      start: Effect.gen(function* () {
        const answer = yield* change(lifecycle, "runtime.start", () =>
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
      // The runtime of a process that is being retired ends as the process exits, with
      // whatever its cells started.
      stop: Effect.gen(function* () {
        const answer = yield* change(lifecycle, "runtime.stop", () =>
          api.stop({ params, headers: { idempotencyKey: key() } }),
        );

        if (!answer.ok) {
          return answer.problem._tag === "NoRuntimeProblem"
            ? undefined
            : yield* refusal(answer.problem);
        }

        const { id } = answer.data;

        yield* until(
          () => runtime?.id !== id || runtime.state.status === "ended",
          `runtime ${id} ended`,
        );
      }).pipe(
        Effect.catch((error) =>
          generation.state === "live"
            ? Effect.fail(error)
            : Deferred.await(generation.retired),
        ),
      ),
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
      cancel,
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
      const asked = Deferred.makeUnsafe<Protocol.Input, Child.ChildError>();
      const finished = Deferred.makeUnsafe<Protocol.Run, Child.ChildError>();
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
            } else if (record._tag === "Lost") {
              const lost = Exit.fail(new Child.ChildError({ message: record.message }));

              Deferred.doneUnsafe(asked, lost);
              Deferred.doneUnsafe(finished, lost);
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

      // A cell that fails before it asks for a line completes its run instead.
      const input = yield* Effect.raceFirst(
        Deferred.await(asked),
        Effect.as(Deferred.await(finished), null),
      );

      if (input !== null) {
        yield* child.reply(input.id, "ok");
      }

      const run = yield* Deferred.await(finished);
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
    }).pipe(
      // A process that is retired first has no notebook left to remove, so nobody waits
      // for it to answer.
      Effect.onInterrupt(() => retire(generation, "its start was given up")),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: patience,
        orElse: () =>
          Effect.fail(
            new Child.ChildError({
              message: `marimo did not finish a test cell in ${Duration.format(patience)}`,
            }),
          ),
      }),
    );

  /** Starts a process in the folder `root`, which both go with the scope. */
  const launch = Effect.fnUntraced(function* (root: string) {
    const notebooks = NodePath.join(root, "notebooks");

    yield* Effect.acquireRelease(
      Effect.promise(async () => {
        await NodeFs.mkdir(notebooks, { recursive: true, mode: 0o700 });
      }),
      () => Effect.promise(() => NodeFs.rm(root, { recursive: true, force: true })),
    );

    const { server, exited } = yield* supervised({
      checkout: options.checkout,
      notebooks,
      state: NodePath.join(root, "state"),
      settings,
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

    return { root, server, client, projectId, exited };
  });

  /**
   * Starts a process in a folder of its own and proves it with the probe. One that fails
   * either, or whose start is interrupted, ends here, since no later open finds it.
   */
  const spawn = Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      count += 1;

      const own = yield* Scope.fork(scope);
      const { exited, ...process } = yield* restore(
        launch(NodePath.join(options.directory, `g${count}`)),
      ).pipe(
        Scope.provide(own),
        Effect.onError(() => Scope.close(own, Exit.void)),
      );
      const generation: Generation = {
        ...process,
        state: "live",
        children: new Set(),
        retired: Deferred.makeUnsafe<void>(),
        scope: own,
      };

      yield* restore(probe(generation)).pipe(
        Effect.onExit((exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : retire(
                generation,
                Cause.hasInterruptsOnly(exit.cause)
                  ? "its start was interrupted"
                  : `its probe failed: ${Cause.pretty(exit.cause)}`,
              ),
        ),
        Effect.mapError((error) => unavailable(error.message)),
      );
      // A process can exit while no child has a stream that would show it.
      yield* exited.pipe(
        Effect.andThen(retire(generation, "its process exited")),
        Effect.forkIn(own),
      );
      current = generation;

      return generation;
    }),
  );

  /** The live generation, starting one when there is none. */
  const live = once.withPermits(1)(
    Effect.suspend(() =>
      current !== null && current.state === "live" ? Effect.succeed(current) : spawn,
    ),
  );

  /**
   * Opens a child in the live process, and once more in a fresh one when that was retired
   * meanwhile. Opening runs nothing of the owner's, so it can begin again.
   */
  const remote: Engines.Remote = {
    operations: ["input.reply", "mori.value.read"],
    open: Effect.fnUntraced(function* (options) {
      const outer = yield* Scope.Scope;
      let used: Generation | undefined;

      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          used = yield* restore(live);
          const own = yield* Scope.fork(outer);

          return yield* restore(open(used, options)).pipe(
            Scope.provide(own),
            Effect.onError(() => Scope.close(own, Exit.void)),
          );
        }),
      ).pipe(
        Effect.retry({
          times: 1,
          while: () => used !== undefined && used.state !== "live",
        }),
      );
    }),
  };

  return remote;
});
