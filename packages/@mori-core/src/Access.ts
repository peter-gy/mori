/**
 * Who may call a server that listens on this machine.
 *
 * {@link refuse} makes the three checks every such server owes its caller, in order. The
 * connection comes from a loopback address, the `Host` header names the server's own
 * loopback address, which a page that rebinds a DNS name to `127.0.0.1` cannot send,
 * and the `Authorization` header carries the server's bearer token. `Http` guards the
 * host API and other handlers with it.
 *
 * @example
 * ```ts
 * import * as Access from "@mori/core/Access";
 *
 * Access.refuse(
 *   { host: "127.0.0.1:2718", authorization: "Bearer secret" },
 *   { remoteAddress: "127.0.0.1", localPort: 2718 },
 *   "secret",
 * ); // null
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";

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

/** Compares the bearer credential of an `Authorization` header with `token` in constant time. */
export function bears(authorization: string | undefined, token: string): boolean {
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

/** The first check the request fails, or null for a request the server may answer. */
export const refuse = (
  { host, authorization }: Credentials,
  connection: Connection,
  token: string,
): Refusal | null =>
  !isLoopback(connection.remoteAddress)
    ? "peer"
    : !hostHeaderOk(host, connection.localPort)
      ? "host"
      : !bears(authorization, token)
        ? "token"
        : null;
