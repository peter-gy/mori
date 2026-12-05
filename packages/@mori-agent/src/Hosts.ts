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
import { Context, Effect } from "effect";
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
  readonly client: Client;
  readonly catalog: Session.HostSession;
}

/** A notebook a tool works on, with its live stream. */
export interface Opened {
  readonly host: Host;
  readonly record: NotebookOutput;
  readonly session: Session.NotebookSession;
}

/** A host that was found but could not be read. */
export interface Unreachable {
  readonly id: string;
  readonly url: string;
  readonly reason: string;
}

/** The connected hosts. */
export interface Interface {
  /** The attachment identity the agent's streams and request keys carry. */
  readonly identity: string;
  /** The name people see on the agent's attachment and messages. */
  readonly name: string;
  /** The hosts that answer, after looking for new ones, each with a live catalog. */
  readonly hosts: Effect.Effect<{
    readonly hosts: ReadonlyArray<Host>;
    readonly unreachable: ReadonlyArray<Unreachable>;
  }>;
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
  /** A new idempotency key that names this agent. */
  readonly key: () => string;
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
  /** A protocol client for the host that announces `attachment`. */
  readonly connect: (attachment: Session.Attachment) => Client;
}

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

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
 * Builds the service over the hosts `find` lists each time the agent looks. Closing
 * the scope closes every stream it opened.
 */
export const make = Effect.fnUntraced(function* (
  options: Options,
  find: Effect.Effect<ReadonlyArray<Found>>,
) {
  const identity =
    options.identity ?? `agent-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  const timeout = options.timeout ?? 10_000;
  const follow = options.follow ?? true;
  const attachment = { kind: "agent", name: options.name, identity };
  const connected = new Map<string, Host>();
  const sessions = new Map<string, Session.NotebookSession>();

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

  const hosts = Effect.gen(function* () {
    const named = yield* find;
    const urls = new Set(named.map((host) => host.url));
    for (const [url, host] of connected) {
      if (!urls.has(url)) {
        host.catalog.close();
        connected.delete(url);
      }
    }
    const unreachable: Array<Unreachable> = [];
    const live: Array<Host> = [];
    for (const found of named) {
      let host = connected.get(found.url);
      if (host === undefined || host.id !== found.id || !follow) {
        host?.catalog.close();
        const client =
          host !== undefined && host.id === found.id
            ? host.client
            : found.connect(attachment);
        host = {
          id: found.id,
          name: found.name,
          url: found.url,
          token: found.token,
          client,
          catalog: new Session.HostSession(client),
        };
        connected.set(found.url, host);
      }
      const current = host;
      const ready = yield* Effect.promise(() =>
        current.catalog
          .waitFor((state) => state.phase === "live", timeout)
          .then(
            () => null,
            (error: unknown) => reason(error),
          ),
      );
      if (ready === null) {
        if (!follow) {
          current.catalog.close();
        }
        live.push(current);
      } else {
        current.catalog.close();
        connected.delete(found.url);
        unreachable.push({ id: found.id, url: found.url, reason: ready });
      }
    }
    return { hosts: live, unreachable };
  });

  const host = (id: string) =>
    Effect.gen(function* () {
      const listed =
        [...connected.values()].find((candidate) => candidate.id === id) ??
        (yield* hosts).hosts.find((candidate) => candidate.id === id);
      if (listed === undefined) {
        return yield* Effect.fail(
          Failure.local(
            "Unknown host",
            `No host ${id} is running.`,
            "Call catalog_read to list the hosts and their ids.",
          ),
        );
      }
      return listed;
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
            "Call catalog_read to list each host's notebooks with their ids and paths.",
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
            "Call catalog_read to check the host is still running, then retry.",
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
    key: () => `${identity}:${globalThis.crypto.randomUUID()}`,
  });
});
