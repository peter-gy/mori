/**
 * One browser origin for every host on this machine.
 *
 * A gateway serves a web client together with `/api/hosts`, the hosts it can reach,
 * and forwards `/api/hosts/<id>/marimo/<path>` to that host's API with the host's
 * bearer token. The browser never sees a host token: it trades the launch key from
 * the printed link for a session token, sends that token as `Authorization: Bearer
 * <session>` on every API request, and the gateway adds each host's credentials on
 * the way out. Hosts come from three places:
 *
 * - `managed` hosts the program that runs the gateway started itself,
 * - `local` hosts that published a discovery record under `hosts-v1`, such as
 *   `marimo edit` or `mori serve` in another terminal,
 * - `manual` hosts registered through `POST /api/hosts` with a URL and token, from a
 *   page on the loopback origin.
 *
 * Every holder of the launch link shares one session with the operator's authority:
 * the gateway forwards their requests with each host's full token, so they can edit,
 * save, and run code on every host it lists, as the user that runs those hosts.
 *
 * Every host answers through the same marimo host protocol, so a client that renders
 * one renders them all, and switching hosts is switching an id in a URL.
 *
 * With a {@link Options.render} function, the gateway also serves `POST
 * /api/hosts/<id>/render`, which renders a notebook's cell, frame or canvas as an
 * image or markup, for the web app, agents and checks. The function reaches the host
 * through the gateway, which keeps the token.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Gateway from "@mori/gateway/Gateway";
 *
 * const program = Effect.gen(function* () {
 *   const gateway = yield* Gateway.serve({ web: "./dist", port: 2780 });
 *   console.log(gateway.open);
 *   yield* Effect.never;
 * }).pipe(Effect.scoped);
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import { once } from "node:events";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import { proxyAllowlist } from "@mori/protocol";
import type * as Canvas from "@mori/protocol/Canvas";
import { parquetMediaType } from "@mori/protocol/Relations";
import * as Access from "@mori/core/Access";
import { stateDir } from "@mori/core/Discovery";
import type { Context, Tracer } from "effect";
import { Cause, Effect, Option, Schema } from "effect";
import { HttpTraceContext } from "effect/http";
import * as Connections from "./Connections.ts";
import * as Layouts from "./Layouts.ts";
import * as NotebookLinks from "./NotebookLinks.ts";

export type { ManagedHost } from "./Connections.ts";

/** The gateway could not start. */
export class GatewayError extends Schema.TaggedError<GatewayError>()(
  "@mori/gateway/GatewayError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  },
) {}

/** How to run a gateway. */
export interface Options {
  /** The built web client to serve at `/`, or null to serve the API alone. */
  readonly web: string | null;
  /** The port to listen on, on 127.0.0.1. Defaults to 2780. Pass 0 for any free port. */
  readonly port?: number | undefined;
  /** The key the launch link carries. Defaults to a fresh random key. */
  readonly launchKey?: string | undefined;
  /**
   * Origins the gateway also answers as, such as a tailnet HTTPS URL that a reverse
   * proxy forwards to it. The loopback origin is always allowed.
   */
  readonly publicOrigins?: ReadonlyArray<string> | undefined;
  /** Hosts to list first, with the credentials to reach them. */
  readonly hosts?: ReadonlyArray<Connections.ManagedHost> | undefined;
  /** Whether to list hosts from local discovery records. Defaults to true. */
  readonly discover?: boolean | undefined;
  /** The marimo state directory to discover hosts in. */
  readonly stateDir?: string | undefined;
  /** The attachment name event streams announce when the client sends none. */
  readonly clientName?: string | undefined;
  /** Answers `POST /api/hosts/<id>/render`. Without it, the route is not served. */
  readonly render?: Render | undefined;
}

/** A host a render reaches. */
export interface RenderHost {
  readonly id: string;
  readonly url: string;
  /**
   * Sends a request to the host's API with the host's token. Each request looks the host
   * up again, and one to a host that stopped is answered as the proxy answers it, so no
   * other program at its address receives the token.
   */
  readonly fetch: typeof globalThis.fetch;
  /** Reads a notebook's canvas file, null without one, as {@link Layouts.canvas} does. */
  readonly layout: (
    notebook: string,
    signal: AbortSignal,
  ) => Promise<Canvas.Canvas | null>;
}

/** Who a render's notebook stream says is attached, from the request's headers. */
export interface RenderAttachment {
  readonly kind?: string | undefined;
  readonly name?: string | undefined;
  readonly identity?: string | undefined;
}

/**
 * Renders the request `body` on `host` and answers a status and a JSON body. `signal`
 * aborts when the caller disconnects or the gateway closes.
 */
export type Render = (
  host: RenderHost,
  body: string,
  attachment: RenderAttachment,
  signal: AbortSignal,
) => Promise<{ readonly status: number; readonly body: unknown }>;

/** A running gateway. */
export interface Served {
  /** The loopback origin, such as `http://127.0.0.1:2780`. */
  readonly origin: string;
  readonly port: number;
  readonly launchKey: string;
  /** The launch link on the loopback origin. */
  readonly open: string;
  /** The launch link on each public origin. */
  readonly links: ReadonlyArray<string>;
}

const json = (
  response: NodeHttp.ServerResponse,
  status: number,
  body: unknown,
  type = "application/json",
) => {
  response
    .writeHead(status, {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    })
    .end(JSON.stringify(body));
};

const answer = (
  response: NodeHttp.ServerResponse,
  { status, body }: Connections.Answer,
) => json(response, status, body);

/** The largest body the gateway reads for a route of its own. */
const ownLimit = 1024 * 1024;

/** The largest body the gateway forwards to a host, the limit `@mori/core` reads. */
const proxyLimit = 16 * 1024 * 1024;

/**
 * Reads a body up to `limit` bytes, or answers undefined for a larger one.
 *
 * A larger body is read to its end and dropped, so the client has finished sending
 * when the `413` arrives. Answering while it still writes would reset the connection
 * before the client reads the answer.
 */
async function readBody(
  request: NodeHttp.IncomingMessage,
  limit: number,
): Promise<Buffer<ArrayBuffer> | undefined> {
  const chunks: Array<Buffer> = [];
  let size = 0;

  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;

    if (size <= limit) {
      chunks.push(chunk);
    }
  }

  return size > limit ? undefined : Buffer.concat(chunks, size);
}

/** Answers a body past `limit`, as a problem for a proxied request. */
const tooLarge = (
  response: NodeHttp.ServerResponse,
  limit: number,
  proxied: boolean,
) => {
  response.setHeader("connection", "close");

  if (proxied) {
    json(
      response,
      413,
      {
        type: "about:blank",
        title: "Payload Too Large",
        status: 413,
        detail: `The request body exceeds ${limit} bytes`,
      },
      "application/problem+json",
    );
  } else {
    json(response, 413, {
      code: "body-too-large",
      error: `The request body exceeds ${limit} bytes.`,
    });
  }
};

const settled = (effect: Effect.Effect<Connections.Answer, Connections.Refusal>) =>
  Effect.catch(effect, (error) => Effect.succeed(Connections.refused(error)));

/** What `POST /api/hosts` takes. */
const decodeConnectInput = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      url: Schema.String.check(
        Schema.makeFilter((url) => Connections.isApiUrl(url) || "Not an API URL"),
      ),
      token: Schema.String,
      name: Schema.optional(Schema.String),
    }),
  ),
);

const types = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".json", "application/json"],
  [".png", "image/png"],
  [".ico", "image/x-icon"],
  [".woff2", "font/woff2"],
  [".woff", "font/woff"],
]);

const gzip = NodeUtil.promisify(NodeZlib.gzip);
const compressible = new Set([".html", ".js", ".css", ".svg", ".json"]);

function acceptsGzip(header: string | undefined) {
  const quality = new Map<string, number>();

  for (const entry of (header ?? "").toLowerCase().split(",")) {
    const [name, ...parameters] = entry.trim().split(";");
    const weight = parameters
      .map((parameter) => parameter.trim())
      .find((parameter) => parameter.startsWith("q="));

    if (name !== undefined) {
      quality.set(name.trim(), weight === undefined ? 1 : Number(weight.slice(2)));
    }
  }

  const accepted = quality.get("gzip") ?? quality.get("*") ?? 0;

  return accepted > 0 && accepted <= 1;
}

// Request headers, response headers, and media types derived from the protocol contract.
// Everything else, cookies included, stays on the gateway origin.
const forwarded = proxyAllowlist.requestHeaders;
const returned = proxyAllowlist.responseHeaders;
const protocolTypes = proxyAllowlist.mediaTypes;

const mediaType = (header: string | null) =>
  (header ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

const isInside = (root: string, path: string) => {
  const inside = NodePath.relative(root, path);

  return (
    inside !== ".." &&
    !inside.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(inside)
  );
};

/** Whether `origin`, one the gateway answers as, is a page on this machine. */
const isLoopback = (origin: string) =>
  ["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname);

const linkUnavailable: Connections.Answer = {
  status: 404,
  body: {
    code: "notebook-link-unavailable",
    error:
      "The bookmarked document is unavailable. Check its host or reopen it from All hosts.",
  },
};

const linkHostUnavailable: Connections.Answer = {
  status: 404,
  body: {
    code: "notebook-link-host-unavailable",
    error:
      "The document's host is not running. Start it again, or open the document from All hosts.",
  },
};

const linkAmbiguous: Connections.Answer = {
  status: 409,
  body: {
    code: "notebook-link-ambiguous",
    error:
      "More than one discovery record or catalog entry matches this document link.",
  },
};

/** What a gateway's routes need from the program that serves it. */
interface Serving extends Options {
  /** The loopback origin, known once the server listens. */
  readonly origin: () => string;
  /** The services and log settings of the program. */
  readonly context: Context.Context<never>;
}

/** Creates the request handler that {@link serve} wraps in a loopback server. */
function createHandler(options: Serving) {
  const launchKey =
    options.launchKey ?? NodeCrypto.randomBytes(24).toString("base64url");

  const sessionToken = NodeCrypto.randomBytes(32).toString("base64url");
  const clientName = options.clientName ?? "mori-web";
  const bookmarks = options.stateDir ?? stateDir();
  const connections = Connections.make({
    hosts: options.hosts ?? [],
    discover: options.discover ?? true,
    stateDir: bookmarks,
  });
  const run = Effect.runPromiseWith(options.context);
  /** Aborts the work of each request the gateway has not answered yet. */
  const inflight = new Set<AbortController>();
  let closed = false;

  /** Resolves a workspace address or a saved locator to a notebook of a current host. */
  const notebookLink = (
    params: URLSearchParams,
  ): Effect.Effect<Connections.Answer, Connections.Refusal> =>
    Effect.gen(function* () {
      const hostId = params.get("host");
      const notebook = params.get("notebook");
      const source = params.get("source");
      const locator = source === null ? undefined : NotebookLinks.parse(source);

      if (source !== null ? locator === undefined : !hostId || !notebook) {
        return {
          status: 400,
          body: { error: "Enter a document address or a valid source locator." },
        };
      }

      const host = yield* locator === undefined
        ? connections.resolve(hostId ?? "", "write")
        : connections.discovered(
            ({ name, url }) => NotebookLinks.hostKey(name, url) === locator.host,
          );

      if (host.summary.source !== "local") {
        return { status: 200, body: { host: host.summary.id, notebook, source: null } };
      }

      const catalog = yield* connections.catalog(host);
      const result = yield* Effect.promise(() =>
        NotebookLinks.resolve(
          catalog,
          NotebookLinks.hostKey(host.summary.name, host.summary.url),
          bookmarks,
          locator ?? notebook ?? "",
        ),
      );
      // The host can stop while the gateway reads its catalog and files.
      yield* connections.resolve(host.summary.id, "write");

      if (result.status === "found") {
        return {
          status: 200,
          body: {
            host: host.summary.id,
            notebook: result.notebook,
            source: result.source,
          },
        };
      }
      if (result.status === "ambiguous" && locator !== undefined) {
        return linkAmbiguous;
      }
      if (result.status === "indexing") {
        return {
          status: 503,
          body: {
            code: "notebook-link-indexing",
            error:
              "The document's host is still indexing its project. Try again shortly.",
          },
        };
      }
      if (result.status === "changing") {
        return {
          status: 503,
          body: {
            code: "notebook-link-changing",
            error:
              "The document's file kept changing as it was saved. Try again shortly.",
          },
        };
      }

      return locator === undefined &&
        notebook !== null &&
        catalog.notebooks.has(notebook)
        ? { status: 200, body: { host: host.summary.id, notebook, source: null } }
        : linkUnavailable;
    }).pipe(
      // A catalog the host could not serve says nothing about the bookmarked file, so
      // the answer is a retryable 503, apart from the 404 of a file that is gone.
      Effect.catchTags({
        "@mori/gateway/CatalogUnavailable": () =>
          Effect.succeed({
            status: 503,
            body: {
              code: "notebook-link-catalog-unavailable",
              error:
                "The document's host did not answer with its documents. Try again shortly.",
            },
          }),
        "@mori/gateway/HostUnavailable": () => Effect.succeed(linkHostUnavailable),
        "@mori/gateway/HostAmbiguous": () => Effect.succeed(linkAmbiguous),
      }),
    );

  const origins = () => {
    const loopback = new URL(options.origin());

    const all = new Set([
      loopback.origin,
      `http://localhost:${loopback.port}`,
      ...(options.publicOrigins ?? []).map((origin) => new URL(origin).origin),
    ]);

    return all;
  };

  /** The host with an id, or the answer that says why no token reaches it. */
  const resolve = (id: string, use: "read" | "write", signal: AbortSignal) =>
    run(
      connections
        .resolve(id, use)
        .pipe(Effect.catch((error) => Effect.succeed(Connections.refused(error)))),
      { signal },
    );

  /** Sends a render's requests to the host with an id, as {@link RenderHost.fetch} says. */
  const reach =
    (id: string): RenderHost["fetch"] =>
    async (input, init) => {
      const signal = init?.signal ?? new AbortController().signal;
      const found = await resolve(id, "read", signal);

      if ("status" in found) {
        return Response.json(found.body, { status: found.status });
      }
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${found.token}`);

      try {
        return await fetch(input, { ...init, headers, redirect: "error" });
      } catch (error) {
        if (!signal.aborted) {
          connections.doubt();
        }
        throw error;
      }
    };

  async function proxy(
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    id: string,
    path: string,
    search: string,
    signal: AbortSignal,
    span: Tracer.Span,
  ) {
    const reads = request.method === "GET" || request.method === "HEAD";
    const body = reads ? undefined : await readBody(request, proxyLimit);

    if (!reads && body === undefined) {
      tooLarge(response, proxyLimit, true);

      return;
    }

    const found = await resolve(id, reads ? "read" : "write", signal);

    if ("status" in found) {
      answer(response, found);

      return;
    }
    const host = found;
    const headers = new Headers();

    for (const name of forwarded) {
      const value = request.headers[name];

      if (typeof value === "string") {
        headers.set(name, value);
      }
    }

    headers.set("authorization", `Bearer ${host.token}`);
    // The host's spans for the request then belong to the gateway's. A host a person
    // registered may be another machine, which learns nothing of them.
    if (host.summary.source !== "manual") {
      headers.set("traceparent", HttpTraceContext.toHeaders(span).traceparent ?? "");
    }
    const stream = request.method === "GET" && path.endsWith("/events");

    if (stream) {
      if (!headers.has("marimo-attachment-kind")) {
        headers.set("marimo-attachment-kind", "browser");
      }

      if (!headers.has("marimo-attachment-name")) {
        headers.set("marimo-attachment-name", clientName);
      }
    }

    // A host's answer must never act as a page of the gateway's origin, even one the
    // browser navigates to: it may not sniff a type, and it renders sandboxed.
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("content-security-policy", "sandbox");

    const init: RequestInit = {
      method: request.method ?? "GET",
      headers,
      redirect: "error",
      signal,
      body: body ?? null,
    };

    try {
      const upstream = await fetch(`${host.summary.url}${path}${search}`, init);

      if (
        upstream.status !== 204 &&
        upstream.status !== 304 &&
        !protocolTypes.has(mediaType(upstream.headers.get("content-type")))
      ) {
        await upstream.body?.cancel();
        json(response, 502, {
          code: "host-invalid-response",
          error: `${host.summary.name} answered with a type the host protocol does not use.`,
        });

        return;
      }

      response.setHeader("x-accel-buffering", "no");

      for (const name of returned) {
        const value = upstream.headers.get(name);

        if (value !== null) {
          response.setHeader(name, value);
        }
      }

      const length = upstream.headers.get("content-length");
      if (
        length !== null &&
        mediaType(upstream.headers.get("content-type")) === parquetMediaType
      ) {
        response.setHeader("content-length", length);
      }
      response.writeHead(upstream.status);
      response.flushHeaders();

      if (upstream.body === null) {
        response.end();

        return;
      }

      // Read in this scope, so a client that disconnects aborts the upstream stream.
      const reader = upstream.body.getReader();

      for (;;) {
        const chunk = await reader.read();

        if (chunk.done) {
          break;
        }

        if (!response.write(chunk.value)) {
          await once(response, "drain", { signal });
        }
      }

      response.end();
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      connections.doubt();
      await run(
        Effect.logWarning("mori.gateway.host_unreachable", Cause.fail(error)).pipe(
          Effect.annotateLogs({ host_id: id }),
        ),
      );

      if (response.headersSent) {
        response.destroy();
      } else {
        json(response, 502, {
          code: "host-unreachable",
          error: `Could not reach ${host.summary.name}. It may have stopped.`,
        });
      }
    }
  }

  async function serveStatic(
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    pathname: string,
  ) {
    const root = options.web;

    if (root === null) {
      json(response, 404, { error: "This gateway serves no web client." });

      return;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { allow: "GET, HEAD" }).end();

      return;
    }

    const file = NodePath.join(root, pathname === "/" ? "index.html" : pathname);

    if (!isInside(root, file)) {
      response.writeHead(404).end();

      return;
    }

    // Containment is checked again on real paths, so a symbolic link in the build
    // can't serve a file from outside it.
    const realRoot = await NodeFs.realpath(root).catch(() => undefined);
    const read = async (path: string) => {
      const real = await NodeFs.realpath(path).catch(() => undefined);

      return realRoot === undefined || real === undefined || !isInside(realRoot, real)
        ? undefined
        : NodeFs.readFile(real).catch(() => undefined);
    };

    // A file that exists is served as is. Any other path outside `assets/` is a page of
    // the app, even one that looks like a file name, such as `/h/js/n/pricing.js`.
    const asset = NodePath.relative(root, file).startsWith("assets");
    const found = await read(file);
    const page = found === undefined && !asset;
    const body = page ? await read(NodePath.join(root, "index.html")) : found;

    if (body === undefined) {
      json(response, 404, { error: "Not found" });

      return;
    }

    const extension = NodePath.extname(page ? "index.html" : file);
    const canCompress = body.length >= 1024 && compressible.has(extension);
    const encoding = canCompress && acceptsGzip(request.headers["accept-encoding"]);
    const payload = encoding ? await gzip(body) : body;

    if (canCompress) {
      response.setHeader("vary", "Accept-Encoding");
    }

    if (encoding) {
      response.setHeader("content-encoding", "gzip");
    }

    // Only the app's own documents may register WebMCP tools. Frames that show cell
    // output have opaque origins, so the policy keeps them out.
    if (extension === ".html") {
      response.setHeader("permissions-policy", "tools=(self)");
    }

    response.writeHead(200, {
      "content-type": types.get(extension) ?? "application/octet-stream",
      "content-length": payload.length,
      "cache-control": asset ? "public, max-age=31536000, immutable" : "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    response.end(request.method === "HEAD" ? undefined : payload);
  }

  async function handle(
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    signal: AbortSignal,
    span: Tracer.Span,
  ) {
    if (closed) {
      json(response, 503, { error: "The gateway is shutting down." });

      return;
    }

    const allowed = origins();

    const self = [...allowed].find(
      (origin) => new URL(origin).host === request.headers.host,
    );

    if (self === undefined) {
      json(response, 403, { error: "Unknown host name. Use the printed launch link." });

      return;
    }

    const url = new URL(request.url ?? "/", self);
    const { origin } = request.headers;
    // Only a browser vouches for its origin, so the address the request came to counts too.
    const local = isLoopback(self) && (origin === undefined || isLoopback(origin));

    if (!url.pathname.startsWith("/api/")) {
      await serveStatic(request, response, decodeURIComponent(url.pathname));

      return;
    }

    const mutation = request.method !== "GET" && request.method !== "HEAD";

    if (
      request.headers["sec-fetch-site"] === "cross-site" ||
      (origin !== undefined && !allowed.has(origin)) ||
      (mutation && origin === undefined)
    ) {
      json(response, 403, { error: "Requests must come from the gateway's own page." });

      return;
    }

    if (url.pathname === "/api/session" && request.method === "POST") {
      if (!Access.bears(request.headers.authorization, launchKey)) {
        json(response, 401, {
          code: "session-required",
          error:
            "This launch link is invalid. Use the link the running gateway printed.",
        });

        return;
      }

      json(response, 200, { token: sessionToken });

      return;
    }

    // The session travels in a header the page sets, never in a cookie, so another
    // service on this loopback address, which shares cookies across ports, can't
    // receive or replay it.
    if (!Access.bears(request.headers.authorization, sessionToken)) {
      json(response, 401, {
        code: "session-required",
        error: "Open the launch link the gateway printed.",
      });

      return;
    }

    if (url.pathname === "/api/session") {
      json(response, 200, { canRegisterHosts: local });

      return;
    }

    if (url.pathname === "/api/notebook-links" && request.method === "GET") {
      answer(response, await run(settled(notebookLink(url.searchParams)), { signal }));

      return;
    }

    if (url.pathname === "/api/hosts" && request.method === "GET") {
      const listed = Effect.map(connections.list, (body) => ({ status: 200, body }));
      answer(response, await run(settled(listed), { signal }));

      return;
    }

    if (url.pathname === "/api/hosts" && request.method === "POST") {
      // A registration makes this machine connect to any URL with any token, so only
      // a page on the loopback origin, in the operator's own browser, may add one.
      if (!local) {
        json(response, 403, {
          code: "registration-local-only",
          error: "Add hosts from the launch link on the machine that runs the gateway.",
        });

        return;
      }

      const body = await readBody(request, ownLimit);

      if (body === undefined) {
        tooLarge(response, ownLimit, false);

        return;
      }
      const input = decodeConnectInput(body.toString("utf8"));

      if (Option.isNone(input)) {
        json(response, 400, { error: "Enter an HTTP or HTTPS API URL and its token." });

        return;
      }
      const registered = connections.register(input.value).pipe(
        Effect.map((summary) => ({ status: 201, body: summary })),
        Effect.catch(({ message }) =>
          Effect.succeed({
            status: 502,
            body: { code: "host-catalog-unavailable", error: message },
          }),
        ),
      );
      answer(response, await run(registered, { signal }));

      return;
    }

    const layoutRoute = /^\/api\/hosts\/([A-Za-z0-9_-]{1,64})\/layouts\/canvas$/.exec(
      url.pathname,
    );
    if (
      layoutRoute?.[1] !== undefined &&
      (request.method === "GET" || request.method === "PUT")
    ) {
      const target = {
        host: layoutRoute[1],
        notebook: url.searchParams.get("notebook") ?? "",
      };
      if (request.method === "GET") {
        answer(response, await run(Layouts.read(connections, target), { signal }));
        return;
      }
      const body = await readBody(request, ownLimit);
      if (body === undefined) {
        tooLarge(response, ownLimit, false);
        return;
      }
      answer(
        response,
        // A write that reached the file finishes even when the client left.
        await run(Layouts.write(connections, target, body.toString("utf8"))),
      );
      return;
    }

    const renderRoute = /^\/api\/hosts\/([A-Za-z0-9_-]{1,64})\/render$/.exec(
      url.pathname,
    );
    if (renderRoute?.[1] !== undefined && options.render !== undefined) {
      if (request.method !== "POST") {
        json(response, 405, { error: "Render with POST." });
        return;
      }
      const body = await readBody(request, ownLimit);
      if (body === undefined) {
        tooLarge(response, ownLimit, false);
        return;
      }
      const host = await resolve(renderRoute[1], "write", signal);
      if ("status" in host) {
        answer(response, host);
        return;
      }
      const header = (name: string) => {
        const value = request.headers[name];
        return typeof value === "string" ? value : undefined;
      };
      const rendered = await options.render(
        {
          id: host.summary.id,
          url: host.summary.url,
          fetch: reach(host.summary.id),
          layout: (notebook, stopped) =>
            run(Layouts.canvas(connections, { host: host.summary.id, notebook }), {
              signal: stopped,
            }),
        },
        body.toString("utf8"),
        {
          kind: header("marimo-attachment-kind") ?? "browser",
          name: header("marimo-attachment-name") ?? clientName,
          identity: header("marimo-attachment-identity"),
        },
        signal,
      );
      if (!signal.aborted) {
        answer(response, rendered);
      }
      return;
    }

    const match = /^\/api\/hosts\/([A-Za-z0-9_-]{1,64})\/marimo(\/.*)$/.exec(
      url.pathname,
    );

    if (match?.[1] === undefined || match[2] === undefined) {
      json(response, 404, { error: "No such route." });

      return;
    }

    await proxy(request, response, match[1], match[2], url.search, signal, span);
  }

  return {
    launchKey,
    handle: (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
      const controller = new AbortController();
      inflight.add(controller);
      response.on("close", () => {
        controller.abort();
        inflight.delete(controller);
      });

      const about = {
        method: request.method,
        // The query can name a notebook's bookmark, so only the path is kept.
        path: request.url?.split("?")[0],
      };
      const answered = Effect.gen(function* () {
        const span = yield* Effect.orDie(Effect.currentSpan);

        yield* Effect.tryPromise({
          try: () => handle(request, response, controller.signal, span),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) => {
            // A client that left, or a gateway that closes, interrupts the work itself.
            if (controller.signal.aborted) {
              return Effect.void;
            }
            if (response.headersSent) {
              response.destroy();
            } else {
              json(response, 500, { error: "The gateway failed to answer." });
            }

            return Effect.logError("mori.gateway.failed", Cause.die(error)).pipe(
              Effect.annotateLogs(about),
            );
          }),
          Effect.ensuring(
            Effect.sync(() => span.attribute("status", response.statusCode)),
          ),
        );
      }).pipe(
        Effect.withSpan("Gateway.request", { attributes: about, kind: "server" }),
      );

      void run(answered);
    },
    close: () => {
      closed = true;

      for (const controller of inflight) {
        controller.abort();
      }
      inflight.clear();
    },
  };
}

/** Serves a gateway on 127.0.0.1 until the scope closes. */
export const serve = Effect.fnUntraced(function* (options: Options) {
  let origin = "";

  const gateway = yield* Effect.acquireRelease(
    Effect.map(Effect.context<never>(), (context) =>
      createHandler({ ...options, context, origin: () => origin }),
    ),
    (gateway) => Effect.sync(() => gateway.close()),
  );

  const port = options.port ?? 2780;

  const server = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<NodeHttp.Server>((resolve, reject) => {
          const server = NodeHttp.createServer(gateway.handle);
          // Event streams stay open between the hosts' pings.
          server.requestTimeout = 0;
          server.once("error", reject);
          server.listen(port, "127.0.0.1", () => resolve(server));
        }),
      catch: (cause) =>
        new GatewayError({ message: `Could not listen on 127.0.0.1:${port}`, cause }),
    }),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
  );

  const address = server.address();

  if (address === null || typeof address === "string") {
    return yield* new GatewayError({
      message: "The gateway has no TCP address",
      cause: address,
    });
  }

  const bound = address.port;
  origin = `http://127.0.0.1:${bound}`;
  const fragment = `#key=${encodeURIComponent(gateway.launchKey)}`;

  const served: Served = {
    origin,
    port: bound,
    launchKey: gateway.launchKey,
    open: `${origin}/${fragment}`,
    links: (options.publicOrigins ?? []).map(
      (publicOrigin) => `${new URL(publicOrigin).origin}/${fragment}`,
    ),
  };

  return served;
});
