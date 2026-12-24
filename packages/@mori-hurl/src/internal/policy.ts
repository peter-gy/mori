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
 * IPv4 address in dotted decimal, or a bracketed IPv6 address. Its path may not step out
 * with an encoded slash, as `/api/..%2fadmin` does on a server that decodes it before it
 * resolves the `..`. With `allow`, a cell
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

/** Whether a server that decodes the path first could read a `..` in it. */
const climbs = (pathname: string) =>
  pathname
    .replaceAll(/%2e/gi, ".")
    .split(/\/|%2f|%5c/i)
    .includes("..");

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
