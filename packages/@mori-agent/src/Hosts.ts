/**
 * The hosts an agent works with, and the notebook streams it attaches to.
 *
 * {@link Service} follows each host's catalog, names each host with a stable id, and
 * opens notebook streams, so people looking at the same notebook see the agent beside
 * them. {@link make} takes how hosts are found: `Local.hosts` finds them the way
 * `mori hosts` and `marimo pair` do, through the private discovery records of hosts
 * running on this machine, and `Browser.hosts` through the gateway that serves the
 * page. Tokens stay inside the service and never reach a tool result.
 *
 * @module
 */
import type { Client } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";
import type { NotebookOutput } from "@mori/protocol/Schemas";
import { Context, Effect, Fiber, FiberMap, Option } from "effect";
import * as Failure from "./Failure.ts";

/** One host's catalog, followed while the service lives. */
export interface Host {
  /** The id tools name the host by: its discovery name, numbered when two share one. */
  readonly id: string;
  /** The program that published the host, such as `mori-sql` or `marimo`. */
  readonly name: string;
  readonly url: string;
  /**
   * The host's bearer token, which a renderer's gateway reaches the host with. Empty
   * when the host is reached through a gateway that holds it.
   */
  readonly token: string;
  /**
   * Whether the paths the host's catalog names are on this machine's disk, which a
   * host found through its private discovery record vouches for.
   */
  readonly sharesDisk: boolean;
  readonly client: Client;
  readonly catalog: Session.HostSession;
}

/** A notebook a tool works on, with its live stream. */
export interface Opened {
  readonly host: Host;
  readonly record: NotebookOutput;
  readonly session: Session.NotebookSession;
}

/**
 * An open notebook without its host's clients, as handlers get it: they reach the host
 * only through the operations their tool declares.
 */
export interface Watched {
  readonly host: Omit<Host, "client">;
  readonly record: NotebookOutput;
  readonly session: Omit<Session.NotebookSession, "client">;
}

/** A host that was found but could not be read. */
export interface Unreachable {
  readonly id: string;
  readonly url: string;
  readonly reason: string;
}

/** What a look for hosts found. */
export interface Look {
  /** The hosts that answer, each with a live catalog. */
  readonly hosts: ReadonlyArray<Host>;
  readonly unreachable: ReadonlyArray<Unreachable>;
  /**
   * Why the look could not list the hosts running now, or null when it did. `hosts`
   * then holds the ones an earlier look found that still answer, and others may run.
   */
  readonly failure: Failure.Failure | null;
}

/** The connected hosts. */
export interface Interface {
  /** The attachment identity the agent's streams carry. */
  readonly identity: string;
  /** The name people see on the agent's attachment and messages. */
  readonly name: string;
  /** Looks for hosts and reads each one's catalog. */
  readonly hosts: Effect.Effect<Look>;
  /**
   * The operations the hosts found by the last look advertise, without looking for new
   * ones. Look with {@link Interface.hosts} to bring it up to date.
   */
  readonly advertised: Effect.Effect<ReadonlySet<string>>;
  /** A host by id. */
  readonly host: (id: string) => Effect.Effect<Host, Failure.Failure>;
  /**
   * Opens a notebook by id, path, or name and waits until its stream shows the
   * current state.
   */
  readonly open: (target: {
    readonly host: string;
    readonly notebook: string;
  }) => Effect.Effect<Opened, Failure.Failure>;
  /**
   * Closes the agent's stream of a notebook, as a page does when the person leaves
   * the notebook. The next tool call on it opens the stream again.
   */
  readonly close: (target: {
    readonly host: string;
    readonly notebook: string;
  }) => Effect.Effect<void>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/agent/Hosts",
) {}

/** How the agent introduces itself. */
export interface Options {
  /** The name people see on the agent's attachment. */
  readonly name: string;
  /** Groups the agent's streams. Defaults to a fresh id. */
  readonly identity?: string | undefined;
  /** How long to wait for a catalog or notebook to show its state. Defaults to 10 s. */
  readonly timeout?: number | undefined;
  /**
   * Whether each host's catalog stream stays open while the service lives. Defaults
   * to true. Without it, every look reads each catalog's snapshot and closes its
   * stream, and opening a notebook closes the stream of the one opened before, as a
   * page must: a browser allows six connections to the gateway's origin, and the
   * page's own streams need most of them.
   */
  readonly follow?: boolean | undefined;
}

/** A host as a finder lists it, with how to connect to it. */
export interface Found {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly token: string;
  /** Whether the host's paths are on this machine's disk. See {@link Host.sharesDisk}. */
  readonly sharesDisk: boolean;
  /** A protocol client for the host that announces `attachment`. */
  readonly connect: (attachment: Session.Attachment) => Client;
}

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * `bytes` random bytes as hex. `crypto.randomUUID` exists only in a secure context,
 * and a page served over plain HTTP still builds the agent's services.
 */
const random = (bytes: number) =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** The notebook a reference names: an id, a project-relative path, or a name. */
export function resolve(
  notebooks: Iterable<NotebookOutput>,
  reference: string,
): NotebookOutput | undefined {
  const all = [...notebooks];
  const exact =
    all.find((notebook) => notebook.id === reference) ??
    all.find((notebook) => notebook.path === reference) ??
    all.find((notebook) => notebook.name === reference);
  if (exact !== undefined) {
    return exact;
  }
  const ending = all.filter(
    (notebook) =>
      notebook.path !== null &&
      (notebook.path.endsWith(`/${reference}`) ||
        notebook.path.split("/").at(-1) === reference),
  );
  return ending.length === 1 ? ending[0] : undefined;
}

/**
 * Builds the service over the hosts `find` lists each time the agent looks. A `find`
 * that fails says nothing about which hosts run, so the hosts it listed last stay
 * connected. Closing the scope closes every stream it opened.
 */
export const make = Effect.fnUntraced(function* (
  options: Options,
  find: Effect.Effect<ReadonlyArray<Found>, Failure.Failure>,
) {
  const identity = options.identity ?? `agent-${random(4)}`;
  const timeout = options.timeout ?? 10_000;
  const follow = options.follow ?? true;
  const attachment = { kind: "agent", name: options.name, identity };
  const connected = new Map<string, Host>();
  /** The hosts the last look that worked listed. */
  let listed: ReadonlyArray<Found> = [];
  const sessions = new Map<string, Session.NotebookSession>();
  /** The catalog read in flight for each host, which every look at it shares. */
  const reads = yield* FiberMap.make<string, Host | Unreachable, never>();

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const session of sessions.values()) {
        session.close();
      }
      for (const host of connected.values()) {
        host.catalog.close();
      }
    }),
  );

  /** Waits until `catalog` shows its state, or fails with why it did not. */
  const live = (catalog: Session.HostSession) =>
    Effect.tryPromise({
      try: () => catalog.waitFor((state) => state.phase === "live", timeout),
      catch: reason,
    });

  /** Closes and forgets the catalog of the host at `url` that `id` names. */
  const forget = (url: string, id: string) => {
    const known = connected.get(url);
    if (known?.id === id) {
      known.catalog.close();
      connected.delete(url);
    }
  };

  /**
   * Reads one host's catalog until it is live. A followed catalog stays open while it
   * answers, and a snapshot's stream closes as its read ends, however it ends.
   */
  const read = (found: Found): Effect.Effect<Host | Unreachable> => {
    const known = connected.get(found.url);
    const unreachable = (why: string): Unreachable => {
      forget(found.url, found.id);
      return { id: found.id, url: found.url, reason: why };
    };
    if (follow && known?.id === found.id) {
      return live(known.catalog).pipe(
        Effect.as<Host | Unreachable>(known),
        Effect.catch((error) => Effect.sync(() => unreachable(error))),
      );
    }
    return Effect.acquireUseRelease(
      Effect.sync((): Host => {
        const client =
          known?.id === found.id ? known.client : found.connect(attachment);
        return {
          id: found.id,
          name: found.name,
          url: found.url,
          token: found.token,
          sharesDisk: found.sharesDisk,
          client,
          catalog: new Session.HostSession(client),
        };
      }),
      (candidate) =>
        live(candidate.catalog).pipe(
          Effect.map((): Host | Unreachable => {
            connected.get(found.url)?.catalog.close();
            connected.set(found.url, candidate);
            return candidate;
          }),
          Effect.catch((error) => Effect.sync(() => unreachable(error))),
        ),
      (candidate, exit) =>
        Effect.sync(() => {
          if (
            !follow ||
            connected.get(found.url) !== candidate ||
            exit._tag !== "Success"
          ) {
            candidate.catalog.close();
          }
        }),
    );
  };

  const hosts = Effect.gen(function* () {
    const failure = yield* find.pipe(
      Effect.match({
        onSuccess: (found) => {
          listed = found;
          return null;
        },
        onFailure: (error) => error,
      }),
    );
    const named = listed;
    const urls = new Set(named.map((host) => host.url));
    for (const [url, host] of connected) {
      if (!urls.has(url)) {
        host.catalog.close();
        connected.delete(url);
      }
    }
    const unreachable: Array<Unreachable> = [];
    const live: Array<Host> = [];
    // One host at a time, since a page shares six connections with its own streams.
    for (const found of named) {
      const key = `${found.url} ${found.id}`;
      const fiber = yield* Effect.suspend(() =>
        Option.match(FiberMap.getUnsafe(reads, key), {
          onSome: Effect.succeed,
          onNone: () => FiberMap.run(reads, key, read(found)),
        }),
      );
      const result = yield* Fiber.join(fiber);
      if ("catalog" in result) {
        live.push(result);
      } else {
        unreachable.push(result);
      }
    }
    return { hosts: live, unreachable, failure } satisfies Look;
  });

  const host = (id: string) =>
    Effect.gen(function* () {
      const known = [...connected.values()].find((candidate) => candidate.id === id);
      if (known !== undefined) {
        return known;
      }
      const look = yield* hosts;
      const found = look.hosts.find((candidate) => candidate.id === id);
      if (found === undefined) {
        return yield* Effect.fail(
          look.failure ??
            Failure.local(
              "Unknown host",
              `No host ${id} is running.`,
              "Call catalog to list the hosts and their ids.",
            ),
        );
      }
      return found;
    });

  const open = (target: { readonly host: string; readonly notebook: string }) =>
    Effect.gen(function* () {
      let found = yield* host(target.host);
      let record = resolve(found.catalog.state.notebooks.values(), target.notebook);
      // A snapshot may predate the notebook, so a miss reads the catalogs again.
      if (record === undefined && !follow) {
        yield* hosts;
        found = yield* host(target.host);
        record = resolve(found.catalog.state.notebooks.values(), target.notebook);
      }
      if (record === undefined) {
        return yield* Effect.fail(
          Failure.local(
            "Unknown notebook",
            `Host ${found.id} has no notebook ${target.notebook}.`,
            "Call catalog to list each host's notebooks with their ids and paths.",
          ),
        );
      }
      const key = `${found.url} ${record.id}`;
      if (!follow) {
        for (const [other, stream] of sessions) {
          if (other !== key) {
            stream.close();
            sessions.delete(other);
          }
        }
      }
      let session = sessions.get(key);
      if (session === undefined || session.state.status === "closed") {
        session = new Session.NotebookSession(found.client.notebook(record.id));
        sessions.set(key, session);
      }
      const opened = session;
      yield* Effect.tryPromise({
        try: () =>
          opened.waitFor(
            (state) => state.status === "connected" && state.phase === "live",
            timeout,
          ),
        catch: (error) =>
          Failure.local(
            "The notebook stream did not open",
            reason(error),
            "Call catalog to check the host is still running, then retry.",
          ),
      });
      return { host: found, record, session: opened };
    });

  return Service.of({
    identity,
    name: options.name,
    hosts,
    advertised: Effect.sync(
      () =>
        new Set(
          [...connected.values()].flatMap(
            (entry) => entry.catalog.state.host?.operations ?? [],
          ),
        ),
    ),
    host,
    open,
    close: (target) =>
      Effect.sync(() => {
        const found = [...connected.values()].find(
          (candidate) => candidate.id === target.host,
        );
        const record =
          found === undefined
            ? undefined
            : resolve(found.catalog.state.notebooks.values(), target.notebook);
        if (found === undefined || record === undefined) {
          return;
        }
        const key = `${found.url} ${record.id}`;
        sessions.get(key)?.close();
        sessions.delete(key);
      }),
  });
});
