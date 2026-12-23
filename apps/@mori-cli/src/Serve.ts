/**
 * Serves a host's API over loopback HTTP.
 *
 * {@link serveHost} answers the host API under `/api/marimo/v1` with `@mori/core`'s
 * authentication and origin rules and publishes a discovery record, so `mori hosts`,
 * `mori web`, marimo, and moku can find the server. Any layer that provides
 * `Host.Service` plugs in, so the SQL host and the JavaScript host share one entry
 * point. Browsers reach hosts through `mori web`, which keeps their tokens.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { Workspace } from "@mori/sql/host";
 * import { serveHost } from "./Serve.ts";
 *
 * const program = Effect.gen(function* () {
 *   const host = Workspace.layer({ directory: "./mori-examples/sql" });
 *   const served = yield* serveHost({ host, port: 0 });
 *   console.log(served.api);
 *   yield* Effect.never;
 * }).pipe(Effect.scoped);
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as Discovery from "@mori/core/Discovery";
import { BookmarkState } from "@mori/core/FileStore";
import type * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Layer, Schema } from "effect";

/** The server could not start. */
export class ServeError extends Schema.TaggedError<ServeError>()(
  "@mori/cli/ServeError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  },
) {}

/** How to serve a host. */
export interface Options<E = never> {
  /** The host to serve, such as the SQL host or the JavaScript host. */
  readonly host: Layer.Layer<Host.Service, E>;
  /** The port to listen on. Defaults to 2718. Pass 0 for any free port. */
  readonly port?: number | undefined;
  /** The bearer token clients send. Defaults to a fresh random token. */
  readonly token?: string | undefined;
  /** Browser origins allowed to call the API across origins, such as a moku dev server. */
  readonly origins?: ReadonlyArray<string> | undefined;
  /** Whether to publish a discovery record. Defaults to true. */
  readonly discovery?: boolean | undefined;
  /** The program name the discovery record shows. Defaults to `mori`. */
  readonly name?: string | undefined;
  /** The marimo state directory for the discovery record. */
  readonly stateDir?: string | undefined;
}

/** A running server. */
export interface Served {
  /** The server's origin, such as `http://127.0.0.1:2718`. */
  readonly origin: string;
  /** The API base URL. */
  readonly api: string;
  readonly token: string;
  readonly port: number;
  /** The discovery record's path, or null when none was published. */
  readonly record: string | null;
}

/** Serves `options.host` until the scope closes. */
export const serveHost = Effect.fnUntraced(function* <E>(options: Options<E>) {
  const token = options.token ?? NodeCrypto.randomBytes(24).toString("base64url");
  const stateDir = options.stateDir ?? Discovery.stateDir();
  const host =
    options.discovery === false
      ? options.host
      : options.host.pipe(Layer.provide(Layer.succeed(BookmarkState, stateDir)));

  const app = yield* Effect.acquireRelease(
    Effect.map(Effect.context<never>(), (context) =>
      Http.toWebHandler(host, { token, origins: options.origins, context }),
    ),
    (app) => Effect.promise(() => app.dispose()),
  );

  const api = Http.nodeListener(app);

  const server = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<NodeHttp.Server>((resolve, reject) => {
          const server = NodeHttp.createServer(api);
          // Event streams stay open between the host's pings.
          server.requestTimeout = 0;
          server.once("error", reject);
          server.listen(options.port ?? 2718, "127.0.0.1", () => resolve(server));
        }),
      catch: (cause) =>
        new ServeError({
          message: `Could not listen on 127.0.0.1:${options.port ?? 2718}`,
          cause,
        }),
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
    return yield* new ServeError({
      message: "The server has no TCP address",
      cause: address,
    });
  }

  const { port } = address;
  const origin = `http://127.0.0.1:${port}`;
  const url = `${origin}${Protocol.basePath}`;

  // The host builds on its first request. Building it now surfaces a failing layer at
  // startup and publishes discovery only once the catalog can answer.
  const warm = yield* Effect.promise(() =>
    app.handler(
      new Request(`${url}/events?kinds=host`, {
        headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(2000),
      }),
      { remoteAddress: "127.0.0.1", localPort: port },
    ),
  );

  yield* Effect.promise(async () => warm.body?.cancel());

  if (!warm.ok) {
    return yield* new ServeError({
      message: `The host did not start (${warm.status})`,
      cause: warm.status,
    });
  }

  const record =
    options.discovery === false
      ? null
      : (yield* Discovery.publish({
          url,
          token,
          name: options.name,
          stateDir,
        }).pipe(
          Effect.mapError((cause) => new ServeError({ message: cause.message, cause })),
        )).path;

  const served: Served = {
    origin,
    api: url,
    token,
    port,
    record,
  };

  return served;
});
