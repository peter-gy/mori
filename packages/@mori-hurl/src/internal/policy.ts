/**
 * Decides which requests a cell may send and which Hurl `[Options]` it may set.
 *
 * Every cell is refused `output`, which would write a response to a file of the
 * host's choosing, because mori reads responses from Hurl's report. Hurl reads the
 * files `cacert`, `cert`, `key`, `netrc`, `netrc-file`, `netrc-optional`, and
 * `pinnedpubkey` name from anywhere on the host, outside `--file-root`, so a cell may
 * set them only when the host opts in with `hostFiles`. A `pinnedpubkey` of
 * `sha256//` hashes reads no file, so it is always allowed.
 *
 * A host that passes `allow` lists the URLs requests may reach. Each entry is an
 * `http` or `https` URL whose scheme, host, and port a request must match exactly,
 * and whose path a request's path must equal or continue past a `/`. A request URL
 * passes when it parses the same way for mori and for curl: no user name or password,
 * no backslash, white space, or control character, and a host spelled as a name, an
 * IPv4 address in dotted decimal, or a bracketed IPv6 address. Its path may hold no
 * segment that some server reads as `..`, as one that decodes the path before it resolves
 * it reads `/api/..%2fadmin`, and one that drops path parameters `/api/..;/admin`. With
 * `allow`, a cell
 * may set only the options in `allowedOptions` and the file options `hostFiles`
 * allows, and its URLs may read no name
 * the cell itself defines, through `[Options]` variables or the captures of an earlier
 * entry, because Hurl binds those after mori checked the URL.
 *
 * @module
 */
import type * as Hurl from "../Hurl.ts";

/** One `allow` entry, parsed. */
export interface Prefix {
  readonly text: string;
  readonly protocol: string;
  readonly hostname: string;
  readonly port: string;
  /** The path, ending with `/`. */
  readonly path: string;
}

/** The Hurl options a cell may set when the host passes `allow`. */
const allowedOptions: ReadonlySet<string> = new Set([
  "aws-sigv4",
  "compressed",
  "connect-timeout",
  "delay",
  "digest",
  "fail-with-body",
  "header",
  "http1.0",
  "http1.1",
  "http2",
  "http2-prior-knowledge",
  "http3",
  "ipv4",
  "ipv6",
  "limit-rate",
  "max-redirs",
  "max-time",
  "negotiate",
  "no-header",
  "no-jsonpath-coercion",
  "ntlm",
  "pinnedpubkey",
  "repeat",
  "retry",
  "retry-interval",
  "skip",
  "tls-max",
  "tls-min",
  "user",
  "variable",
  "verbose",
  "verbosity",
  "very-verbose",
]);

/** The options that read a file the host names, outside the notebook's directory. */
const fileOptions: ReadonlySet<string> = new Set([
  "cacert",
  "cert",
  "key",
  "netrc",
  "netrc-file",
  "netrc-optional",
  "pinnedpubkey",
]);

/** An authority curl and the WHATWG URL parser read alike: a host and a port. */
const authority =
  /^(?:([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)|\[([0-9a-f:.]+)\])(?::(\d{1,5}))?$/i;

/** The URL a request names, when mori and curl read it alike. */
function parse(text: string): URL | undefined {
  // eslint-disable-next-line no-control-regex -- control characters are what it refuses
  if (/[\s\\\u0000-\u001f\u007f]/.test(text)) {
    return undefined;
  }
  const scheme = /^(https?):\/\/([^/?#]*)/i.exec(text);
  const found = scheme === null ? null : authority.exec(scheme[2] ?? "");

  if (scheme === null || found === null || !URL.canParse(text)) {
    return undefined;
  }
  const url = new URL(text);
  const name = found[1];

  // The parser rewrites hosts such as `0x7f.1` and `127.1`, which curl may read
  // otherwise, so a named host passes only as the parser spells it.
  return url.username === "" &&
    url.password === "" &&
    (name === undefined || url.hostname === name.toLowerCase())
    ? url
    : undefined;
}

/** Parses the host's `allow` entries, failing with a message for one that is not a URL prefix. */
export function prefixes(allow: ReadonlyArray<string>): ReadonlyArray<Prefix> | string {
  const parsed: Array<Prefix> = [];

  for (const text of allow) {
    const url = parse(text);

    if (url === undefined || url.search !== "" || url.hash !== "") {
      return `allow takes http or https URLs without a user name, password, query, or fragment, not ${text}`;
    }
    parsed.push({
      text,
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname.endsWith("/") ? url.pathname : url.pathname + "/",
    });
  }
  return parsed;
}

/** Overlong UTF-8 of the three characters, which lax decoders accept. */
const overlong = [
  [/%c0%ae|%e0%80%ae|%f0%80%80%ae/gi, "."],
  [/%c0%af|%e0%80%af|%f0%80%80%af/gi, "/"],
  [/%c1%9c|%e0%81%9c|%f0%80%81%9c/gi, "\\"],
] as const;

/** A path with one layer of its escapes decoded, as leniently as any server does. */
function decoded(path: string): string {
  let text = path;

  for (const [bytes, character] of overlong) {
    text = text.replaceAll(bytes, character);
  }

  return text
    .replaceAll(/%u([0-9a-f]{4})/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replaceAll(/(?:%[0-9a-f]{2})+/gi, (bytes) =>
      Buffer.from(bytes.replaceAll("%", ""), "hex").toString("utf8"),
    );
}

/**
 * Whether some server could read a `..` in the path.
 *
 * Servers and the proxies in front of them decode a path once or more, take a backslash
 * or a compatible form of a dot or slash for the plain one, skip white space and control
 * characters, and end a segment at its parameters or at an encoded `?`, `#`, or null.
 */
function climbs(pathname: string): boolean {
  let path = pathname;

  // Each layer shortens the text, so this ends.
  for (let next = decoded(path); next !== path; next = decoded(path)) {
    path = next;
  }

  return path
    .normalize("NFKC")
    .split(/[/\\\u2044\u2215]/)
    .some((segment) => {
      const [name = ""] = segment.split(/[;?#\0]/);

      return name.replaceAll(/[\s\p{Cc}]/gu, "") === "..";
    });
}

/** Whether `url` lies under one of the prefixes. */
export function permits(allow: ReadonlyArray<Prefix>, text: string): boolean {
  const url = parse(text);

  return (
    url !== undefined &&
    !climbs(url.pathname) &&
    allow.some(
      (prefix) =>
        url.protocol === prefix.protocol &&
        url.hostname === prefix.hostname &&
        url.port === prefix.port &&
        (url.pathname + "/").startsWith(prefix.path),
    )
  );
}

/** Why a cell may not set `option`, or undefined when it may. */
export function refusal(
  option: { readonly name: string; readonly value?: unknown },
  policy: {
    readonly allow: ReadonlyArray<Prefix> | undefined;
    readonly hostFiles: boolean;
  },
): string | undefined {
  const { name, value } = option;
  const pinsHashes =
    name === "pinnedpubkey" &&
    typeof value === "string" &&
    value.split(";").every((pin) => pin.startsWith("sha256//"));

  if (name === "output") {
    return "mori reads every response from Hurl's report, so a request may not set the output option";
  }
  if (fileOptions.has(name) && !pinsHashes) {
    return policy.hostFiles
      ? undefined
      : `The ${name} option reads a file of the host, which this host does not allow`;
  }
  return policy.allow === undefined || allowedOptions.has(name)
    ? undefined
    : `This host allows requests to ${policy.allow.map((prefix) => prefix.text).join(", ")} only, so a request may not set the ${name} option`;
}

/** The option of `entries` a cell may not set, with why, or undefined. */
export function refused(
  entries: ReadonlyArray<Hurl.Entry>,
  policy: Parameters<typeof refusal>[1],
): string | undefined {
  for (const entry of entries) {
    for (const option of entry.request.options ?? []) {
      const why = refusal(option, policy);

      if (why !== undefined) {
        return why;
      }
    }
  }
  return undefined;
}
