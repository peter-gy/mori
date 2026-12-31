/**
 * The hosts a gateway reaches, and the one rule for when it sends a host its token.
 *
 * Hosts are `managed` by the gateway's own program, `local` ones that published a
 * private discovery record on this machine, or `manual` ones a person registered. The
 * first and last keep the URL and token they came with. A local id names one record's
 * URL, process id, and start time, so its process can stop and another program can take
 * over its port.
 *
 * No caller sees a token. A {@link Connection} has a `fetch` that adds it, and for a local
 * host that `fetch` comes from `@mori/core/LocalHosts`, which looks at the record and its
 * process before every request and refuses a URL that two records claim.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import { EventUnreadable, StreamRefused } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";
import * as LocalHosts from "@mori/core/LocalHosts";
import { Cause, Effect, Schema } from "effect";

/** Where a host came from. */
type Source = "managed" | "local" | "manual";

/** A host as the browser sees it, without its token. */
interface HostSummary {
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

/** A host and the way to reach it. */
interface Connection {
  readonly summary: HostSummary;
  /**
   * Sends a request to the host with its token. For a local host, each request looks at
   * the records first, and one that nobody vouches for is answered as {@link refused} says.
   */
  readonly fetch: typeof globalThis.fetch;
}

/** The host did not show its catalog in time, or refused to. */
export class CatalogUnavailable extends Schema.TaggedError<CatalogUnavailable>()(
  "@mori/gateway/CatalogUnavailable",
  { message: Schema.String },
) {}

/** A status and JSON body to answer a request with. */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** The answer to a request whose host cannot be reached. */
export function refused(error: LocalHosts.Refusal | CatalogUnavailable): Answer {
  return LocalHosts.isRefusal(error)
    ? LocalHosts.refused(error)
    : {
        status: 503,
        body: { code: "host-catalog-unavailable", error: error.message },
      };
}

/** The hosts of one gateway. */
export interface Interface {
  /** Every host, managed ones first, after a scan for local ones. */
  readonly list: Effect.Effect<ReadonlyArray<HostSummary>, LocalHosts.Refusal>;
  /** The host with an id, a local one only while its record and its process stand. */
  readonly resolve: (id: string) => Effect.Effect<Connection, LocalHosts.Refusal>;
  /** The local host `matches` accepts, while it stands. */
  readonly discovered: (
    matches: (host: Pick<HostSummary, "name" | "url">) => boolean,
  ) => Effect.Effect<Connection, LocalHosts.Refusal>;
  /** The host's projects and notebooks, once its stream has shown them all. */
  readonly catalog: (
    connection: Connection,
  ) => Effect.Effect<Session.CatalogState, CatalogUnavailable>;
  /** Adds a manual host once its catalog reads with the token. */
  readonly register: (host: {
    readonly url: string;
    readonly token: string;
    readonly name?: string | undefined;
  }) => Effect.Effect<HostSummary, CatalogUnavailable>;
}

/** Where to find hosts. */
export interface Options {
  readonly hosts: ReadonlyArray<ManagedHost>;
  /** Whether to scan for local hosts. */
  readonly discover: boolean;
  /** The marimo state directory that holds the records. */
  readonly stateDir: string;
}

/** Whether `input` is an HTTP or HTTPS URL without credentials, a query, or a fragment. */
export const isApiUrl = (input: string) => {
  const url = URL.canParse(input) ? new URL(input) : undefined;

  return (
    url !== undefined &&
    ["http:", "https:"].includes(url.protocol) &&
    `${url.username}${url.password}${url.search}${url.hash}` === ""
  );
};

const normalizeUrl = (input: string) => new URL(input).href.replace(/\/+$/, "");

const hashId = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 16);

// `marimo edit` runs Python. mori hosts name themselves `mori-<engine>`.
const engineOf = (name: string) =>
  name === "marimo" ? "python" : (/^mori-(.+)$/.exec(name)?.[1] ?? "unknown");

const local = ({ id, name, url, pid, fetch }: LocalHosts.LocalHost): Connection => ({
  summary: {
    id,
    name,
    url,
    source: "local",
    engine: engineOf(name),
    description: null,
    pid,
  },
  fetch,
});

/** How long a host may take to show its catalog. */
const catalogTimeout = 4000;

const catalogReason = (name: string) => (error: unknown) => {
  if (Schema.is(EventUnreadable)(error)) {
    return new CatalogUnavailable({
      message:
        error.event === null
          ? `${name} sent an event that is too large to read.`
          : `${name} sent a ${error.event} event this version of mori cannot read. Update mori.`,
    });
  }

  if (!Schema.is(StreamRefused)(error)) {
    return new CatalogUnavailable({
      message: `Could not reach ${name} or read its catalog within ${catalogTimeout / 1000} seconds.`,
    });
  }

  return new CatalogUnavailable({
    message:
      error.status === 401 || error.status === 403
        ? "The host refused the token. Check its credentials."
        : `${error.message}. Check the host's API URL.`,
  });
};

const catalog = ({ summary, fetch }: Connection) =>
  Effect.tryPromise({
    try: async (signal) => {
      const session = new Session.HostSession(
        Session.connect({ url: summary.url, fetch }),
      );
      const close = () => session.close();
      signal.addEventListener("abort", close, { once: true });

      try {
        signal.throwIfAborted();
        return await session.waitFor((state) => state.phase === "live", catalogTimeout);
      } finally {
        signal.removeEventListener("abort", close);
        session.close();
      }
    },
    catch: (error) => error,
  }).pipe(
    // The answer says what a person can do, and the log says what went wrong.
    Effect.tapError((error) =>
      Effect.logWarning("mori.gateway.catalog_unavailable", Cause.fail(error)).pipe(
        Effect.annotateLogs({ host_id: summary.id }),
      ),
    ),
    Effect.mapError(catalogReason(summary.name)),
  );

/** Looks at the discovery records, and logs why when they do not read. */
const looking = <A>(look: () => Promise<A>) =>
  Effect.tryPromise({
    try: look,
    // Every method of `records` rejects with a refusal.
    catch: (cause) =>
      LocalHosts.isRefusal(cause)
        ? cause
        : new LocalHosts.LookupFailed({ message: String(cause), cause }),
  }).pipe(
    Effect.tapErrorTag("@mori/core/LookupFailed", ({ cause }) =>
      Effect.logWarning("mori.gateway.discovery_failed", Cause.fail(cause)),
    ),
  );
/** The answer of a gateway that does not look for hosts. */
const nowhere = Effect.fail(
  new LocalHosts.HostUnavailable({ message: "This host is no longer available." }),
);

/** The hosts `options` names and finds. */
export function make(options: Options): Interface {
  const managed = new Map<string, Connection>(
    options.hosts.map((host) => [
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
        fetch: LocalHosts.bearer(host.token),
      },
    ]),
  );
  const managedUrls = new Set([...managed.values()].map(({ summary }) => summary.url));
  const manual = new Map<string, Connection>();
  const records = LocalHosts.make({ stateDir: options.stateDir });

  return {
    list: Effect.map(
      options.discover ? looking(records.list) : Effect.succeed([]),
      (found) => [
        ...[...managed.values()].map(({ summary }) => summary),
        ...found
          .filter(({ url }) => !managedUrls.has(url))
          .map((host) => local(host).summary),
        ...[...manual.values()].map(({ summary }) => summary),
      ],
    ),
    resolve: (id) =>
      Effect.suspend((): Effect.Effect<Connection, LocalHosts.Refusal> => {
        const kept = managed.get(id) ?? manual.get(id);

        if (kept !== undefined) {
          return Effect.succeed(kept);
        }

        return options.discover
          ? Effect.map(
              looking(() => records.resolve(id)),
              local,
            )
          : nowhere;
      }),
    discovered: (matches) =>
      options.discover
        ? Effect.map(
            looking(() =>
              records.find((host) => !managedUrls.has(host.url) && matches(host)),
            ),
            local,
          )
        : nowhere,
    catalog,
    register: ({ url: input, token, name }) => {
      const url = normalizeUrl(input);
      const host: Connection = {
        summary: {
          id: hashId(url),
          name: name === undefined || name === "" ? new URL(url).host : name,
          url,
          source: "manual",
          engine: "unknown",
          description: null,
          pid: null,
        },
        fetch: LocalHosts.bearer(token),
      };

      return Effect.map(catalog(host), () => {
        manual.set(host.summary.id, host);
        return host.summary;
      });
    },
  };
}
