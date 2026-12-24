/**
 * Reaches the hosts that published a discovery record on this machine, and keeps their
 * tokens to itself.
 *
 * A record names a host's address and token, and another program can take over the port of
 * a host that stopped. A {@link LocalHost} therefore has no token. It has a `fetch` that
 * looks at the records before each request, also the ones a stream sends to connect again,
 * and adds the token only while a record of a running process claims the address with it.
 * Any other request is answered here with a {@link Refusal} and never leaves the process.
 *
 * This module is the only one that takes a token out of a record, so every session on a
 * local host follows the rule.
 *
 * A host that stops between the check and the connection can still lose its token, since
 * the host protocol gives a host no way to prove itself first.
 *
 * @example
 * ```ts
 * import * as LocalHosts from "@mori/core/LocalHosts";
 * import * as Session from "@mori/clients/Session";
 *
 * for (const host of await LocalHosts.make().list()) {
 *   const client = Session.connect({ url: host.url, fetch: host.fetch });
 * }
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { discoverHosts } from "@marimo-team/client/node";
import { Option, Predicate, Schema } from "effect";
import * as Discovery from "./Discovery.ts";
import * as Standing from "./internal/standing.ts";

/** A host that published a record, as one serving process. */
export interface LocalHost {
  /** Names the serving process, so a host that restarts has another id. */
  readonly id: string;
  /** The program that published the record, such as `mori-sql` or `marimo`. */
  readonly name: string;
  /** The API base URL. */
  readonly url: string;
  readonly pid: number;
  /**
   * Sends a request to the host with its token, while a record vouches for the address.
   * A host that restarted there with the same token is reached again.
   */
  readonly fetch: typeof globalThis.fetch;
}

/** The records could not be read. */
export class LookupFailed extends Schema.TaggedError<LookupFailed>()(
  "@mori/core/LookupFailed",
  { message: Schema.String, cause: Schema.Defect() },
) {}

/** No running host has the id or the address. */
export class HostUnavailable extends Schema.TaggedError<HostUnavailable>()(
  "@mori/core/HostUnavailable",
  { message: Schema.String },
) {}

/** Two running hosts claim the address. */
export class HostAmbiguous extends Schema.TaggedError<HostAmbiguous>()(
  "@mori/core/HostAmbiguous",
  { message: Schema.String },
) {}

/** Why no token was sent. */
export type Refusal = LookupFailed | HostUnavailable | HostAmbiguous;

export const isRefusal = Schema.is(
  Schema.Union([LookupFailed, HostUnavailable, HostAmbiguous]),
);

/** An HTTP answer to a request that was not sent. */
export interface Refused {
  readonly status: number;
  readonly body: { readonly code: string; readonly error: string };
}

/** The status and JSON body that answer a request to a host nobody vouches for. */
export function refused(error: Refusal): Refused {
  const { message } = error;

  switch (error._tag) {
    case "@mori/core/LookupFailed":
      return { status: 503, body: { code: "discovery-failed", error: message } };
    case "@mori/core/HostUnavailable":
      return { status: 404, body: { code: "host-unavailable", error: message } };
    case "@mori/core/HostAmbiguous":
      return { status: 409, body: { code: "host-ambiguous", error: message } };
  }
}

/** Sends requests with a token someone named together with the address. */
export const bearer =
  (token: string): typeof globalThis.fetch =>
  (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);

    return fetch(input, { ...init, headers, redirect: "error" });
  };

/** Where the records are. */
export interface Options {
  /** The marimo state directory. Defaults to {@link Discovery.stateDir}. */
  readonly stateDir?: string | undefined;
}

/** The local hosts. Every method rejects with a {@link Refusal}. */
export interface Interface {
  /** Every host whose process runs, by a new scan. */
  readonly list: () => Promise<ReadonlyArray<LocalHost>>;
  /** The host with an id, while it stands. */
  readonly resolve: (id: string) => Promise<LocalHost>;
  /** The first host `matches` accepts that stands. */
  readonly find: (matches: (host: LocalHost) => boolean) => Promise<LocalHost>;
}

/**
 * How long a scan's check of the processes' start times holds, in milliseconds. Between
 * scans, a process id that runs is taken for the process that had it.
 */
const lifetime = 1000;

/** How many scans one request waits for while new records keep appearing. */
const looks = 3;

interface Claim extends Standing.Claim {
  readonly token: string;
  readonly host: LocalHost;
}

const Record = Schema.fromJsonString(
  Schema.Struct({
    url: Schema.String,
    token: Schema.String,
    process: Schema.Struct({ pid: Schema.Number, started_at: Schema.String }),
  }),
);
const decodeRecord = Schema.decodeUnknownOption(Record);

const identity = ({ url, token, process: { pid, started_at } }: typeof Record.Type) =>
  JSON.stringify([url, token, pid, started_at]);

/** Whether a process of this user has the id. */
const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Answers undefined for a file that is gone, and passes any other failure on. */
const absent = (error: unknown): undefined => {
  if (!Predicate.hasProperty(error, "code") || error.code !== "ENOENT") {
    throw error;
  }
};

/**
 * `name` with what tells the file at `path` from another one of that name, or undefined
 * unless it belongs to this user alone. A record that others can read or write no longer
 * vouches for anything, as `discoverHosts` has it for a scan.
 */
const versionOf = async (path: string, name: string) => {
  const stat = await NodeFs.lstat(path).catch(absent);

  return stat !== undefined &&
    (stat.isFile() || stat.isDirectory()) &&
    stat.uid === process.getuid?.() &&
    (stat.mode & 0o077) === 0
    ? `${stat.ino} ${stat.mtimeMs} ${name}`
    : undefined;
};

/** The name in a file's version. */
const nameIn = (version: string) => version.split(" ").slice(2).join(" ");

const normalize = (url: string) => new URL(url).href.replace(/\/+$/, "");

/** Rejects with why the records did not read. */
const attempt = async <A>(work: () => Promise<A>): Promise<A> => {
  try {
    return await work();
  } catch (error) {
    throw isRefusal(error)
      ? error
      : new LookupFailed({
          message: `Could not look for hosts on this machine, because its discovery records did not scan: ${error instanceof Error ? error.message : String(error)}`,
          cause: error,
        });
  }
};

/** Finds the local hosts by the records in one state directory. */
export function make(options: Options = {}): Interface {
  const stateDir = options.stateDir ?? Discovery.stateDir();
  const directory = NodePath.join(stateDir, "hosts-v1");
  let latest: Standing.Scan<Claim> & { readonly at: number } = {
    at: Number.NEGATIVE_INFINITY,
    files: [],
    claims: [],
  };
  let scanning: Promise<typeof latest> | undefined;

  /** Each record's file now, as {@link versionOf} names it. */
  const listing = async () => {
    if ((await versionOf(directory, "")) === undefined) {
      return [];
    }
    const names = await NodeFs.readdir(directory).catch(absent);
    const versions = await Promise.all(
      (names ?? [])
        .filter((name) => name.endsWith(".json"))
        .map((name) => versionOf(NodePath.join(directory, name), name)),
    );

    return versions.filter((version) => version !== undefined);
  };

  const look = async () => {
    const at = Date.now();
    const files = await listing();
    const named = new Map<string, string>();

    for (const file of files) {
      const text = await NodeFs.readFile(
        NodePath.join(directory, nameIn(file)),
        "utf8",
      ).catch(() => "");
      const record = decodeRecord(text);

      if (Option.isSome(record)) {
        named.set(identity(record.value), file);
      }
    }
    const claims: Array<Claim> = [];

    for await (const record of discoverHosts({ stateDir })) {
      const file = named.get(identity(record));

      // One that appeared since the listing is for the next scan.
      if (file !== undefined) {
        const { name, token } = record;
        const { pid, started_at } = record.process;
        const url = normalize(record.url);
        const id = NodeCrypto.createHash("sha256")
          .update(`${url}:${pid}:${started_at}`)
          .digest("hex")
          .slice(0, 16);
        const host = { id, name, url, pid, fetch: reach(url, token) };
        claims.push({ file, url, pid, token, host });
      }
    }

    return (latest = { at, files, claims });
  };

  const scan = () =>
    (scanning ??= look().finally(() => {
      scanning = undefined;
    }));

  /** The first host `matches` accepts whose record and process stand now. */
  const standing = (matches: (claim: Claim) => boolean): Promise<LocalHost> =>
    attempt(async () => {
      let found = Date.now() - latest.at < lifetime ? latest : await scan();

      for (let turn = 1; turn <= looks; turn++) {
        const listed = await listing();
        const verdicts = found.claims
          .filter(matches)
          .map((claim) => ({ claim, is: Standing.judge(found, claim, listed, runs) }));
        const stands = verdicts.find(({ is }) => is === "stands");

        if (stands !== undefined) {
          return stands.claim.host;
        }
        const contested = verdicts.find(({ is }) => is === "contested");

        if (contested !== undefined) {
          throw new HostAmbiguous({
            message: `More than one discovery record claims ${contested.claim.url}, so mori sends it no token. Stop the hosts there and start one again.`,
          });
        }
        if (listed.every((file) => found.files.includes(file))) {
          break;
        }
        found = await scan();
      }
      throw new HostUnavailable({ message: "This host is no longer available." });
    });

  const reach = (url: string, token: string): typeof globalThis.fetch => {
    const send = bearer(token);

    return async (input, init) => {
      try {
        await standing((claim) => claim.url === url && claim.token === token);
      } catch (error) {
        if (!isRefusal(error)) {
          throw error;
        }
        const { status, body } = refused(error);

        return Response.json(body, { status });
      }

      return send(input, init);
    };
  };

  return {
    list: () => attempt(async () => (await scan()).claims.map(({ host }) => host)),
    resolve: (id) => standing(({ host }) => host.id === id),
    find: (matches) => standing(({ host }) => matches(host)),
  };
}
