/**
 * The hosts a gateway reaches, and the one rule for when it sends a host its token.
 *
 * Hosts are `managed` by the gateway's own program, `local` ones that published a
 * private discovery record on this machine, or `manual` ones a person registered. The
 * first and last keep the URL and token they came with. A local id names one record's
 * URL, process id, and start time, so its process can stop and another program can take
 * over its port.
 *
 * {@link Interface.resolve} is the only way to a token, for reads and for changes alike.
 * It answers a local host only while a scan finds its record with its process running,
 * and refuses it while two records claim one URL, because one of them would receive the
 * other's token.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import { EventUnreadable, StreamRefused } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";
import type { HostRecordOutput } from "@mori/protocol/Schemas";
import { discoverHosts } from "@marimo-team/client/node";
import { Cause, Effect, Schema } from "effect";
import * as Scans from "./internal/scans.ts";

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

/** A host with the token that reaches it. */
interface Connection {
  readonly summary: HostSummary;
  readonly token: string;
}

/** This machine's discovery records could not be scanned. */
class DiscoveryFailed extends Schema.TaggedError<DiscoveryFailed>()(
  "@mori/gateway/DiscoveryFailed",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  },
) {}

/** No host has the id, or the one that had it stopped. */
class HostUnavailable extends Schema.TaggedError<HostUnavailable>()(
  "@mori/gateway/HostUnavailable",
  {
    message: Schema.String,
  },
) {}

/** Two discovery records claim the host's URL. */
class HostAmbiguous extends Schema.TaggedError<HostAmbiguous>()(
  "@mori/gateway/HostAmbiguous",
  {
    message: Schema.String,
  },
) {}

/** The host did not show its catalog in time, or refused to. */
export class CatalogUnavailable extends Schema.TaggedError<CatalogUnavailable>()(
  "@mori/gateway/CatalogUnavailable",
  { message: Schema.String },
) {}

/** Why no token was sent to a host. */
export type Refusal = DiscoveryFailed | HostUnavailable | HostAmbiguous;

/** A status and JSON body to answer a request with. */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** The answer to a request whose host cannot be reached. */
export function refused(error: Refusal | CatalogUnavailable): Answer {
  const { message } = error;

  switch (error._tag) {
    case "@mori/gateway/DiscoveryFailed":
      return { status: 503, body: { code: "discovery-failed", error: message } };
    case "@mori/gateway/HostUnavailable":
      return { status: 404, body: { code: "host-unavailable", error: message } };
    case "@mori/gateway/HostAmbiguous":
      return { status: 409, body: { code: "host-ambiguous", error: message } };
    case "@mori/gateway/CatalogUnavailable":
      return {
        status: 503,
        body: { code: "host-catalog-unavailable", error: message },
      };
  }
}

/** The hosts of one gateway. */
export interface Interface {
  /** Every host, managed ones first, after a scan for local ones. */
  readonly list: Effect.Effect<ReadonlyArray<HostSummary>, DiscoveryFailed>;
  /**
   * The host with an id. A `read` accepts a scan up to a second old, so reconnecting
   * streams share one. A `write` needs a scan that starts after it, so call it once the
   * request's body arrived.
   */
  readonly resolve: (
    id: string,
    use: "read" | "write",
  ) => Effect.Effect<Connection, Refusal>;
  /** The local host `matches` accepts in a new scan. */
  readonly discovered: (
    matches: (summary: HostSummary) => boolean,
  ) => Effect.Effect<Connection, Refusal>;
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
  /**
   * Makes the next request scan again, after a request to the host failed. No scan that
   * had already started vouches for a host any more. A host that stopped drops out of
   * the new scan, and one that restarted its listener stays.
   */
  readonly doubt: () => void;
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
const engineOf = (record: HostRecordOutput) =>
  record.name === "marimo"
    ? "python"
    : (/^mori-(.+)$/.exec(record.name)?.[1] ?? "unknown");

/** How long a scan vouches for a local host's reads. */
const scanLifetime = 1000;

/** How long a host may take to show its catalog. */
const catalogTimeout = 4000;

const catalogReason = (name: string) => (error: unknown) => {
  if (Schema.is(EventUnreadable)(error)) {
    return new CatalogUnavailable({
      message: `${name} sent a ${error.event} event this version of mori cannot read. Update mori.`,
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

const catalog = ({ summary, token }: Connection) =>
  Effect.tryPromise({
    try: async (signal) => {
      const session = new Session.HostSession(
        Session.connect({
          url: summary.url,
          token,
          fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
        }),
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

/** One look at the discovery records. */
interface Scan {
  readonly at: number;
  readonly hosts: ReadonlyMap<string, Connection>;
  /** The URLs more than one record claims. */
  readonly contested: ReadonlySet<string>;
}

const nothing: Scan = {
  at: Number.NEGATIVE_INFINITY,
  hosts: new Map(),
  contested: new Set(),
};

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
        token: host.token,
      },
    ]),
  );
  const managedUrls = new Set([...managed.values()].map(({ summary }) => summary.url));
  const manual = new Map<string, Connection>();
  let latest = nothing;
  let scans = Scans.none;
  let scanning: Promise<unknown> | undefined;

  const look = async () => {
    scans = Scans.start(scans);
    const at = Date.now();
    const hosts = new Map<string, Connection>();
    const urls = new Set<string>();
    const contested = new Set<string>();

    for await (const record of discoverHosts({ stateDir: options.stateDir })) {
      const url = normalizeUrl(record.url);

      if (managedUrls.has(url)) {
        continue;
      }
      if (urls.has(url)) {
        contested.add(url);
      }
      urls.add(url);

      const id = hashId(`${url}:${record.process.pid}:${record.process.started_at}`);
      hosts.set(id, {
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

    latest = { at, hosts, contested };
    scans = Scans.finish(scans);
  };

  /**
   * The first finished scan that vouches for a request that arrives now. One scan runs at
   * a time, and the requests it is too old for share the next one.
   */
  const vouching = async (use: "read" | "write"): Promise<Scan> => {
    if (!options.discover) {
      return nothing;
    }
    const recent = Date.now() - latest.at < scanLifetime;
    const needed = Scans.needed(scans, use, recent);

    while (scans.finished < needed) {
      scanning ??= look().finally(() => {
        scanning = undefined;
      });
      const number = scans.started;

      try {
        await scanning;
      } catch (error) {
        // A scan that was too old to help is no reason to refuse the request.
        if (number >= needed) {
          throw error;
        }
      }
    }

    return latest;
  };

  const scan = (use: "read" | "write") =>
    Effect.tryPromise({
      try: () => vouching(use),
      catch: (cause) =>
        new DiscoveryFailed({
          message:
            "Could not look for hosts on this machine, because its discovery records did not scan.",
          cause,
        }),
    }).pipe(
      Effect.tapError(({ cause }) =>
        Effect.logWarning("mori.gateway.discovery_failed", Cause.fail(cause)),
      ),
    );

  const trusted = (
    { contested }: Scan,
    host: Connection | undefined,
  ): Effect.Effect<Connection, HostUnavailable | HostAmbiguous> =>
    host === undefined
      ? Effect.fail(
          new HostUnavailable({ message: "This host is no longer available." }),
        )
      : contested.has(host.summary.url)
        ? Effect.fail(
            new HostAmbiguous({
              message: `More than one discovery record claims ${host.summary.url}, so the gateway sends it no token. Stop the hosts there and start one again.`,
            }),
          )
        : Effect.succeed(host);

  return {
    list: Effect.map(scan("write"), ({ hosts }) =>
      [...managed.values(), ...hosts.values(), ...manual.values()].map(
        ({ summary }) => summary,
      ),
    ),
    resolve: (id, use) =>
      Effect.suspend((): Effect.Effect<Connection, Refusal> => {
        const kept = managed.get(id) ?? manual.get(id);

        if (kept !== undefined) {
          return Effect.succeed(kept);
        }

        return Effect.flatMap(scan(use), (found) =>
          trusted(found, found.hosts.get(id)),
        );
      }),
    discovered: (matches) =>
      Effect.flatMap(scan("write"), (found) =>
        trusted(
          found,
          [...found.hosts.values()].find(({ summary }) => matches(summary)),
        ),
      ),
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
        token,
      };

      return Effect.map(catalog(host), () => {
        manual.set(host.summary.id, host);
        return host.summary;
      });
    },
    doubt: () => {
      scans = Scans.doubt(scans);
    },
  };
}
