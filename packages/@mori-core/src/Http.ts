/**
 * Serves a {@link Host.Service} over HTTP as the marimo host API.
 *
 * {@link layer} implements every route of {@link Protocol.Api} and guards them the way
 * the protocol requires. A request must arrive over loopback, name a loopback `Host`,
 * and carry the host token as `Authorization: Bearer`. Unknown routes answer `404`,
 * known routes with another method answer `405` with `Allow`, and an unsupported or
 * forbidden operation answers before its request is decoded. Every error is an
 * `application/problem+json` problem.
 *
 * {@link toWebHandler} turns the layer into a `fetch`-style handler for `Bun.serve`,
 * a Node server through {@link nodeListener}, or requests made in process.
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
import type * as Bindings from "@mori/protocol/Bindings";
import { maxUploadBytes } from "@mori/protocol/Files";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { parquetMediaType } from "@mori/protocol/Relations";
import type * as NodeHttp from "node:http";
import type { Duration } from "effect";
import { Context, Effect, Layer, Option, Redacted, Schema, Stream } from "effect";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import type { HttpApiEndpoint } from "effect/http-api";
import { HttpApiBuilder, OpenApi } from "effect/http-api";
import * as Value from "./Value.ts";
import * as Host from "./Host.ts";
import * as Protocol from "./Protocol.ts";
import { Problems } from "./Protocol.ts";
import * as StreamLog from "./StreamLog.ts";

/** The connection a request arrived on, for transports that do not report it. */
export interface Connection {
  /** The peer's address, such as `127.0.0.1` or `::1`. */
  readonly remoteAddress?: string | undefined;
  /** The port the server accepted the connection on, which `Host` must name. */
  readonly localPort?: number | undefined;
}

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

type MutationProblem = Host.Problem | Bindings.StaleBindingProblem;

const mutationTags = [
  "InvalidRequestProblem",
  "ForbiddenProblem",
  "NotFoundProblem",
  "InternalProblem",
  "ConflictProblem",
  "UnsupportedOperationProblem",
] as const;

/**
 * Keeps the problems an endpoint declares and reports any other as `internal`.
 *
 * Host operations share one failure type, while each endpoint lists the problems it
 * can answer with.
 */
const declared = <const Tags extends ReadonlyArray<MutationProblem["_tag"]>>(
  ...tags: Tags
) => {
  type Declared = Extract<
    MutationProblem,
    { readonly _tag: Tags[number] | (typeof mutationTags)[number] }
  >;

  const names = new Set<string>([...mutationTags, ...tags]);
  const isDeclared = (error: MutationProblem): error is Declared =>
    names.has(error._tag);

  return <A>(effect: Effect.Effect<A, MutationProblem>): Effect.Effect<A, Declared> =>
    Effect.mapError(effect, (error): Declared =>
      isDeclared(error)
        ? error
        : new Problems.InternalProblem({ detail: `Unexpected ${error._tag}` }),
    );
};

// ---- routes -----------------------------------------------------------

interface Route {
  readonly method: string;
  readonly pattern: RegExp;
  readonly operation: string;
}

const routes: ReadonlyArray<Route> = Object.values(Protocol.Api.groups).flatMap(
  (group) =>
    Object.values<HttpApiEndpoint.Top>(group.endpoints).map((endpoint) => ({
      method: endpoint.method,
      pattern: new RegExp(
        `^${endpoint.path.replaceAll(/:([a-z_]+)/g, (_match: string, name: string) => `(?<${name}>[^/]+)`)}$`,
      ),
      operation: Option.getOrElse(
        Context.getOption(endpoint.annotations, OpenApi.Identifier),
        () => endpoint.identifier,
      ),
    })),
);

/** The route a path and method name, or why none does. */
function route(method: string, pathname: string) {
  const candidates = routes.flatMap((candidate) => {
    const match = candidate.pattern.exec(pathname);

    return match ? [{ ...candidate, params: match.groups ?? {} }] : [];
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

function isLoopback(address: string | undefined): boolean {
  if (address === undefined) {
    return false;
  }
  const name = address.toLowerCase().replaceAll(/^\[|\]$/g, "");

  if (name === "localhost" || name === "::1") {
    return true;
  }
  const v4 = name.startsWith("::ffff:") ? name.slice("::ffff:".length) : name;

  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/** Whether a `Host` header names a loopback address and, when known, the server's port. */
function hostHeaderOk(header: string | undefined, port: number | undefined): boolean {
  if (header === undefined) {
    return false;
  }
  let name: string;
  let given: string;

  if (header.startsWith("[")) {
    const end = header.indexOf("]");

    if (end === -1) {
      return false;
    }
    name = header.slice(1, end);
    const after = header.slice(end + 1);

    if (after !== "" && !after.startsWith(":")) {
      return false;
    }
    given = after.slice(1);
  } else {
    const colon = header.indexOf(":");
    name = colon === -1 ? header : header.slice(0, colon);
    given = colon === -1 ? "" : header.slice(colon + 1);
  }

  if (!isLoopback(name)) {
    return false;
  }

  if (port === undefined) {
    return given === "" || /^[0-9]{1,5}$/.test(given);
  }

  return given === ""
    ? port === 80
    : /^[0-9]{1,5}$/.test(given) && Number(given) === port;
}

const digest = (text: string) => NodeCrypto.createHash("sha256").update(text).digest();

/** Compares a bearer credential with the token in constant time. */
function bearerMatches(authorization: string | undefined, token: string): boolean {
  if (authorization === undefined) {
    return false;
  }
  const space = authorization.indexOf(" ");

  if (space === -1 || authorization.slice(0, space).toLowerCase() !== "bearer") {
    return false;
  }

  return NodeCrypto.timingSafeEqual(
    digest(authorization.slice(space + 1).trim()),
    digest(token),
  );
}

/** The guard every request passes before it reaches a route. */
const security = (options: Options) =>
  HttpRouter.middleware(
    Effect.gen(function* () {
      const host = yield* Host.Service;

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

          const remote = Option.getOrElse(
            request.remoteAddress,
            () => connection.remoteAddress,
          );

          if (!isLoopback(remote)) {
            return reply(
              problem(
                new Problems.ForbiddenProblem({
                  detail: "The host API answers only this machine",
                }),
              ),
            );
          }

          if (!hostHeaderOk(headers.host, connection.localPort)) {
            return reply(
              problem(
                new Problems.ForbiddenProblem({
                  detail: "The host API answers only its own address",
                }),
              ),
            );
          }

          const pathname = new URL(request.url, "http://localhost").pathname;

          const found = route(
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

          if (!bearerMatches(headers.authorization, token)) {
            return reply(
              problem(
                new Problems.UnauthorizedProblem({
                  detail: "Send the host record's token as a bearer",
                }),
                { "www-authenticate": "Bearer" },
              ),
            );
          }

          const matched =
            request.method === "OPTIONS" ? route("OPTIONS", pathname) : found;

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

          const response = yield* httpEffect.pipe(
            Effect.catchDefect((defect) =>
              Effect.as(
                Effect.logError("The host API failed", defect),
                problem(new Problems.InternalProblem({ detail: "The host failed" })),
              ),
            ),
          );

          return reply(response);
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

const events = (stream: Stream.Stream<StreamLog.Entry>, options: Options) =>
  HttpServerResponse.stream(
    StreamLog.sse(stream, { pingInterval: options.pingInterval }),
    {
      contentType: "text/event-stream",
      headers: { "cache-control": "no-cache" },
    },
  );

const readUpload = (request: HttpServerRequest.HttpServerRequest) =>
  Stream.runFoldEffect(
    request.stream.pipe(
      Stream.mapError(
        () =>
          new Problems.InvalidRequestProblem({ detail: "Could not read the upload" }),
      ),
    ),
    () => ({ size: 0, chunks: new Array<Uint8Array>() }),
    (upload, chunk) => {
      upload.size += chunk.byteLength;
      if (upload.size > maxUploadBytes) {
        return Effect.fail("too-large" as const);
      }
      upload.chunks.push(chunk);
      return Effect.succeed(upload);
    },
  );

const hostGroup = (options: Options) =>
  HttpApiBuilder.group(Protocol.Api, "Host", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;

      return handlers
        .handle("create", ({ headers, payload }) =>
          host.create({ key: headers.idempotencyKey, body: payload }).pipe(declared()),
        )
        .handle("sqlSources", ({ params }) =>
          host.sqlSources(params.projectId).pipe(declared()),
        )
        .handle("fileFormats", ({ params }) =>
          host.fileFormats(params.projectId).pipe(declared()),
        )
        .handle("sqlJoin", ({ params, payload, headers }) =>
          host
            .sqlJoin(params.projectId, payload, headers.idempotencyKey)
            .pipe(declared()),
        )
        .handleRaw("importFile", ({ params, query, headers, request }) =>
          Effect.gen(function* () {
            yield* host.checkImport(params.projectId).pipe(declared());

            if (
              request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
              "application/octet-stream"
            ) {
              return yield* new Problems.InvalidRequestProblem({
                detail: "Send the file as application/octet-stream",
              });
            }
            if (Number(request.headers["content-length"]) > maxUploadBytes) {
              return HttpServerResponse.fromWeb(tooLarge(maxUploadBytes));
            }
            const upload = yield* readUpload(request).pipe(Effect.result);
            if (upload._tag === "Failure") {
              if (upload.failure === "too-large") {
                return HttpServerResponse.fromWeb(tooLarge(maxUploadBytes));
              }
              return yield* upload.failure;
            }

            return yield* host
              .importFile({
                projectId: params.projectId,
                filename: query.filename,
                bytes: Buffer.concat(upload.success.chunks, upload.success.size),
                key: headers.idempotencyKey,
              })
              .pipe(declared());
          }),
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
        commitBinding: ({ params, payload, headers }) =>
          host
            .commitBinding({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: { ...payload, id: params.id },
            })
            .pipe(declared("NoRuntimeProblem", "StaleBindingProblem")),
        queryRelation: ({ params, payload }) =>
          host.queryRelation(
            params.notebookId,
            params.executionId,
            payload.revision,
            payload.query,
          ),
        exportRelation: ({ params, payload }) =>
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
            const path = NodePath.join(directory, "result.parquet");
            yield* host.exportRelation(
              params.notebookId,
              params.executionId,
              payload.revision,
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
                contentType: parquetMediaType,
                contentLength: file.size,
                headers: { "cache-control": "no-store" },
              },
            );
          }),
        previewSqlDraft: ({ params, payload }) =>
          Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
            notebook.previewSqlDraft(payload.code),
          ).pipe(Effect.interruptible),
        sqlSelectionQuery: ({ params, payload }) =>
          Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
            notebook.sqlSelectionQuery(
              params.executionId,
              payload.revision,
              payload.selection,
            ),
          ),
        querySqlCatalog: ({ params, payload }) =>
          Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
            notebook.querySqlCatalog(payload),
          ),
        sqlCatalog: ({ params }) =>
          Effect.flatMap(
            host.notebook(params.notebookId),
            (notebook) => notebook.sqlCatalog,
          ),
        readOutput: ({ params, query }) =>
          Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
            notebook.readOutput(params.outputId, query.revision),
          ),
        readValue: ({ params, query, headers }) =>
          Effect.gen(function* () {
            const notebook = yield* host.notebook(params.notebookId);
            const capture = yield* notebook.readValue(
              query.name,
              {
                execution_id: query.executionId,
                update: query.update,
              },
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
        delete: ({ params, headers }) =>
          host
            .delete({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: {},
            })
            .pipe(declared()),
        edit: ({ params, headers, payload }) =>
          host
            .edit({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: payload,
            })
            .pipe(declared("PreconditionFailedProblem")),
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
          host
            .open({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: {},
            })
            .pipe(declared()),
        reply: ({ params, headers, payload }) =>
          host
            .reply({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: { inputId: params.inputId, value: payload.value },
            })
            .pipe(declared()),
        interrupt: ({ params, headers }) =>
          host
            .interrupt({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: {},
            })
            .pipe(declared("NoRuntimeProblem")),
        cancel: ({ params, headers }) =>
          host
            .cancel({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: { runId: params.runId },
            })
            .pipe(declared()),
        restart: ({ params, headers }) =>
          host
            .restart({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: {},
            })
            .pipe(declared("NoRuntimeProblem")),
        run: ({ params, headers, payload }) =>
          host
            .run({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: payload,
            })
            .pipe(declared("NoRuntimeProblem", "PreconditionFailedProblem")),
        execute: ({ params, headers, payload }) =>
          host
            .execute({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: payload,
            })
            .pipe(declared("NoRuntimeProblem")),
        start: ({ params, headers, payload }) =>
          host
            .start({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: { decisions: payload.decisions },
            })
            .pipe(
              declared("DecisionRequiredProblem"),
              Effect.map(({ runtime, started }) =>
                started
                  ? { status: 202 as const, body: runtime }
                  : { status: 200 as const, body: runtime },
              ),
            ),
        stop: ({ params, headers }) =>
          host
            .stop({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: {},
            })
            .pipe(declared("NoRuntimeProblem")),
        save: ({ params, headers, payload }) =>
          host
            .save({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: {
                decisions: payload.decisions,
                ifMatch: ifMatch(headers.expectedEtag),
              },
            })
            .pipe(declared("PreconditionFailedProblem", "DecisionRequiredProblem")),
        update: ({ params, headers, payload }) =>
          host
            .update({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: payload,
            })
            .pipe(declared()),
        emit: ({ params, headers, payload }) =>
          host
            .emit({
              key: headers.idempotencyKey,
              notebookId: params.notebookId,
              body: payload,
            })
            .pipe(declared()),
      });
    }),
  );

/** Admits every request that reached a route, because {@link security} checked its token. */
const admitted = Layer.succeed(
  Protocol.Host.HostToken,
  Protocol.Host.HostToken.of({ hostToken: (httpEffect) => httpEffect }),
);

/** Routes for the host API and the guard in front of them. Requires {@link Host.Service}. */
export const layer = (options: Options) =>
  HttpApiBuilder.layer(Protocol.Api).pipe(
    Layer.provide(
      Layer.mergeAll(hostGroup(options), notebookGroup(options)).pipe(
        Layer.provideMerge(
          Layer.merge(admitted, Protocol.Host.RequestValidation.layer),
        ),
      ),
    ),
    Layer.merge(security(options)),
    Layer.provide(HttpServer.layerServices),
  );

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
}

/**
 * Serves a host layer as a `fetch`-style handler.
 *
 * The host is built on the first request and shared by every request after it.
 */
export function toWebHandler<E>(
  host: Layer.Layer<Host.Service, E>,
  options: Options,
): WebHandler {
  const app = HttpRouter.toWebHandler(layer(options).pipe(Layer.provideMerge(host)), {
    disableLogger: true,
  });

  const token = Redacted.isRedacted(options.token)
    ? Redacted.value(options.token)
    : options.token;

  return {
    handler: (request, connection = {}) =>
      app.handler(request, Context.make(Connection, connection)),
    dispose: app.dispose,
    admits: (headers, connection) =>
      isLoopback(connection.remoteAddress) &&
      hostHeaderOk(headers.get("host") ?? undefined, connection.localPort) &&
      bearerMatches(headers.get("authorization") ?? undefined, token),
  };
}

/** How {@link nodeListener} reads requests. */
export interface ListenerOptions {
  /** The largest request body it reads, in bytes. Defaults to 16 MiB. */
  readonly maxBodyBytes?: number | undefined;
}

const tooLarge = (limit: number) =>
  new Response(
    JSON.stringify({
      type: "about:blank",
      title: "Payload Too Large",
      status: 413,
      detail: `The request body exceeds ${limit} bytes`,
    }),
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
  });

/**
 * Adapts a {@link WebHandler} to a `node:http` request listener.
 *
 * Reads each admitted request body up to `maxBodyBytes` before routing it, and answers
 * `413` for a larger one. A request {@link WebHandler.admits} refuses reaches the
 * handler without its body, which answers it with the right problem. The listener
 * streams the response at the pace the socket drains, reports the socket's addresses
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
        controller.signal.addEventListener("abort", () => void reader.cancel());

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
      .catch(() => outgoing.destroy());
  };
}
