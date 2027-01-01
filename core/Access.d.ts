/** The connection a request arrived on, for transports that do not report it. */
export interface Connection {
    /** The peer's address, such as `127.0.0.1` or `::1`. */
    readonly remoteAddress?: string | undefined;
    /** The port the server accepted the connection on, which `Host` must name. */
    readonly localPort?: number | undefined;
}
/** The headers a check reads. */
export interface Credentials {
    readonly host: string | undefined;
    readonly authorization: string | undefined;
}
/** The first check a request failed: its peer, its `Host` header, or its token. */
export type Refusal = "peer" | "host" | "token";
/** Compares the bearer credential of an `Authorization` header with `token` in constant time. */
export declare function bears(authorization: string | undefined, token: string): boolean;
/** The first check the request fails, or null for a request the server may answer. */
export declare const refuse: ({ host, authorization }: Credentials, connection: Connection, token: string) => Refusal | null;
