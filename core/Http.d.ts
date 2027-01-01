import * as NodeHttp from "node:http";
import type { Duration } from "effect";
import { Cause, Context, Effect, Layer, Redacted, Schema } from "effect";
import { HttpRouter } from "effect/http";
import * as Access from "./Access.js";
import * as Host from "./Host.js";
/** The connection a request arrived on, for transports that do not report it. */
export type Connection = Access.Connection;
/** The connection of the current request. Defaults to an unknown peer, which is refused. */
export declare const Connection: Context.Reference<Access.Connection>;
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
/**
 * Routes for the host API, the routes of the host's features, and the guard in front
 * of them. Requires {@link Host.Service}.
 */
export declare const layer: (options: Options) => Layer.Layer<never, never, Host.Service | HttpRouter.HttpRouter>;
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
/**
 * Serves a host layer as a `fetch`-style handler.
 *
 * The host is built on the first request and shared by every request after it. The
 * handler runs apart from the program that makes it, so pass that program's `context`
 * for the host to log and trace where the program does. Defaults to Effect's loggers,
 * which write to standard output, and to no export of spans.
 */
export declare function toWebHandler<E>(host: Layer.Layer<Host.Service, E>, options: Options & {
    readonly context?: Context.Context<never> | undefined;
}): WebHandler;
/**
 * Puts the host API's loopback, `Host`, and token checks in front of another handler,
 * such as an MCP server, so a request without the token never reaches it.
 *
 * A refused request answers `403`, or `401` with `WWW-Authenticate: Bearer`, as a
 * problem.
 */
export declare function guard(web: Omit<WebHandler, "admits">, token: string): WebHandler;
/** How {@link nodeListener} reads requests. */
export interface ListenerOptions {
    /** The largest request body it reads, in bytes. Defaults to 16 MiB. */
    readonly maxBodyBytes?: number | undefined;
}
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
export declare function nodeListener(web: WebHandler, options?: ListenerOptions): (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => void;
declare const ListenError_base: Schema.Class<ListenError, Schema.TaggedStruct<"@mori/core/ListenError", {
    readonly port: Schema.Int;
    readonly message: Schema.String;
    readonly cause: Schema.Defect;
}>, Cause.YieldableError>;
/** The port is taken or may not be used. */
export declare class ListenError extends ListenError_base {
}
/**
 * Answers requests to a port of 127.0.0.1 until the scope closes.
 *
 * `port` defaults to any free one. Closing the scope ends every open connection,
 * including event streams, before it releases what was acquired earlier.
 */
export declare const listen: (listener: NodeHttp.RequestListener<typeof NodeHttp.IncomingMessage, typeof NodeHttp.ServerResponse>, options?: {
    readonly port?: number | undefined;
} | undefined) => Effect.Effect<{
    port: number;
    origin: string;
    /**
     * Ends every open connection. Clients can connect again on Node.js, while Bun also
     * stops listening.
     */
    disconnect: Effect.Effect<void, never, never>;
}, ListenError, import("effect/Scope").Scope>;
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
export declare const serve: (args_0: Options & {
    readonly host: Host.Interface;
    /** Defaults to any free port. */
    readonly port?: number | undefined;
}) => Effect.Effect<{
    url: string;
    port: number;
    origin: string;
    /**
     * Ends every open connection. Clients can connect again on Node.js, while Bun also
     * stops listening.
     */
    disconnect: Effect.Effect<void, never, never>;
}, ListenError, import("effect/Scope").Scope>;
export {};
