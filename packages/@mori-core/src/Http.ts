/**
 * Serves a {@link Host.Service} over HTTP as the marimo host API.
 *
 * {@link layer} implements every route of {@link Protocol.Api} and guards them the way
 * the protocol requires. A request must arrive over loopback, name a loopback `Host`,
 * and carry the host token as `Authorization: Bearer`. Unknown routes answer `404`,
 * known routes with another method answer `405` with `Allow`, and an unsupported or
 * forbidden operation answers before its request is decoded. Every error is an
 * `application/problem+json` problem. A host that stops answers `503` to what it did not
 * serve and ends its streams.
 *
 * {@link serve} answers a host's clients on a port of this machine. {@link toWebHandler}
 * turns a host layer into a `fetch`-style handler for `Bun.serve`, a Node server through
 * {@link nodeListener}, or requests made in process.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import * as Host from "@mori/core/Host";
 *
 * const app = Http.toWebHandler(Host.layer(), { token: "secret" });
 * const server = Bun.serve({
 *   hostname: "127.0.0.1",
 *   port: 2718,
 *   idleTimeout: 0,
 *   fetch: (request, server) =>
 *     app.handler(request, {
 *       remoteAddress: server.requestIP(request)?.address,
 *       localPort: server.port,
 *     }),
 * });
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { exportMediaTypes } from "@mori/protocol/Relations";
import type { Duration } from "effect";
import {
  Cause,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  Stream,
} from "effect";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { replay } from "@mori/protocol";
import * as Access from "./Access.ts";
import * as Value from "./Value.ts";
import * as Host from "./Host.ts";
import * as Idempotency from "./Idempotency.ts";
import * as Protocol from "./Protocol.ts";
import { Problems } from "./Protocol.ts";
import * as Records from "./Records.ts";
import * as Trace from "./Trace.ts";

/** The connection a request arrived on, for transports that do not report it. */
export type Connection = Access.Connection;

/** The connection of the current request. Defaults to an unknown peer, which is refused. */
export const Connection = Context.Reference<Connection>("@mori/core/Http/Connection", {
  defaultValue: () => ({}),
});

/** How the API is served. */
export interface Options {
  /** The secret clients send as `Authorization: Bearer <token>`. */
  readonly token: Redacted.Redacted<string> | string;
  /**
   * Origins allowed to call the API from a browser.
   *
   * Defaults to none, so responses carry no CORS headers. An allowed origin receives
   * `Access-Control-Allow-Origin` on its responses and an answer to its preflights.
   */
  readonly origins?: ReadonlyArray<string> | undefined;
  /** How long an idle stream waits before writing `: ping`. Defaults to 15 seconds. */
  readonly pingInterval?: Duration.Input | undefined;
}

// ---- problems ---------------------------------------------------------

const encodeProblem = Schema.encodeSync(Problems.Problem);

/** Encodes a protocol problem as an `application/problem+json` response. */
const problem = (
  error: Schema.Schema.Type<typeof Problems.Problem>,
  headers: Record<string, string> = {},
) =>
  HttpServerResponse.text(JSON.stringify(encodeProblem(error)), {
    status: error.status,
    contentType: "application/problem+json",
    headers,
  });

const decodeDetail = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ detail: Schema.String })),
);

/** The detail of the problem a response carries, or its status when it carries none. */
const detailOf = ({ body, status }: HttpServerResponse.HttpServerResponse) =>
  Option.match(
    body._tag === "Uint8Array"
      ? decodeDetail(new TextDecoder().decode(body.body))
      : Option.none(),
    { onNone: () => `HTTP ${status}`, onSome: ({ detail }) => detail },
  );

/** A problem the protocol has no class for, as an `application/problem+json` body. */
const unlisted = (status: number, title: string, detail: string) =>
  JSON.stringify({ type: "about:blank", title, status, detail });

/**
 * The answer to a request a stopping host did not serve. A client that repeats it reaches
 * the next host, or learns that there is none.
 */
const stopped = () =>
  HttpServerResponse.text(
    unlisted(503, "Service Unavailable", "The host is stopping, so ask again"),
    { status: 503, contentType: "application/problem+json" },
  );

// ---- routes -----------------------------------------------------------

interface Route extends Protocol.Route {
  readonly pattern: RegExp;
}

/** The routes of an API, matched by their path patterns. */
const compile = (api: Protocol.Routes): ReadonlyArray<Route> =>
  Protocol.routes(api).map((route) => ({
    ...route,
    pattern: new RegExp(
      `^${route.path.replaceAll(/:([a-z_]+)/g, (_match: string, name: string) => `(?<${name}>[^/]+)`)}$`,
    ),
  }));

/** The parameters a path matched, decoded as the handlers read them, or null when one is malformed. */
function decoded(groups: Readonly<Record<string, string>>) {
  try {
    return Object.fromEntries(
      Object.entries(groups).map(([name, value]) => [name, decodeURIComponent(value)]),
    );
  } catch {
    return null;
  }
}

/** The route a path and method name with its parameters, or why none does. */
function route(routes: ReadonlyArray<Route>, method: string, pathname: string) {
  const candidates = routes.flatMap((candidate) => {
    const match = candidate.pattern.exec(pathname);
    const params = match && decoded(match.groups ?? {});

    return params ? [{ ...candidate, params }] : [];
  });

  if (candidates.length === 0) {
    return { _tag: "NotFound" } as const;
  }
  const matched = candidates.find((candidate) => candidate.method === method);

  if (!matched) {
    const allow = [...new Set(candidates.map((candidate) => candidate.method))].sort();

    return { _tag: "MethodNotAllowed", allow } as const;
  }

  return { _tag: "Matched", ...matched } as const;
}

// ---- access -----------------------------------------------------------

/** The answer to a request {@link Access.refuse} refused. */
const refused = (refusal: Access.Refusal) => {
  switch (refusal) {
    case "peer":
      return problem(
        new Problems.ForbiddenProblem({
          detail: "This server answers only this machine",
        }),
      );
    case "host":
      return problem(
        new Problems.ForbiddenProblem({
          detail: "This server answers only its own address",
        }),
      );
    case "token":
      return problem(
        new Problems.UnauthorizedProblem({
          detail: "Send this server's token as `Authorization: Bearer <token>`",
        }),
        { "www-authenticate": "Bearer" },
      );
  }
};

/** The guard every request passes before it reaches a route. */
const security = (options: Options) =>
  HttpRouter.middleware(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      const routes = [
        Protocol.Api,
        ...host.features.map((feature) => feature.api),
      ].flatMap(compile);

      const token = Redacted.isRedacted(options.token)
        ? Redacted.value(options.token)
        : options.token;

      const origins = new Set(options.origins ?? []);

      return (httpEffect) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const connection = yield* Connection;
          const headers = request.headers;
          const origin = headers.origin;

          const cors: Record<string, string> =
            origin !== undefined && origins.has(origin)
              ? { "access-control-allow-origin": origin, vary: "Origin" }
              : {};

          const reply = (response: HttpServerResponse.HttpServerResponse) =>
            HttpServerResponse.setHeaders(response, cors);

          const refusal = Access.refuse(
            { host: headers.host, authorization: headers.authorization },
            {
              remoteAddress: Option.getOrElse(
                request.remoteAddress,
                () => connection.remoteAddress,
              ),
              localPort: connection.localPort,
            },
            token,
          );

          // A browser sends a preflight without the token, so that check waits for it.
          if (refusal === "peer" || refusal === "host") {
            return reply(refused(refusal));
          }

          const pathname = new URL(request.url, "http://localhost").pathname;

          const found = route(
            routes,
            request.method === "OPTIONS"
              ? (headers["access-control-request-method"] ?? "OPTIONS")
              : request.method,
            pathname,
          );

          if (request.method === "OPTIONS" && "access-control-allow-origin" in cors) {
            if (found._tag !== "Matched") {
              return reply(HttpServerResponse.empty({ status: 204 }));
            }

            return reply(
              HttpServerResponse.empty({
                status: 204,
                headers: {
                  "access-control-allow-methods": found.method,
                  "access-control-allow-headers":
                    headers["access-control-request-headers"] ?? "",
                  "access-control-max-age": "600",
                },
              }),
            );
          }

          if (refusal !== null) {
            return reply(refused(refusal));
          }

          if (host.stopping()) {
            return reply(stopped());
          }

          const matched =
            request.method === "OPTIONS" ? route(routes, "OPTIONS", pathname) : found;

          if (matched._tag === "NotFound") {
            return reply(
              problem(new Problems.NotFoundProblem({ detail: `No route ${pathname}` })),
            );
          }

          if (matched._tag === "MethodNotAllowed") {
            return reply(
              problem(
                new Problems.MethodNotAllowedProblem({
                  detail: `${pathname} does not accept ${request.method}`,
                }),
                { allow: matched.allow.join(", ") },
              ),
            );
          }

          if (
            matched.operation !== "events" &&
            matched.operation !== "notebook.events"
          ) {
            const rejected = yield* host
              .check(matched.operation, matched.params.notebook_id ?? null)
              .pipe(Effect.flip, Effect.option);

            if (Option.isSome(rejected)) {
              return reply(problem(rejected.value));
            }
          }

          const ids = {
            operation: matched.operation,
            ...(matched.params.notebook_id !== undefined && {
              notebook_id: matched.params.notebook_id,
            }),
          };

          yield* Effect.annotateCurrentSpan(ids);

          let superseded = false;
          const response = yield* httpEffect.pipe(
            Effect.provideService(Idempotency.Superseded, () => {
              superseded = true;
            }),
            // The problem of a typed failure says why, as it does to the client.
            Effect.tap((answered) =>
              answered.status === 500
                ? Effect.logError("mori.http.failed").pipe(
                    Effect.annotateLogs({ detail: detailOf(answered) }),
                  )
                : Effect.void,
            ),
            Effect.catchDefect((defect) =>
              Effect.as(
                Effect.logError("mori.http.failed", Cause.die(defect)),
                problem(new Problems.InternalProblem({ detail: "The host failed" })),
              ),
            ),
            Effect.catchCause((cause) =>
              host.stopping() && Cause.hasInterruptsOnly(cause)
                ? Effect.succeed(stopped())
                : Effect.failCause(cause),
            ),
            Effect.annotateLogs(ids),
          );

          // What a host refuses while it stops may only say that its parts are gone.
          return reply(
            host.stopping() && response.status >= 400
              ? stopped()
              : superseded
                ? HttpServerResponse.setHeader(
                    response,
                    replay.header,
                    replay.superseded,
                  )
                : response,
          );
        });
    }),
    { global: true },
  );

// ---- handlers ---------------------------------------------------------

/** Parses `If-Match` into strong etags. Weak etags never match, and `*` matches any. */
function ifMatch(header: string | undefined): ReadonlyArray<string> | undefined {
  if (header === undefined || header.trim() === "*") {
    return undefined;
  }

  return header
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !part.startsWith("W/"))
    .map((part) => part.replaceAll(/^"|"$/g, ""));
}

const events = (stream: Stream.Stream<Records.Entry>, options: Options) =>
  HttpServerResponse.stream(
    Records.sse(stream, { pingInterval: options.pingInterval }),
    {
      contentType: "text/event-stream",
      headers: { "cache-control": "no-cache" },
    },
  );

const hostGroup = (options: Options) =>
  HttpApiBuilder.group(Protocol.Api, "Host", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;

      return handlers
        .handle("create", ({ headers, payload }) =>
          host.create({ key: headers.idempotencyKey, body: payload }),
        )
        .handle("events", ({ query, headers }) =>
          host
            .events({ cursor: headers.cursor, kinds: query.kinds })
            .pipe(Effect.map((stream) => events(stream, options))),
        );
    }),
  );

const exportFailure = () =>
  new Problems.InternalProblem({
    detail: "Could not open the completed table export",
  });

const notebookGroup = (options: Options) =>
  HttpApiBuilder.group(Protocol.Api, "Notebook", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;

      return handlers.handleAll({
        delete: ({ params, headers }) =>
          host.delete({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: {},
          }),
        edit: ({ params, headers, payload }) =>
          host.edit({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: payload,
          }),
        events: ({ params, query, headers }) =>
          host
            .events({
              notebookId: params.notebookId,
              cursor: headers.cursor,
              kinds: query.kinds,
              runId: query.runId,
              attachment: {
                identity: headers.attachmentIdentity,
                kind: headers.attachmentKind,
                name: headers.attachmentName,
              },
            })
            .pipe(Effect.map((stream) => events(stream, options))),
        open: ({ params, headers }) =>
          host.open({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: {},
          }),
        reply: ({ params, headers, payload }) =>
          host.reply({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: { inputId: params.inputId, value: payload.value },
          }),
        interrupt: ({ params, headers }) =>
          host.interrupt({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: {},
          }),
        cancel: ({ params, headers }) =>
          host.cancel({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: { runId: params.runId },
          }),
        restart: ({ params, headers }) =>
          host.restart({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: {},
          }),
        run: ({ params, headers, payload }) =>
          host.run({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: payload,
          }),
        execute: ({ params, headers, payload }) =>
          host.execute({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: payload,
          }),
        start: ({ params, headers, payload }) =>
          host
            .start({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: { decisions: payload.decisions },
            })
            .pipe(
              Effect.map(({ runtime, started }) =>
                started
                  ? { status: 202 as const, body: runtime }
                  : { status: 200 as const, body: runtime },
              ),
            ),
        stop: ({ params, headers }) =>
          host.stop({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: {},
          }),
        save: ({ params, headers, payload }) =>
          host.save({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: {
              decisions: payload.decisions,
              ifMatch: ifMatch(headers.expectedEtag),
            },
          }),
        update: ({ params, headers, payload }) =>
          host.update({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: payload,
          }),
        emit: ({ params, headers, payload }) =>
          host.emit({
            key: headers.idempotencyKey,
            notebookId: params.notebookId,
            body: payload,
          }),
      });
    }),
  );

/** Handlers of the extensions the core serves, one group for each. */
const extensionGroups = Layer.mergeAll(
  HttpApiBuilder.group(Protocol.Api, "mori.notebook", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return handlers.handle("configure", ({ params, payload, headers }) => {
        const { base_etag: baseEtag, ...change } = payload;
        return host.configure({
          key: headers.idempotencyKey,
          notebookId: params.notebookId,
          body: { baseEtag, change },
        });
      });
    }),
  ),
  HttpApiBuilder.group(Protocol.Api, "mori.binding", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return handlers.handle("commit", ({ params, payload, headers }) =>
        host.commitBinding({
          key: headers.idempotencyKey,
          notebookId: params.notebookId,
          body: { ...payload, id: params.id },
        }),
      );
    }),
  ),
  HttpApiBuilder.group(Protocol.Api, "mori.cell", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return handlers.handle("try", ({ params, payload, headers }) =>
        host.tryCell({
          key: headers.idempotencyKey,
          notebookId: params.notebookId,
          body: { ...payload, id: params.id },
        }),
      );
    }),
  ),
  HttpApiBuilder.group(Protocol.Api, "mori.result", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return handlers.handle("solve", ({ params, payload }) =>
        host.solve(params.notebookId, payload),
      );
    }),
  ),
  HttpApiBuilder.group(Protocol.Api, "mori.relation", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return handlers
        .handle("query", ({ params, payload }) =>
          host.queryRelation(
            params.notebookId,
            params.executionId,
            payload.revision,
            payload.query,
          ),
        )
        .handle("export", ({ params, payload }) =>
          Effect.gen(function* () {
            const directory = yield* Effect.acquireRelease(
              Effect.tryPromise({
                try: () =>
                  NodeFs.promises.mkdtemp(
                    NodePath.join(NodeOs.tmpdir(), "mori-export-"),
                  ),
                catch: exportFailure,
              }),
              (path) =>
                Effect.promise(() =>
                  NodeFs.promises.rm(path, { recursive: true, force: true }),
                ),
            );
            const path = NodePath.join(directory, "result");
            yield* host.exportRelation(
              params.notebookId,
              params.executionId,
              payload.revision,
              payload.format,
              payload.selection,
              path,
            );
            const file = yield* Effect.tryPromise({
              try: () => NodeFs.promises.stat(path),
              catch: exportFailure,
            });
            return HttpServerResponse.stream(
              Stream.suspend(() =>
                Stream.fromAsyncIterable<Uint8Array, unknown>(
                  NodeFs.createReadStream(path),
                  (error) => error,
                ),
              ),
              {
                contentType: exportMediaTypes[payload.format],
                contentLength: file.size,
                headers: { "cache-control": "no-store" },
              },
            );
          }),
        );
    }),
  ),
  HttpApiBuilder.group(Protocol.Api, "mori.output", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return handlers.handle("read", ({ params, query }) =>
        Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
          notebook.readOutput(params.outputId, query.revision),
        ),
      );
    }),
  ),
  HttpApiBuilder.group(Protocol.Api, "mori.value", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return handlers.handle("read", ({ params, query, headers }) =>
        Effect.gen(function* () {
          const notebook = yield* host.notebook(params.notebookId);
          const capture = yield* notebook.readValue(
            query.name,
            { execution_id: query.executionId, update: query.update },
            headers.accept,
          );
          const digest = NodeCrypto.createHash("sha256");
          for (const chunk of capture.chunks) {
            digest.update(chunk);
          }
          return HttpServerResponse.stream(Stream.fromIterable(capture.chunks), {
            contentType: Value.mediaTypes[capture.encoding],
            headers: {
              "cache-control": "no-store",
              "mori-capture": capture.mode,
              "mori-digest": digest.digest("hex"),
              "mori-captured-at": capture.capturedAt,
            },
          });
        }),
      );
    }),
  ),
);

/** Admits every request that reached a route, because {@link security} checked its token. */
const admitted = Layer.succeed(
  Protocol.Host.HostToken,
  Protocol.Host.HostToken.of({ hostToken: (httpEffect) => httpEffect }),
);

/** What a group of handlers needs beside the host. */
const handlerServices = Layer.merge(admitted, Protocol.Host.RequestValidation.layer);

/**
 * Routes for the host API, the routes of the host's features, and the guard in front
 * of them. Requires {@link Host.Service}.
 */
export const layer = (options: Options) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return Layer.mergeAll(
        HttpApiBuilder.layer(Protocol.Api).pipe(
          Layer.provide(
            Layer.mergeAll(
              hostGroup(options),
              notebookGroup(options),
              extensionGroups,
            ).pipe(Layer.provideMerge(handlerServices)),
          ),
        ),
        ...host.features.map((feature) =>
          feature.routes.pipe(Layer.provide(handlerServices)),
        ),
      );
    }),
  ).pipe(Layer.merge(security(options)), Layer.provide(HttpServer.layerServices));

/** A `fetch`-style handler and the function that releases the host behind it. */
export interface WebHandler {
  /** Answers one request. Pass the connection when the transport knows it. */
  readonly handler: (request: Request, connection?: Connection) => Promise<Response>;
  /** Closes the host, its notebooks, and their backends. */
  readonly dispose: () => Promise<void>;
  /**
   * Whether a request passes the loopback, `Host`, and token checks.
   *
   * Transports call it before reading a body, so a refused request never buffers one.
   * The handler still checks every request itself.
   */
  readonly admits?: ((headers: Headers, connection: Connection) => boolean) | undefined;
  /**
   * Logs why a transport closed a connection without an answer, as when the host could
   * not be built or a response broke off.
   */
  readonly failed?: ((error: unknown) => void) | undefined;
}

const credentials = (headers: Headers): Access.Credentials => ({
  host: headers.get("host") ?? undefined,
  authorization: headers.get("authorization") ?? undefined,
});

/**
 * Serves a host layer as a `fetch`-style handler.
 *
 * The host is built on the first request and shared by every request after it. The
 * handler runs apart from the program that makes it, so pass that program's `context`
 * for the host to log and trace where the program does. Defaults to Effect's loggers,
 * which write to standard output, and to no export of spans.
 */
export function toWebHandler<E>(
  host: Layer.Layer<Host.Service, E>,
  options: Options & { readonly context?: Context.Context<never> | undefined },
): WebHandler {
  const observers = Trace.observers(options.context ?? Context.empty());
  // Each request that fails is logged where it fails, and every request has a span.
  const app = HttpRouter.toWebHandler(
    layer(options).pipe(
      Layer.provideMerge(host),
      Layer.provideMerge(Layer.succeedContext(observers)),
    ),
    { disableLogger: true },
  );

  const token = Redacted.isRedacted(options.token)
    ? Redacted.value(options.token)
    : options.token;

  return {
    handler: (request, connection = {}) =>
      app.handler(request, Context.make(Connection, connection)),
    dispose: app.dispose,
    admits: (headers, connection) =>
      Access.refuse(credentials(headers), connection, token) === null,
    failed: (error) => {
      Effect.runForkWith(observers)(
        Effect.logError("mori.http.failed", Cause.die(error)),
      );
    },
  };
}

/**
 * Puts the host API's loopback, `Host`, and token checks in front of another handler,
 * such as an MCP server, so a request without the token never reaches it.
 *
 * A refused request answers `403`, or `401` with `WWW-Authenticate: Bearer`, as a
 * problem.
 */
export function guard(web: Omit<WebHandler, "admits">, token: string): WebHandler {
  const refusal = (headers: Headers, connection: Connection) =>
    Access.refuse(credentials(headers), connection, token);

  return {
    handler: async (request, connection = {}) => {
      const found = refusal(request.headers, connection);

      return found === null
        ? web.handler(request, connection)
        : HttpServerResponse.toWeb(refused(found));
    },
    dispose: web.dispose,
    failed: web.failed,
    admits: (headers, connection) => refusal(headers, connection) === null,
  };
}

/** How {@link nodeListener} reads requests. */
export interface ListenerOptions {
  /** The largest request body it reads, in bytes. Defaults to 16 MiB. */
  readonly maxBodyBytes?: number | undefined;
}

const tooLarge = (limit: number) =>
  new Response(
    unlisted(413, "Payload Too Large", `The request body exceeds ${limit} bytes`),
    {
      status: 413,
      headers: { "content-type": "application/problem+json", connection: "close" },
    },
  );

/** Reads a body up to `limit` bytes, or answers undefined once it grows past it. */
async function readBody(
  incoming: NodeHttp.IncomingMessage,
  limit: number,
): Promise<Buffer<ArrayBuffer> | undefined> {
  const parts: Array<Buffer> = [];
  let size = 0;

  for await (const chunk of incoming as AsyncIterable<Buffer>) {
    size += chunk.length;

    if (size > limit) {
      return undefined;
    }
    parts.push(chunk);
  }

  return Buffer.concat(parts);
}

/** Waits until the socket takes more data, or the client has gone. */
const drained = (outgoing: NodeHttp.ServerResponse) =>
  new Promise<void>((resolve) => {
    const done = () => {
      outgoing.off("drain", done);
      outgoing.off("close", done);
      resolve();
    };

    outgoing.on("drain", done);
    outgoing.on("close", done);

    if (outgoing.closed) {
      done();
    }
  });

/**
 * Adapts a {@link WebHandler} to a `node:http` request listener.
 *
 * Reads each admitted request body up to `maxBodyBytes` before routing it, and answers
 * `413` for a larger one. A request {@link WebHandler.admits} refuses reaches the
 * handler without its body, which answers it with the right problem. The listener
 * streams the response at the pace the socket drains, hands a request it could not answer
 * to {@link WebHandler.failed}, reports the socket's addresses
 * as the {@link Connection}, and cancels the response when the client disconnects.
 */
export function nodeListener(
  web: WebHandler,
  options: ListenerOptions = {},
): (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => void {
  const limit = options.maxBodyBytes ?? 16 * 1024 * 1024;

  return (incoming, outgoing) => {
    const controller = new AbortController();
    outgoing.on("close", () => controller.abort());
    const headers = new Headers();

    for (const [name, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          headers.append(name, item);
        }
      } else if (value !== undefined) {
        headers.set(name, value);
      }
    }

    const method = incoming.method ?? "GET";
    const url = `http://${incoming.headers.host ?? "localhost"}${incoming.url ?? "/"}`;

    const connection: Connection = {
      remoteAddress: incoming.socket.remoteAddress,
      localPort: incoming.socket.localPort,
    };

    const bodyless = method === "GET" || method === "HEAD";
    const admitted = web.admits?.(headers, connection) ?? true;
    const declared = Number(incoming.headers["content-length"] ?? 0);

    const answer = async (): Promise<Response> => {
      if (bodyless || !admitted || method === "OPTIONS") {
        incoming.resume();

        return web.handler(
          new Request(url, { method, headers, signal: controller.signal }),
          connection,
        );
      }

      if (declared > limit) {
        incoming.resume();

        return tooLarge(limit);
      }

      const body = await readBody(incoming, limit);

      if (body === undefined) {
        incoming.resume();

        return tooLarge(limit);
      }

      return web.handler(
        new Request(url, { method, headers, signal: controller.signal, body }),
        connection,
      );
    };

    void answer()
      .then(async (response) => {
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.flushHeaders();

        if (response.body === null) {
          return outgoing.end();
        }
        const reader = response.body.getReader();
        const cancel = () => void reader.cancel();

        // The client may have left while the handler worked on the answer.
        if (controller.signal.aborted) {
          return cancel();
        }
        controller.signal.addEventListener("abort", cancel);

        for (;;) {
          const { done, value } = await reader.read();

          if (done) {
            break;
          }

          if (!outgoing.write(value)) {
            await drained(outgoing);
          }
        }

        outgoing.end();
      })
      .catch((error: unknown) => {
        // A client that left took its request with it.
        if (!controller.signal.aborted) {
          web.failed?.(error);
        }
        outgoing.destroy();
      });
  };
}

/** The port is taken or may not be used. */
export class ListenError extends Schema.TaggedError<ListenError>()(
  "@mori/core/ListenError",
  { port: Schema.Int, message: Schema.String, cause: Schema.Defect() },
) {}

/**
 * Answers requests to a port of 127.0.0.1 until the scope closes.
 *
 * `port` defaults to any free one. Closing the scope ends every open connection,
 * including event streams, before it releases what was acquired earlier.
 */
export const listen = Effect.fnUntraced(function* (
  listener: NodeHttp.RequestListener,
  options: { readonly port?: number | undefined } = {},
) {
  const wanted = options.port ?? 0;
  const server = yield* Effect.acquireRelease(
    Effect.callback<NodeHttp.Server, ListenError>((resume) => {
      const opening = NodeHttp.createServer(listener);
      // Event streams stay open between the host's pings.
      opening.requestTimeout = 0;
      opening.once("error", (cause) =>
        resume(
          Effect.fail(
            new ListenError({
              port: wanted,
              message: `Could not listen on 127.0.0.1:${wanted}`,
              cause,
            }),
          ),
        ),
      );
      opening.listen(wanted, "127.0.0.1", () => resume(Effect.succeed(opening)));
    }),
    (opened) =>
      Effect.callback<void>((resume) => {
        // Bun ends no connection of a server that was closed first.
        opened.closeAllConnections();
        opened.close(() => resume(Effect.void));
      }),
  );
  const address = server.address();

  if (address === null || typeof address === "string") {
    return yield* Effect.die(new Error("The server has no TCP address"));
  }

  return {
    port: address.port,
    origin: `http://127.0.0.1:${address.port}`,
    /**
     * Ends every open connection. Clients can connect again on Node.js, while Bun also
     * stops listening.
     */
    disconnect: Effect.sync(() => server.closeAllConnections()),
  };
});

/**
 * Serves a host's API on a port of this machine until the scope closes.
 *
 * Answers the `url` that clients connect to. The host logs and traces where the calling
 * program does. Listen after the host and its notebooks are built, and the scope closes
 * the connections before it stops them.
 *
 * @example
 * ```ts
 * const host = yield* Host.make();
 * const { url } = yield* Http.serve({ host, token: "secret" });
 * ```
 */
export const serve = Effect.fnUntraced(function* ({
  host,
  port,
  ...options
}: Options & {
  readonly host: Host.Interface;
  /** Defaults to any free port. */
  readonly port?: number | undefined;
}) {
  const context = yield* Effect.context<never>();
  const web = yield* Effect.acquireRelease(
    Effect.sync(() =>
      toWebHandler(Layer.succeed(Host.Service, host), { ...options, context }),
    ),
    ({ dispose }) => Effect.promise(dispose),
  );
  const server = yield* listen(nodeListener(web), { port });

  return { ...server, url: `${server.origin}${Protocol.basePath}` };
});
