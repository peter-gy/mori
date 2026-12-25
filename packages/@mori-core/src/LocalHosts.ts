/**
 * Reaches the hosts that published a discovery record on this machine, and keeps their
 * tokens to itself.
 *
 * A record names a host's address and token, and another program can take over the port of
 * a host that stopped. A {@link LocalHost} therefore has no token. It has a `fetch` that
 * looks at the records before each request, also the ones a stream sends to connect again,
 * and adds the token only while a record of a running process claims the address with it.
 * Any other request is answered here with a {@link Refusal} and never leaves the process.
 * Only the records that claim the requested address take part, so a request neither waits
 * for the other hosts of the machine nor fails because of them.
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
import * as NodePath from "node:path";
import { Schema } from "effect";
import * as Discovery from "./Discovery.ts";
import type * as Protocol from "./Protocol.ts";
import * as Processes from "./internal/processes.ts";
import * as Records from "./internal/records.ts";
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
  /** Every host whose process runs. */
  readonly list: () => Promise<ReadonlyArray<LocalHost>>;
  /** The host with an id, while it stands. */
  readonly resolve: (id: string) => Promise<LocalHost>;
  /** The first host `matches` accepts that stands. */
  readonly find: (matches: (host: LocalHost) => boolean) => Promise<LocalHost>;
}

/**
 * How long a check of a process's start time holds, in milliseconds. In between, a process
 * id that runs is taken for the process that had it.
 */
const lifetime = 1000;

/** How many checks one request waits for while new records claim its address. */
const checks = 3;

/** A record as this module holds it. */
interface Known {
  readonly process: Processes.Identity;
  readonly token: string;
  readonly host: LocalHost;
}

const normalize = (url: string) => new URL(url).href.replace(/\/+$/, "");

/** Rejects with why the records did not read. */
const attempt = async <A>(work: () => Promise<A>): Promise<A> => {
  try {
    return await work();
  } catch (error) {
    throw isRefusal(error)
      ? error
      : new LookupFailed({
          message: `Could not look for hosts on this machine, because its discovery records did not read: ${error instanceof Error ? error.message : String(error)}`,
          cause: error,
        });
  }
};

/** Names a process across the records that a host writes. */
const keyOf = ({ pid, started_at }: Processes.Identity) => `${pid} ${started_at}`;

/** Finds the local hosts by the records in one state directory. */
export function make(options: Options = {}): Interface {
  const directory = NodePath.join(options.stateDir ?? Discovery.stateDir(), "hosts-v1");
  /** The record in each file, or undefined for a file without one. */
  let known: ReadonlyMap<string, Known | undefined> = new Map();
  /** When the process of each record was last checked, and whether it was the one. */
  const checked = new Map<string, { readonly at: number; readonly runs: boolean }>();
  const checking = new Map<string, Promise<void>>();

  /** The records in the directory now. Only files it has not seen are read. */
  const listing = async () => {
    const files = await Records.list(directory);
    const before = known;
    const now = new Map(
      await Promise.all(
        [...files].map(
          async ([file, path]) =>
            [
              file,
              before.has(file) ? before.get(file) : hold(await Records.read(path)),
            ] as const,
        ),
      ),
    );
    known = now;

    return [...now.values()].filter((record) => record !== undefined);
  };

  const hold = (record: Protocol.HostRecord | undefined): Known | undefined => {
    if (record === undefined) {
      return undefined;
    }
    const { name, token, process } = record;
    const url = normalize(record.url);
    const id = NodeCrypto.createHash("sha256")
      .update(`${url}:${process.pid}:${process.started_at}`)
      .digest("hex")
      .slice(0, 16);

    return {
      process,
      token,
      host: { id, name, url, pid: process.pid, fetch: reach(url, token) },
    };
  };

  /** What is known of a record's process now, without waiting. */
  const stateOf = ({ process }: Known): Standing.Claim["process"] => {
    if (Processes.has(process.pid) !== "yes") {
      return "gone";
    }
    const last = checked.get(keyOf(process));

    if (last === undefined || Date.now() - last.at >= lifetime) {
      return "unknown";
    }

    return last.runs ? "runs" : "gone";
  };

  /** Checks the start times of the processes of `records`, in one call of `ps`. */
  const check = async (records: ReadonlyArray<Known>) => {
    const asked = new Map(records.map(({ process }) => [keyOf(process), process]));
    const unasked = [...asked].filter(([key]) => !checking.has(key));

    if (unasked.length > 0) {
      const work = Processes.starts(unasked.map(([, { pid }]) => pid))
        .then((starts) => {
          // Counted from the answer, so that a slow `ps` does not outlive its own check.
          const at = Date.now();

          for (const [key, { at: before }] of checked) {
            if (at - before >= lifetime) {
              checked.delete(key);
            }
          }
          for (const [key, process] of unasked) {
            const runs = Processes.matches(process, starts.get(process.pid));
            checked.set(key, { at, runs });
          }
        })
        .finally(() => {
          for (const [key] of unasked) {
            checking.delete(key);
          }
        });

      for (const [key] of unasked) {
        checking.set(key, work);
      }
    }
    await Promise.all([...asked.keys()].map((key) => checking.get(key)));
  };

  /** The first host `matches` accepts that stands now, by the records of its address. */
  const standing = (matches: (record: Known) => boolean): Promise<LocalHost> =>
    attempt(async () => {
      for (let turn = 0; ; turn++) {
        // From here to the verdict nothing waits, so a record that is gone, and one that
        // appeared while a process was checked, count.
        const records = await listing();
        const own = records.find(
          (record) => matches(record) && stateOf(record) !== "gone",
        );

        if (own === undefined) {
          throw new HostUnavailable({ message: "This host is no longer available." });
        }
        const rivals = records.filter(({ host }) => host.url === own.host.url);
        const verdict = Standing.judge(
          rivals.map((record) => ({ mine: record === own, process: stateOf(record) })),
        );

        switch (verdict) {
          case "stands":
            return own.host;
          case "gone":
            throw new HostUnavailable({ message: "This host is no longer available." });
          case "contested":
            throw new HostAmbiguous({
              message: `More than one discovery record claims ${own.host.url}, so mori sends it no token. Stop the hosts there and start one again.`,
            });
          case "unknown":
            if (turn >= checks) {
              throw new LookupFailed({
                message: `New discovery records keep claiming ${own.host.url}.`,
                cause: undefined,
              });
            }
            await check(rivals.filter((record) => stateOf(record) === "unknown"));
        }
      }
    });

  const reach = (url: string, token: string): typeof globalThis.fetch => {
    const send = bearer(token);

    return async (input, init) => {
      try {
        await standing((record) => record.host.url === url && record.token === token);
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
    list: () =>
      attempt(async () => {
        const records = (await listing()).filter(
          (record) => stateOf(record) !== "gone",
        );
        await check(records.filter((record) => stateOf(record) === "unknown"));

        // A check that held as the look began can run out while the others are made. Its
        // process still runs, and leaving it out would end the work of whoever uses it.
        return records
          .filter((record) => stateOf(record) !== "gone")
          .map(({ host }) => host);
      }),
    resolve: (id) => standing(({ host }) => host.id === id),
    find: (matches) => standing(({ host }) => matches(host)),
  };
}
