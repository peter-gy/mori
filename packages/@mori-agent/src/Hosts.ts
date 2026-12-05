/**
 * The hosts an agent works with, and the notebook streams it attaches to.
 *
 * {@link Service} finds hosts the way `mori hosts` and `marimo pair` do, through the
 * private discovery records of hosts running on this machine, or takes one host's URL
 * and token. It follows each host's catalog, names each host with a stable id, and
 * opens notebook streams as an `agent` attachment, so people looking at the same
 * notebook see the agent beside them. Tokens stay inside the service and never reach a
 * tool result.
 *
 * @module
 */
import * as Crypto from "node:crypto";
import type { Client } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";
import { discoverHosts } from "@mori/protocol/Discovery";
import type { NotebookOutput } from "@mori/protocol/Schemas";
import { Context, Effect, Layer } from "effect";
import * as Failure from "./Failure.ts";

/** One host's catalog, followed while the service lives. */
export interface Host {
  /** The id tools name the host by: its discovery name, numbered when two share one. */
  readonly id: string;
  /** The program that published the host, such as `mori-sql` or `marimo`. */
  readonly name: string;
  readonly url: string;
  /** The host's bearer token, which the renderer's gateway reaches the host with. */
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

/** How the agent reaches hosts and how it introduces itself. */
export interface Options {
  /** One host's API URL, instead of local discovery. */
  readonly url?: string | undefined;
  readonly token?: string | undefined;
  /** Work only with these host ids. Defaults to every host found. */
  readonly only?: ReadonlyArray<string> | undefined;
  /** The name people see on the agent's attachment. */
  readonly name: string;
  /** Groups the agent's streams. Defaults to a fresh id. */
  readonly identity?: string | undefined;
  /** How long to wait for a catalog or notebook to show its state. Defaults to 10 s. */
  readonly timeout?: number | undefined;
}

interface Found {
  readonly name: string;
  readonly url: string;
  readonly token: string;
}

const apiPath = "/api/marimo/v1";

/** A host's API URL, completing a bare origin. */
export const apiUrl = (url: string) => {
  const parsed = new URL(url);
  if (parsed.pathname === "/" || parsed.pathname === "") {
    parsed.pathname = apiPath;
  }
  return parsed.toString().replace(/\/$/, "");
};

/** Ids by discovery name, numbered in URL order when names repeat. */
const name = (found: ReadonlyArray<Found>) => {
  const sorted = [...found].sort(
    (a, b) => a.name.localeCompare(b.name) || a.url.localeCompare(b.url),
  );
  const seen = new Map<string, number>();
  return sorted.map((host) => {
    const count = (seen.get(host.name) ?? 0) + 1;
    seen.set(host.name, count);
    return { ...host, id: count === 1 ? host.name : `${host.name}-${count}` };
  });
};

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

/** Builds the service. Closing the scope closes every stream it opened. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const identity = options.identity ?? `agent-${Crypto.randomUUID().slice(0, 8)}`;
  const timeout = options.timeout ?? 10_000;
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

  const find = Effect.promise(async (): Promise<ReadonlyArray<Found>> => {
    if (options.url !== undefined) {
      return [{ name: "direct", url: apiUrl(options.url), token: options.token ?? "" }];
    }
    const found: Array<Found> = [];
    for await (const record of discoverHosts()) {
      found.push({ name: record.name, url: record.url, token: record.token });
    }
    return found;
  });

  const hosts = Effect.gen(function* () {
    const named = name(yield* find).filter(
      (host) => options.only === undefined || options.only.includes(host.id),
    );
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
      if (host === undefined || host.id !== found.id) {
        host?.catalog.close();
        const client = Session.connect({
          url: found.url,
          token: found.token,
          attachment,
        });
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
      const found = yield* host(target.host);
      const record = resolve(found.catalog.state.notebooks.values(), target.notebook);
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
    key: () => `${identity}:${Crypto.randomUUID()}`,
  });
});

/** Provides {@link Service} for the layer's lifetime. */
export const layer = (options: Options) => Layer.effect(Service, make(options));
