/**
 * The agent's services on this machine, which `mori mcp` and `mori agent` run with.
 *
 * {@link hosts} finds hosts through the private discovery records of hosts running
 * here, or takes one host's URL and token. {@link files} and {@link layouts} read and
 * write files on disk, {@link renders} draws with a renderer in this process, and
 * {@link reads} keeps what the agent read in a private file.
 *
 * @example
 * ```ts
 * import { Layer } from "effect";
 * import * as Handlers from "@mori/agent/Handlers";
 * import * as Local from "@mori/agent/Local";
 * import * as Reads from "@mori/agent/Reads";
 *
 * const tools = Handlers.layer.pipe(
 *   Layer.provideMerge(Local.layer({ name: "my-agent" })),
 *   Layer.provideMerge(Reads.memory),
 * );
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeFsPromises from "node:fs/promises";
import * as NodePath from "node:path";
import * as Session from "@mori/clients/Session";
import * as Gateway from "@mori/gateway/Gateway";
import * as LayoutFile from "@mori/core/LayoutFile";
import { discoverHosts } from "@marimo-team/client/node";
import * as Cache from "@mori/render/Cache";
import * as Chromium from "@mori/render/Chromium";
import * as Endpoint from "@mori/render/Endpoint";
import * as Raster from "@mori/render/Raster";
import * as Render from "@mori/render/Render";
import {
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Predicate,
  Result,
  Schema,
  Scope,
} from "effect";
import * as Failure from "./Failure.ts";
import * as Files from "./Files.ts";
import * as Hosts from "./Hosts.ts";
import * as Layouts from "./Layouts.ts";
import * as Reads from "./Reads.ts";
import * as Renders from "./Renders.ts";

/** How the agent reaches hosts on this machine and how it introduces itself. */
export interface Options extends Hosts.Options {
  /** One host's API URL, instead of local discovery. */
  readonly url?: string | undefined;
  readonly token?: string | undefined;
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

interface Discovered {
  readonly name: string;
  readonly url: string;
  readonly token: string;
}

/** The hosts running on this machine, or the one host `options.url` names. */
export const hosts = (options: Options) =>
  Layer.effect(
    Hosts.Service,
    Hosts.make(
      options,
      Effect.tryPromise({
        try: async (): Promise<ReadonlyArray<Hosts.Found>> => {
          const records: Array<Discovered> = [];
          if (options.url !== undefined) {
            records.push({
              name: "direct",
              url: apiUrl(options.url),
              token: options.token ?? "",
            });
          } else {
            for await (const record of discoverHosts()) {
              records.push({ name: record.name, url: record.url, token: record.token });
            }
          }
          return records
            .sort((a, b) => a.name.localeCompare(b.name) || a.url.localeCompare(b.url))
            .map((host) => ({
              ...host,
              // A URL can lead to another machine, whose paths mean nothing here.
              sharesDisk: options.url === undefined,
              connect: (attachment) =>
                Session.connect({ url: host.url, token: host.token, attachment }),
            }));
        },
        catch: (error) =>
          Failure.local(
            "Could not look for hosts",
            error instanceof Error ? error.message : String(error),
            options.url === undefined
              ? "Call catalog again. Hosts may be running that this answer leaves out."
              : "Pass the host's API URL or origin as --url.",
          ),
      }),
    ),
  );

const hasCode = (error: unknown, code: string) =>
  Predicate.hasProperty(error, "code") && error.code === code;

/**
 * Puts `bytes` at `path` in one step, so a write that fails leaves what was there. The
 * file a link at `path` leads to is the one replaced, and it keeps its mode.
 */
const install = async (path: string, bytes: Uint8Array, overwrite: boolean) => {
  const known = overwrite
    ? await NodeFsPromises.realpath(path).catch(() => undefined)
    : undefined;
  const target = known ?? path;
  const mode = known === undefined ? 0o666 : (await NodeFsPromises.stat(known)).mode;
  const suffix = `.${NodeCrypto.randomUUID()}.tmp`;
  const draft = `${target}${suffix}`;
  try {
    await NodeFsPromises.writeFile(draft, bytes, { flag: "wx", mode });
    if (overwrite) {
      await NodeFsPromises.rename(draft, target);
    } else {
      // A rename would replace a file that took the name since. A link does not, and
      // neither does the copy for a file system without links.
      await NodeFsPromises.link(draft, target).catch((error: unknown) => {
        if (hasCode(error, "EEXIST")) {
          throw error;
        }
        return NodeFsPromises.copyFile(draft, target, NodeFs.constants.COPYFILE_EXCL);
      });
    }
  } catch (error) {
    // The caller asked for the target, and has never heard of the file beside it.
    throw error instanceof Error
      ? Object.assign(error, { message: error.message.replaceAll(suffix, "") })
      : error;
  } finally {
    // Why the write failed says more than why its leftover could not be removed.
    await NodeFsPromises.rm(draft, { force: true }).catch(() => undefined);
  }
};

/** Files on this machine's disk. */
export const files = Layer.succeed(
  Files.Service,
  Files.Service.of({
    read: (path) =>
      Effect.tryPromise({
        try: async () => ({
          bytes: new Uint8Array(await NodeFsPromises.readFile(path)),
          name: NodePath.basename(path),
        }),
        catch: (error) =>
          Failure.local(
            "Could not read the file",
            String(error),
            "Pass the `path` of a file on this machine.",
          ),
      }),
    write: (given, bytes, { overwrite }) => {
      const path = NodePath.resolve(given);
      return Effect.tryPromise({
        try: async () => {
          await install(path, bytes, overwrite);
          return path;
        },
        catch: (error) =>
          hasCode(error, "EEXIST")
            ? Failure.local(
                "The file exists",
                `${path} is already there.`,
                "Pass another `path`, or `overwrite: true` to replace it.",
              )
            : Failure.local(
                "Could not write the file",
                String(error),
                "Pass a writable `path`.",
              ),
      });
    },
  }),
);

/** The project directory and path of a notebook whose layout file is on this disk. */
const located = (opened: Pick<Hosts.Watched, "host" | "record">) => {
  const root = opened.host.catalog.state.projects.get(opened.record.project_id)?.root;
  const { path } = opened.record;
  return !opened.host.sharesDisk || root === undefined || root === null || path === null
    ? null
    : { root, path };
};

const layoutFailure = (
  title: string,
  error:
    | LayoutFile.LayoutUnreadable
    | LayoutFile.LayoutStale
    | LayoutFile.LayoutUnwritable,
) =>
  Failure.local(
    title,
    error.message,
    error._tag === "@mori/core/LayoutUnreadable"
      ? "Tell the person which file it is. Nothing overwrites it, so they can repair it or move it away."
      : "Call notebook_read, then try again.",
  );

/** Layout files on this machine's disk, beside the notebooks. */
export const layouts = Layer.succeed(
  Layouts.Service,
  Layouts.Service.of({
    read: (opened) => {
      const at = located(opened);
      return at === null
        ? Effect.succeed(null)
        : LayoutFile.read(at.root, at.path).pipe(
            Effect.map(({ canvas }) => canvas),
            Effect.mapError((error) =>
              layoutFailure("The canvas could not be read", error),
            ),
          );
    },
    edit: (opened, change) => {
      const at = located(opened);
      if (at === null) {
        return Effect.fail(
          Layouts.nowhere(
            opened,
            opened.host.sharesDisk
              ? "The notebook has no file to keep a canvas beside."
              : "The host was named by its URL, so its files may be on another machine.",
          ),
        );
      }
      if (!opened.record.operations.includes("notebook.edit")) {
        return Effect.fail(
          Failure.local(
            "The canvas was not saved",
            "The notebook does not permit edits.",
            "Tell the person that the notebook is read-only.",
          ),
        );
      }
      let refused: Failure.Failure | undefined;
      return LayoutFile.edit(at.root, at.path, (canvas) => {
        const changed = change(canvas);
        refused = Result.isFailure(changed) ? changed.failure : undefined;
        return Result.getOrNull(changed);
      }).pipe(
        Effect.mapError((error) => layoutFailure("The canvas was not saved", error)),
        Effect.flatMap(({ canvas, path }) =>
          refused === undefined
            ? Effect.succeed({ canvas, stored: path })
            : Effect.fail(refused),
        ),
      );
    },
  }),
);

/**
 * Where the renderer finds the built web app, whose render page draws tables,
 * Markdown, HTML and layouts in Chromium. Without one, those render as html only.
 */
export const Web = Context.Reference<string | undefined>("@mori/agent/Local/Web", {
  defaultValue: () => undefined,
});

const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }));
const decodeSummary = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }));

/** The gateway this agent serves, with its session and the hosts registered so far. */
interface Served {
  readonly origin: string;
  readonly session: string;
  /** The gateway's id for each host by URL, with the token it was registered with. */
  readonly registered: Map<string, { readonly id: string; readonly token: string }>;
}

/** The canvas file of a notebook on a host this agent found, for a render to draw. */
const drawn = (host: Hosts.Watched["host"] | undefined, notebook: string) => {
  const record = host?.catalog.state.notebooks.get(notebook);
  const at =
    host === undefined || record === undefined ? null : located({ host, record });
  return at === null
    ? Effect.succeed(null)
    : Effect.map(LayoutFile.read(at.root, at.path), ({ canvas }) => canvas);
};

const post = (
  served: Served,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(`${served.origin}${path}`, {
        signal,
        method: "POST",
        headers: {
          authorization: `Bearer ${served.session}`,
          origin: served.origin,
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as unknown };
    },
    catch: Failure.unreachable,
  });

/**
 * The gateway's id for `host`, registering it on first use and again once it restarted
 * at the same address with another token.
 */
const registered = (gateway: Served, host: Hosts.Watched["host"]) =>
  Effect.gen(function* () {
    const known = gateway.registered.get(host.url);
    if (known?.token === host.token) {
      return known.id;
    }
    const answer = yield* post(gateway, "/api/hosts", {
      url: host.url,
      token: host.token,
      name: host.id,
    });
    const summary = decodeSummary(answer.body);
    if (answer.status !== 201 || summary._tag === "None") {
      return yield* Effect.fail(
        Failure.local(
          "The renderer could not reach the host",
          JSON.stringify(answer.body),
          "Call catalog to check the host is still running, then retry.",
        ),
      );
    }
    const { id } = summary.value;
    gateway.registered.set(host.url, { id, token: host.token });
    return id;
  });

/**
 * Serves an API-only gateway on a loopback port, started on the first render and
 * closed with the agent, which registers each host the agent works with. The renderer
 * and its browser live in this process, so `mori mcp` keeps them warm between calls.
 */
const makeRenders = Effect.gen(function* () {
  const scope = yield* Scope.Scope;
  const handler = yield* Endpoint.make;
  /** The hosts rendered on, by URL, which know where their notebooks' files are. */
  const hosts = new Map<string, Hosts.Watched["host"]>();

  const start = Effect.gen(function* () {
    const gateway = yield* Gateway.serve({
      web: null,
      port: 0,
      discover: false,
      // This gateway knows the agent's hosts only by URL, so the agent reads the files.
      render: (host, body, attachment, signal) =>
        handler(
          {
            ...host,
            layout: (notebook, stopped) =>
              Effect.runPromise(drawn(hosts.get(host.url), notebook), {
                signal: stopped,
              }),
          },
          body,
          attachment,
          signal,
        ),
    }).pipe(Scope.provide(scope));
    const session = yield* Effect.tryPromise({
      try: async () => {
        const response = await fetch(`${gateway.origin}/api/session`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${gateway.launchKey}`,
            origin: gateway.origin,
          },
        });
        return decodeSession(await response.json()).token;
      },
      catch: Failure.unreachable,
    });
    return { origin: gateway.origin, session, registered: new Map() } satisfies Served;
  });
  // A gateway that did not start is started again by the next render.
  const served = yield* Effect.cachedWithTTL(
    Effect.mapError(start, (error) =>
      "problem" in error
        ? error
        : Failure.local("The renderer did not start", error.message, "Try again."),
    ),
    (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
  );

  return Renders.Service.of({
    render: (host, request, attachment) =>
      Effect.gen(function* () {
        const gateway = yield* served;
        hosts.set(host.url, host);
        const id = yield* registered(gateway, host);
        const answer = yield* post(
          gateway,
          `/api/hosts/${id}/render`,
          request,
          Renders.announce(attachment),
        );
        const outcome = Renders.answered(answer.status, answer.body);
        return "reply" in outcome ? outcome.reply : yield* Effect.fail(outcome.failure);
      }),
  });
});

/** Renders with resvg and, given the {@link Web} build, a headless Chromium. */
export const renders: Layer.Layer<Renders.Service> = Layer.unwrap(
  Effect.map(Web, (web) =>
    Layer.effect(Renders.Service, makeRenders).pipe(
      Layer.provide(Render.layer),
      // Every `mori agent` call shares the pictures earlier calls kept on disk.
      Layer.provide(Cache.layerDisk),
      Layer.provide(
        web === undefined
          ? Raster.layerSvg
          : Chromium.layer({
              web,
              onInstall: (directory) =>
                process.stderr.write(
                  `mori: installing Chromium's headless shell into ${directory} to render this output. This happens once.\n`,
                ),
            }),
      ),
    ),
  ),
);

/** What one revision of the reads file holds, with the changes that led to it. */
const Revision = Schema.Struct({
  reads: Reads.Stored,
  /** The latest changes in it, newest last, by the id of each. */
  changes: Schema.Array(Schema.String),
});
const decodeRevision = Schema.decodeUnknownSync(Schema.fromJsonString(Revision));
const noRevision: typeof Revision.Type = { reads: Reads.nothing, changes: [] };

/** The newest revision's number and text, or 0 and nothing before the first change. */
interface Written {
  readonly at: number;
  readonly text: string | undefined;
}

/** How many changes a revision names. A call looks for its own among them. */
const remembered = 64;

/** How old a draft is before it belongs to a process that died, in milliseconds. */
const abandoned = 60_000;

/**
 * The revisions of one agent's reads beside `path`, as `<path>.1`, `<path>.2` and so on.
 *
 * A change links the next number, which fails when another call took it, and then starts
 * again from what that call wrote. There is no lock, so a call that is killed leaves
 * nothing for others to wait for. The newest revision counts and is never removed.
 */
const revisions = (path: string) => {
  const folder = NodePath.dirname(path);
  const prefix = `${NodePath.basename(path)}.`;
  const names = () => {
    try {
      return NodeFs.readdirSync(folder).filter((name) => name.startsWith(prefix));
    } catch (error) {
      if (hasCode(error, "ENOENT")) {
        return [];
      }
      throw error;
    }
  };
  const numbers = () =>
    names().flatMap((name) => {
      const digits = name.slice(prefix.length);
      return /^\d+$/.test(digits) ? [Number(digits)] : [];
    });
  const newest = () => Math.max(0, ...numbers());
  const latest = (): Written => {
    for (;;) {
      const at = newest();
      if (at === 0) {
        return { at, text: undefined };
      }
      try {
        return { at, text: NodeFs.readFileSync(`${path}.${at}`, "utf8") };
      } catch (error) {
        // Two calls went past it since, and the second one removed it.
        if (!hasCode(error, "ENOENT")) {
          throw error;
        }
      }
    }
  };
  const load = () => {
    const { text } = latest();
    return text === undefined ? noRevision : decodeRevision(text);
  };
  /** What to change: the newest revision, or nothing for one that does not read. */
  const replaceable = () => {
    const { at, text } = latest();
    try {
      return { at, held: text === undefined ? noRevision : decodeRevision(text) };
    } catch {
      return { at, held: noRevision };
    }
  };
  /** Puts `text` at revision `at`, and answers whether that number was free. */
  const put = (at: number, text: string) => {
    const draft = `${path}.${NodeCrypto.randomUUID()}.tmp`;
    const target = `${path}.${at}`;
    try {
      NodeFs.writeFileSync(draft, text, { mode: 0o600 });
      NodeFs.linkSync(draft, target);
      return true;
    } catch (error) {
      if (hasCode(error, "EEXIST")) {
        return false;
      }
      throw error;
    } finally {
      NodeFs.rmSync(draft, { force: true });
    }
  };
  /** Removes the revisions before `at`, and the drafts of processes that died. */
  const clean = (at: number) => {
    for (const number of numbers()) {
      if (number < at) {
        NodeFs.rmSync(`${path}.${number}`, { force: true });
      }
    }
    for (const name of names().filter((each) => each.endsWith(".tmp"))) {
      const draft = NodePath.join(folder, name);
      const age = NodeFs.statSync(draft, { throwIfNoEntry: false })?.mtimeMs;
      if (age !== undefined && Date.now() - age > abandoned) {
        NodeFs.rmSync(draft, { force: true });
      }
    }
  };
  const change = (step: (reads: Reads.Stored) => Reads.Stored) => {
    NodeFs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const own = NodeCrypto.randomUUID();
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (;;) {
      const { at, held } = replaceable();
      if (held.changes.includes(own)) {
        return;
      }
      const text = JSON.stringify({
        reads: step(held.reads),
        changes: [...held.changes, own].slice(-remembered),
      });
      if (put(at + 1, text)) {
        // A slow call can take a number that others used and removed. Newer revisions
        // then say whether they came after this one.
        if (newest() === at + 1) {
          clean(at + 1);
          return;
        }
      } else {
        Atomics.wait(pause, 0, 0, 1 + Math.random() * 3);
      }
    }
  };
  return { load, change };
};

/**
 * Reads kept in private files, so one agent's separate `mori agent` calls share them,
 * also when they run side by side or are killed half way.
 *
 * They hold etags, digests and guide section keys, never notebook content, and are
 * written with mode `0600`.
 */
export const reads = (path: string) =>
  Layer.sync(Reads.Service, () => {
    const file = revisions(path);
    return Reads.make({
      load: () => file.load().reads,
      change: file.change,
      explain: (error) =>
        `mori cannot record what you read in ${path}: ${String(error)}. Make that folder writable, or set XDG_STATE_HOME to one that is. Then read again and retry.`,
    });
  });

/** Hosts, files, layouts and renders on this machine. */
export const layer = (options: Options) =>
  Layer.mergeAll(files, layouts, renders).pipe(Layer.provideMerge(hosts(options)));
