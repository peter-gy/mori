/**
 * The hosts an agent works with, and the notebook streams it attaches to.
 *
 * {@link Service} follows each host's catalog, names each host with a stable id, and
 * opens notebook streams, so people looking at the same notebook see the agent beside
 * them. {@link make} takes how hosts are found: `Local.hosts` finds them the way
 * `mori hosts` and `marimo pair` do, through the private discovery records of hosts
 * running on this machine, and `Browser.hosts` through the gateway that serves the
 * page. No tool sees a token: a host has a `fetch` that adds it, and for a host found on
 * this machine that `fetch` checks the host's record before each request.
 *
 * @module
 */
import type { Client } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";
import type { NotebookOutput } from "@mori/protocol/Schemas";
import { Cause, Context, Effect, Fiber, FiberMap, Option } from "effect";
import type { Scope } from "effect";
import * as Failure from "./Failure.ts";
import * as Names from "./internal/names.ts";

/** One host's catalog, followed while the service lives. */
export interface Host {
  /**
   * The id tools name the host by, which it keeps while it runs: the name it published, or
   * the name and its port when another host ran under that name first.
   */
  readonly id: string;
  /** The program that published the host, such as `mori-sql` or `marimo`. */
  readonly name: string;
  readonly url: string;
  /**
   * Names the serving process, so a host that came back at the same address has another.
   */
  readonly process: string;
  /** Sends a request to the host's API, with the credentials whoever found it holds. */
  readonly fetch: typeof globalThis.fetch;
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
   * current state. The stream stays open at least as long as the scope, so another call
   * that opens another notebook leaves it alone.
   */
  readonly open: (target: {
    readonly host: string;
    readonly notebook: string;
  }) => Effect.Effect<Opened, Failure.Failure, Scope.Scope>;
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
  /** Work only with these hosts, by id or by the name they published. Defaults to all. */
  readonly only?: ReadonlyArray<string> | undefined;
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

/** A notebook stream, with the process it was opened on and the calls that use it. */
interface Stream {
  readonly url: string;
  readonly process: string;
  readonly session: Session.NotebookSession;
  users: number;
}

/** A host as a finder lists it, with how to connect to it. */
export interface Found {
  /** The id the finder gives the host, as a gateway does. Without one the service does. */
  readonly id?: string | undefined;
  readonly name: string;
  readonly url: string;
  /** Names the serving process. See {@link Host.process}. */
  readonly process: string;
  readonly fetch: typeof globalThis.fetch;
  /** Whether the host's paths are on this machine's disk. See {@link Host.sharesDisk}. */
  readonly sharesDisk: boolean;
  /** A protocol client for the host that announces `attachment`. */
  readonly connect: (attachment: Session.Attachment) => Client;
}

type Known = Found & { readonly id: string };

const running = ({ name, url }: Pick<Found, "name" | "url">): Names.Running => ({
  name,
  url,
  port: URL.parse(url)?.port ?? "",
});

/** The host that `id` names, or its name and port, by which another process may know it. */
const hostNamed = (hosts: Iterable<Host>, id: string) => {
  const all = [...hosts];
  return (
    all.find((candidate) => candidate.id === id) ??
    all.find((candidate) => Names.addressed(running(candidate)) === id)
  );
};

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
  let listed: ReadonlyArray<Known> = [];
  /** Why the last look failed, so one that keeps failing is logged once. */
  let failing: string | null = null;
  const sessions = new Map<string, Stream>();
  /** The catalog read in flight for each host, which every look at it shares. */
  const reads = yield* FiberMap.make<string, Host | Unreachable, never>();

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const { session } of sessions.values()) {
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

  /** The ids of every host the last look found, by URL, also of those `only` leaves out. */
  let given: ReadonlyMap<string, string> = new Map();

  /** Names the hosts found now, so one that ran at the last look keeps its id. */
  const identified = (found: ReadonlyArray<Found>): ReadonlyArray<Known> => {
    const ids = Names.assign(found.map(running), given);
    const known = found.map((host, index): Known => ({
      ...host,
      id: host.id ?? ids[index] ?? host.name,
    }));
    given = new Map(known.map(({ url, id }) => [url, id]));
    const { only } = options;
    return only === undefined
      ? known
      : known.filter(({ id, name }) => only.includes(id) || only.includes(name));
  };

  /** Closes the notebook streams that `over` picks. */
  const closeStreams = (over: (key: string, stream: Stream) => boolean) => {
    for (const [key, stream] of sessions) {
      if (over(key, stream)) {
        stream.session.close();
        sessions.delete(key);
      }
    }
  };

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
  const read = (found: Known): Effect.Effect<Host | Unreachable> => {
    const last = connected.get(found.url);
    // Another process may serve at the same port by now.
    const known =
      last?.id === found.id && last.process === found.process ? last : undefined;
    const unreachable = (why: string): Unreachable => {
      forget(found.url, found.id);
      return { id: found.id, url: found.url, reason: why };
    };
    if (follow && known !== undefined) {
      return live(known.catalog).pipe(
        Effect.as<Host | Unreachable>(known),
        Effect.catch((error) => Effect.sync(() => unreachable(error))),
      );
    }
    return Effect.acquireUseRelease(
      Effect.sync((): Host => {
        const client = known?.client ?? found.connect(attachment);
        return {
          id: found.id,
          name: found.name,
          url: found.url,
          process: found.process,
          fetch: found.fetch,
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
          listed = identified(found);
          return null;
        },
        onFailure: (error) => error,
      }),
    );
    const why = failure === null ? null : failure.problem.detail;
    if (failure !== null && why !== failing) {
      yield* Effect.logWarning("mori.agent.discovery_failed", Cause.fail(failure));
    }
    failing = why;
    const named = listed;
    const urls = new Set(named.map((host) => host.url));
    for (const [url, host] of connected) {
      if (!urls.has(url)) {
        host.catalog.close();
        connected.delete(url);
      }
    }
    closeStreams((_key, { url }) => !urls.has(url));
    // A page shares six connections with its own streams, so it reads one at a time.
    const results = yield* Effect.forEach(
      named,
      (found) => {
        const key = `${found.url} ${found.id} ${found.process}`;
        return Effect.suspend(() =>
          Option.match(FiberMap.getUnsafe(reads, key), {
            onSome: Effect.succeed,
            onNone: () => FiberMap.run(reads, key, read(found)),
          }),
        ).pipe(Effect.flatMap(Fiber.join));
      },
      { concurrency: follow ? "unbounded" : 1 },
    );
    const live: Array<Host> = [];
    const unreachable: Array<Unreachable> = [];
    for (const result of results) {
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
      const known = hostNamed(connected.values(), id);
      if (known !== undefined) {
        return known;
      }
      const look = yield* hosts;
      const found = hostNamed(look.hosts, id);
      if (found === undefined) {
        const alike = look.hosts
          .filter(({ name }) => name === id)
          .map((host) => host.id);
        return yield* Effect.fail(
          look.failure ??
            (alike.length > 1
              ? Failure.local(
                  "Which host?",
                  `${alike.join(" and ")} run under the name ${id}.`,
                  "Call catalog and pass the id of the host you mean.",
                )
              : Failure.local(
                  "Unknown host",
                  alike.length === 0
                    ? `No host ${id} is running.`
                    : `No host ${id} is running. ${alike.join()} is another one of that name.`,
                  "Call catalog to list the hosts and their ids.",
                )),
        );
      }
      return found;
    });

  /** Closes the streams of a page that no call uses, except the one opened last. */
  const closeIdle = () => {
    if (!follow) {
      const latest = [...sessions.keys()].at(-1);
      closeStreams((key, { users }) => users === 0 && key !== latest);
    }
  };

  const open = (target: { readonly host: string; readonly notebook: string }) =>
    Effect.gen(function* () {
      let found = yield* host(target.host);
      if (follow) {
        // A catalog that is connecting again may still show the host that ran before.
        yield* Effect.mapError(live(found.catalog), (why) =>
          Failure.local(
            "The host did not answer",
            why,
            "Call catalog to list the hosts that run now.",
          ),
        );
      }
      let record = Session.notebookNamed(
        found.catalog.state.notebooks.values(),
        target.notebook,
      );
      // A snapshot may predate the notebook, so a miss reads the catalogs again.
      if (record === undefined && !follow) {
        yield* hosts;
        found = yield* host(target.host);
        record = Session.notebookNamed(
          found.catalog.state.notebooks.values(),
          target.notebook,
        );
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
      const { session: opened } = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const last = sessions.get(key);
          const stream: Stream =
            last !== undefined &&
            last.process === found.process &&
            last.session.state.status !== "closed"
              ? last
              : {
                  url: found.url,
                  process: found.process,
                  session: new Session.NotebookSession(
                    found.client.notebook(record.id),
                  ),
                  users: 0,
                };
          if (stream !== last) {
            last?.session.close();
          }
          // The stream opened last comes last, and a page keeps that one alone.
          sessions.delete(key);
          sessions.set(key, stream);
          stream.users += 1;
          closeIdle();
          return stream;
        }),
        (stream) =>
          Effect.sync(() => {
            stream.users -= 1;
            closeIdle();
          }),
      );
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
            : Session.notebookNamed(
                found.catalog.state.notebooks.values(),
                target.notebook,
              );
        if (found === undefined || record === undefined) {
          return;
        }
        const key = `${found.url} ${record.id}`;
        closeStreams((other) => other === key);
      }),
  });
});
