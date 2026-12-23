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
 * image or markup with the host's credentials, for the web app, agents and checks.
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
import { EventUnreadable, StreamRefused } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";
import { proxyAllowlist } from "@mori/protocol";
import { parquetMediaType } from "@mori/protocol/Relations";
import { discoverHosts } from "@marimo-team/client/node";
import { stateDir } from "@mori/core/Discovery";
import type { HostRecordOutput } from "@mori/protocol/Schemas";
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Option, Schema } from "effect";
import * as NotebookLinks from "./NotebookLinks.ts";

/** The gateway could not start. */
export class GatewayError extends Schema.TaggedError<GatewayError>()("GatewayError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** Where a host came from. */
export type Source = "managed" | "local" | "manual";

/** A host as the browser sees it, without its token. */
export interface HostSummary {
  /** A connection id. For discovered hosts it names one serving process. */
  readonly id: string;
  /** A label to show people, such as `DuckDB + SQLite`. */
  readonly name: string;
  /** The host's API base URL. */
  readonly url: string;
  readonly source: Source;
  /** The engine behind the host, such as `sql`, `js`, or `python`. */
  readonly engine: string;
  /** One sentence about what the host serves. */
  readonly description: string | null;
  /** The serving process, for discovered hosts. */
  readonly pid: number | null;
}

/** A host the gateway's own program started and keeps alive. */
export interface ManagedHost {
  /** A short URL-safe id, such as `sql`. */
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly token: string;
  /** An engine label for clients that recognize the runtime. */
  readonly engine?: string | undefined;
  readonly description?: string | undefined;
}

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
  readonly hosts?: ReadonlyArray<ManagedHost> | undefined;
  /** Whether to list hosts from local discovery records. Defaults to true. */
  readonly discover?: boolean | undefined;
  /** The marimo state directory to discover hosts in. */
  readonly stateDir?: string | undefined;
  /** The attachment name event streams announce when the client sends none. */
  readonly clientName?: string | undefined;
  /** Answers `POST /api/hosts/<id>/render`. Without it, the route is not served. */
  readonly render?: Render | undefined;
}

/** A host a render reaches, with the credentials the gateway holds for it. */
export interface RenderHost {
  readonly id: string;
  readonly url: string;
  readonly token: string;
}

/** Who a render's notebook stream says is attached, from the request's headers. */
export interface RenderAttachment {
  readonly kind?: string | undefined;
  readonly name?: string | undefined;
  readonly identity?: string | undefined;
}

/** Renders the request `body` on `host` and answers a status and a JSON body. */
export type Render = (
  host: RenderHost,
  body: string,
  attachment: RenderAttachment,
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

interface Connection {
  readonly summary: HostSummary;
  readonly token: string;
}

const hashId = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 16);

const matches = (actual: string | undefined, expected: string) => {
  const value = Buffer.from(actual ?? "");
  const target = Buffer.from(expected);

  return value.length === target.length && NodeCrypto.timingSafeEqual(value, target);
};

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

/** The largest `POST /api/hosts` body the gateway reads. */
const registrationLimit = 64 * 1024;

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

/** What `POST /api/hosts` takes. */
const ConnectInput = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
  name: Schema.optionalKey(Schema.String),
});
const decodeConnectInput = Schema.decodeUnknownSync(
  Schema.fromJsonString(ConnectInput),
);

const decodeLayout = Schema.decodeUnknownOption(Schema.fromJsonString(Canvas.Canvas));
const decodeLayoutWrite = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ base: Schema.String, canvas: Canvas.Canvas })),
);

const normalizeUrl = (input: string) => {
  const url = new URL(input);

  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Use an HTTP or HTTPS API URL without credentials or a query.");
  }

  return url.href.replace(/\/+$/, "");
};

// `marimo edit` runs Python. mori hosts name themselves `mori-<engine>`.
const engineOf = (record: HostRecordOutput) =>
  record.name === "marimo"
    ? "python"
    : (/^mori-(.+)$/.exec(record.name)?.[1] ?? "unknown");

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

async function readCatalog(url: string, token: string, signal: AbortSignal) {
  const session = new Session.HostSession(
    Session.connect({
      url,
      token,
      fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
    }),
  );
  const close = () => session.close();
  signal.addEventListener("abort", close, { once: true });

  try {
    signal.throwIfAborted();
    return await session.waitFor((state) => state.phase === "live", 4000);
  } finally {
    signal.removeEventListener("abort", close);
    session.close();
  }
}

/** Checks that the submitted credentials can read a complete catalog. */
async function catalogError(url: string, token: string, signal: AbortSignal) {
  try {
    await readCatalog(url, token, signal);
    return undefined;
  } catch (error) {
    if (Schema.is(StreamRefused)(error)) {
      if (error.status === 401 || error.status === 403) {
        return "The host refused the token. Check its credentials.";
      }

      return `${error.message}. Check the host's API URL.`;
    }

    if (Schema.is(EventUnreadable)(error)) {
      return `The host sent a ${error.event} event this version of mori cannot read. Update mori.`;
    }

    return "Could not reach the host or read its catalog within 4 seconds.";
  }
}

// Request headers, response headers, and media types derived from the protocol contract.
// Everything else, cookies included, stays on the gateway origin.
const forwarded = proxyAllowlist.requestHeaders;
const returned = proxyAllowlist.responseHeaders;
const protocolTypes = proxyAllowlist.mediaTypes;

const mediaType = (header: string | null) =>
  (header ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

/** How long a discovery scan vouches for a local host before the next request rescans. */
const recordLifetime = 1000;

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

/**
 * Creates the gateway's request handler.
 *
 * `serve` wraps it in a loopback server. Tests drive it directly.
 */
export function createHandler(options: Options & { readonly origin: () => string }) {
  const launchKey =
    options.launchKey ?? NodeCrypto.randomBytes(24).toString("base64url");

  const sessionToken = NodeCrypto.randomBytes(32).toString("base64url");
  const clientName = options.clientName ?? "mori-web";

  const managed = new Map<string, Connection>(
    (options.hosts ?? []).map((host) => [
      host.id,
      {
        summary: {
          id: host.id,
          name: host.name,
          url: normalizeUrl(host.url),
          source: "managed",
          engine: host.engine ?? "unknown",
          description: host.description ?? null,
          pid: process.pid,
        },
        token: host.token,
      },
    ]),
  );

  const manual = new Map<string, Connection>();
  const inflight = new Set<AbortController>();
  let local = new Map<string, Connection>();
  let scannedAt = Number.NEGATIVE_INFINITY;
  let scanning: ReturnType<typeof scan> | undefined;
  let closed = false;

  const managedUrls = () => new Set([...managed.values()].map((c) => c.summary.url));

  async function scan() {
    const found = new Map<string, Connection>();
    const urls = new Set<string>();
    const ambiguous = new Set<string>();

    if (options.discover === false) {
      return { found, ambiguous };
    }
    const startedAt = Date.now();
    const skip = managedUrls();

    const discovered = discoverHosts(
      options.stateDir === undefined ? {} : { stateDir: options.stateDir },
    );

    for await (const record of discovered) {
      const url = normalizeUrl(record.url);

      if (skip.has(url)) {
        continue;
      }
      if (urls.has(url)) {
        ambiguous.add(url);
      }
      urls.add(url);

      const id = hashId(`${url}:${record.process.pid}:${record.process.started_at}`);
      found.set(id, {
        summary: {
          id,
          name: record.name,
          url,
          source: "local",
          engine: engineOf(record),
          description: null,
          pid: record.process.pid,
        },
        token: record.token,
      });
    }

    if (!closed) {
      local = found;
      scannedAt = startedAt;
    }

    return { found, ambiguous };
  }

  const rescan = () =>
    (scanning ??= scan().finally(() => {
      scanning = undefined;
    }));

  const listed = async () => {
    const { found } = await rescan();

    return [...managed.values(), ...found.values(), ...manual.values()].map(
      (connection) => connection.summary,
    );
  };

  /**
   * The host behind `id`, with a discovered host's record checked again first.
   *
   * A local id names one record's URL, process id, and start time, and a scan keeps
   * only records whose process is still running. Rescanning before a request, at most
   * once per {@link recordLifetime} so reconnecting streams share a scan, keeps a
   * token from reaching a process that took over the port after the host stopped.
   */
  const connection = async (id: string) =>
    managed.get(id) ??
    manual.get(id) ??
    (Date.now() - scannedAt < recordLifetime ? local : (await rescan()).found).get(id);

  // Recheck a local write after reading its body, since the host can stop while
  // the client is still uploading. The request stays pinned to its original id.
  const stillCurrent = async (host: Connection) => {
    const { found, ambiguous } = await rescan();
    const { id, name, url } = host.summary;
    const current = found.get(id);

    return (
      !ambiguous.has(url) &&
      !managed.has(id) &&
      !manual.has(id) &&
      current?.summary.name === name &&
      current.token === host.token
    );
  };

  async function notebookLink(
    response: NodeHttp.ServerResponse,
    params: URLSearchParams,
  ) {
    const hostId = params.get("host");
    const notebook = params.get("notebook");
    const source = params.get("source");
    const locator = source === null ? undefined : NotebookLinks.parse(source);
    const unavailable = () =>
      json(response, 404, {
        code: "notebook-link-unavailable",
        error:
          "The bookmarked document is unavailable. Check its host or reopen it from All hosts.",
      });
    const conflict = () =>
      json(response, 409, {
        code: "notebook-link-ambiguous",
        error:
          "More than one discovery record or catalog entry matches this document link.",
      });

    if (source !== null ? locator === undefined : !hostId || !notebook) {
      json(response, 400, {
        error: "Enter a document address or a valid source locator.",
      });
      return;
    }

    if (
      locator === undefined &&
      hostId !== null &&
      (managed.has(hostId) || manual.has(hostId))
    ) {
      json(response, 200, { host: hostId, notebook, source: null });
      return;
    }

    const { found, ambiguous } = await rescan();
    const host =
      locator === undefined
        ? found.get(hostId ?? "")
        : [...found.values()].find(
            ({ summary }) =>
              NotebookLinks.hostKey(summary.name, summary.url) === locator.host,
          );
    if (host === undefined) {
      unavailable();
      return;
    }
    if (ambiguous.has(host.summary.url)) {
      conflict();
      return;
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    inflight.add(controller);
    response.on("close", abort);

    try {
      // A catalog the host could not serve, a project it is still indexing, or a file
      // that saves kept replacing says nothing about the bookmarked file, so the answer
      // is a retryable 503, apart from the 404 of a file that is gone from a finished
      // index.
      const catalog = await readCatalog(
        host.summary.url,
        host.token,
        controller.signal,
      ).catch(() => undefined);

      if (catalog === undefined) {
        if (!controller.signal.aborted) {
          json(response, 503, {
            code: "notebook-link-catalog-unavailable",
            error:
              "The document's host did not answer with its documents. Try again shortly.",
          });
        }
        return;
      }
      const identity = NotebookLinks.hostKey(host.summary.name, host.summary.url);
      const result = await NotebookLinks.resolve(
        catalog,
        identity,
        options.stateDir ?? stateDir(),
        locator ?? notebook ?? "",
      );

      if (controller.signal.aborted) {
        return;
      }
      if (!(await stillCurrent(host))) {
        unavailable();
      } else if (result.status === "ambiguous" && locator !== undefined) {
        conflict();
      } else if (result.status === "indexing") {
        json(response, 503, {
          code: "notebook-link-indexing",
          error:
            "The document's host is still indexing its project. Try again shortly.",
        });
      } else if (result.status === "changing") {
        json(response, 503, {
          code: "notebook-link-changing",
          error:
            "The document's file kept changing as it was saved. Try again shortly.",
        });
      } else if (result.status === "found") {
        json(response, 200, {
          host: host.summary.id,
          notebook: result.notebook,
          source: result.source,
        });
      } else if (
        locator === undefined &&
        notebook !== null &&
        catalog.notebooks.has(notebook)
      ) {
        json(response, 200, { host: host.summary.id, notebook, source: null });
      } else {
        unavailable();
      }
    } catch {
      if (!controller.signal.aborted) {
        unavailable();
      }
    } finally {
      response.off("close", abort);
      inflight.delete(controller);
    }
  }

  /**
   * Reads or writes the canvas of a notebook whose host keeps no mori app config, in the
   * layout file beside the notebook. A write names the etag it read and answers 412 with
   * the canvas as it now is when the file changed since.
   */
  async function layout(
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    hostId: string,
    notebookId: string,
  ) {
    const host = await connection(hostId);
    if (host === undefined) {
      json(response, 404, { code: "host-unavailable", error: "No such host." });
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    inflight.add(controller);
    response.on("close", abort);
    let catalog: Awaited<ReturnType<typeof readCatalog>> | undefined;
    try {
      catalog = await readCatalog(
        host.summary.url,
        host.token,
        controller.signal,
      ).catch(() => undefined);
    } finally {
      response.off("close", abort);
      inflight.delete(controller);
    }
    const record = catalog?.notebooks.get(notebookId);
    const root =
      record === undefined
        ? null
        : (catalog?.projects.get(record.project_id)?.root ?? null);
    if (record === undefined || root === null || record.path === null) {
      json(response, 404, {
        code: "layout-unavailable",
        error: "The document has no file to keep a canvas beside.",
      });
      return;
    }
    if (record.operations.includes("mori.notebook.configure")) {
      json(response, 409, {
        code: "layout-in-notebook",
        error: "The document keeps its canvas in its app config.",
      });
      return;
    }
    const file = NodePath.resolve(root, Canvas.layoutFile(record.path));
    if (!isInside(NodePath.resolve(root), file)) {
      json(response, 404, {
        code: "layout-unavailable",
        error: "No such document file.",
      });
      return;
    }
    const current = await NodeFs.readFile(file, "utf8").catch(() => null);
    const etag =
      current === null
        ? "none"
        : NodeCrypto.createHash("sha256").update(current).digest("hex").slice(0, 16);
    const canvas =
      current === null
        ? Canvas.empty
        : Option.getOrElse(decodeLayout(current), () => Canvas.empty);
    if (request.method === "GET") {
      json(response, 200, { canvas, etag });
      return;
    }
    const body = await readBody(request, registrationLimit);
    const write =
      body === undefined ? undefined : decodeLayoutWrite(body.toString("utf8"));
    if (write === undefined || Option.isNone(write)) {
      json(response, 400, { error: "Send { base, canvas } with a valid canvas." });
      return;
    }
    if (write.value.base !== "*" && write.value.base !== etag) {
      json(response, 412, { canvas, etag });
      return;
    }
    const text = `${JSON.stringify(write.value.canvas, null, 2)}\n`;
    await NodeFs.mkdir(NodePath.dirname(file), { recursive: true });
    const staged = `${file}.${process.pid}.tmp`;
    await NodeFs.writeFile(staged, text);
    await NodeFs.rename(staged, file);
    json(response, 200, {
      canvas: write.value.canvas,
      etag: NodeCrypto.createHash("sha256").update(text).digest("hex").slice(0, 16),
    });
  }

  const origins = () => {
    const loopback = new URL(options.origin());

    const all = new Set([
      loopback.origin,
      `http://localhost:${loopback.port}`,
      ...(options.publicOrigins ?? []).map((origin) => new URL(origin).origin),
    ]);

    return all;
  };

  async function proxy(
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    host: Connection,
    path: string,
    search: string,
  ) {
    const headers = new Headers();

    for (const name of forwarded) {
      const value = request.headers[name];

      if (typeof value === "string") {
        headers.set(name, value);
      }
    }

    headers.set("authorization", `Bearer ${host.token}`);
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
    };

    if (request.method !== "GET" && request.method !== "HEAD") {
      const body = await readBody(request, proxyLimit);

      if (body === undefined) {
        tooLarge(response, proxyLimit, true);

        return;
      }
      init.body = body;

      if (host.summary.source === "local" && !(await stillCurrent(host))) {
        json(response, 404, {
          code: "host-unavailable",
          error: "This host is no longer available.",
        });

        return;
      }
    }

    const controller = new AbortController();
    inflight.add(controller);
    const abort = () => controller.abort();
    response.on("close", abort);
    init.signal = controller.signal;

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
          await once(response, "drain", { signal: controller.signal });
        }
      }

      response.end();
    } catch {
      if (controller.signal.aborted) {
        return;
      }

      // The next request rescans before it reaches a local host again. A host that
      // stopped drops out of that scan, and one that was briefly unreachable, such as
      // while it restarts, stays reachable instead of answering 404 until the scan.
      if (host.summary.source === "local") {
        scannedAt = Number.NEGATIVE_INFINITY;
      }

      if (response.headersSent) {
        response.destroy();
      } else {
        json(response, 502, {
          code: "host-unreachable",
          error: `Could not reach ${host.summary.name}. It may have stopped.`,
        });
      }
    } finally {
      response.off("close", abort);
      inflight.delete(controller);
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

    if (!url.pathname.startsWith("/api/")) {
      await serveStatic(request, response, decodeURIComponent(url.pathname));

      return;
    }

    const origin = request.headers.origin;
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
      if (!matches(request.headers.authorization, `Bearer ${launchKey}`)) {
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
    if (!matches(request.headers.authorization, `Bearer ${sessionToken}`)) {
      json(response, 401, {
        code: "session-required",
        error: "Open the launch link the gateway printed.",
      });

      return;
    }

    if (url.pathname === "/api/session") {
      json(response, 200, { canRegisterHosts: isLoopback(origin ?? self) });

      return;
    }

    if (url.pathname === "/api/notebook-links" && request.method === "GET") {
      await notebookLink(response, url.searchParams);

      return;
    }

    if (url.pathname === "/api/hosts" && request.method === "GET") {
      json(response, 200, await listed());

      return;
    }

    if (url.pathname === "/api/hosts" && request.method === "POST") {
      // A registration makes this machine connect to any URL with any token, so only
      // a page on the loopback origin, in the operator's own browser, may add one.
      if (origin === undefined || !isLoopback(origin)) {
        json(response, 403, {
          code: "registration-local-only",
          error: "Add hosts from the launch link on the machine that runs the gateway.",
        });

        return;
      }

      try {
        const body = await readBody(request, registrationLimit);

        if (body === undefined) {
          tooLarge(response, registrationLimit, false);

          return;
        }
        const input = decodeConnectInput(body.toString("utf8"));
        const hostUrl = normalizeUrl(input.url);
        const id = hashId(hostUrl);

        const summary: HostSummary = {
          id,
          name:
            input.name === undefined || input.name === ""
              ? new URL(hostUrl).host
              : input.name,
          url: hostUrl,
          source: "manual",
          engine: "unknown",
          description: null,
          pid: null,
        };

        const controller = new AbortController();
        const abort = () => controller.abort();
        inflight.add(controller);
        response.on("close", abort);

        try {
          const error = await catalogError(hostUrl, input.token, controller.signal);

          if (controller.signal.aborted) {
            return;
          }

          if (error !== undefined) {
            json(response, 502, { code: "host-catalog-unavailable", error });

            return;
          }

          manual.set(id, { summary, token: input.token });
          json(response, 201, summary);
        } finally {
          response.off("close", abort);
          inflight.delete(controller);
        }
      } catch {
        json(response, 400, { error: "Enter an HTTP or HTTPS API URL and its token." });
      }

      return;
    }

    const layoutRoute = /^\/api\/hosts\/([A-Za-z0-9_-]{1,64})\/layouts\/canvas$/.exec(
      url.pathname,
    );
    if (
      layoutRoute?.[1] !== undefined &&
      (request.method === "GET" || request.method === "PUT")
    ) {
      await layout(
        request,
        response,
        layoutRoute[1],
        url.searchParams.get("notebook") ?? "",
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
      const host = await connection(renderRoute[1]);
      if (host === undefined) {
        json(response, 404, {
          code: "host-unavailable",
          error: "This host is no longer available.",
        });
        return;
      }
      const body = await readBody(request, registrationLimit);
      if (body === undefined) {
        tooLarge(response, registrationLimit, false);
        return;
      }
      const header = (name: string) => {
        const value = request.headers[name];
        return typeof value === "string" ? value : undefined;
      };
      const answer = await options.render(
        { id: host.summary.id, url: host.summary.url, token: host.token },
        body.toString("utf8"),
        {
          kind: header("marimo-attachment-kind") ?? "browser",
          name: header("marimo-attachment-name") ?? clientName,
          identity: header("marimo-attachment-identity"),
        },
      );
      json(response, answer.status, answer.body);
      return;
    }

    const match = /^\/api\/hosts\/([A-Za-z0-9_-]{1,64})\/marimo(\/.*)$/.exec(
      url.pathname,
    );

    if (match?.[1] === undefined || match[2] === undefined) {
      json(response, 404, { error: "No such route." });

      return;
    }

    const host = await connection(match[1]);

    if (host === undefined) {
      json(response, 404, {
        code: "host-unavailable",
        error: "This host is no longer available.",
      });

      return;
    }

    await proxy(request, response, host, match[2], url.search);
  }

  return {
    launchKey,
    handle: (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
      void handle(request, response).catch(() => {
        if (response.destroyed) {
          return;
        }

        if (response.headersSent) {
          response.destroy();
        } else {
          json(response, 500, { error: "The gateway failed to answer." });
        }
      });
    },
    close: () => {
      closed = true;

      for (const controller of inflight) {
        controller.abort();
      }
      inflight.clear();
      manual.clear();
      local.clear();
    },
  };
}

/** Serves a gateway on 127.0.0.1 until the scope closes. */
export const serve = Effect.fnUntraced(function* (options: Options) {
  let origin = "";

  const gateway = yield* Effect.acquireRelease(
    Effect.sync(() => createHandler({ ...options, origin: () => origin })),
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
