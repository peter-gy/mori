/**
 * Resolves granted source paths, shares a stream for each attached notebook, and takes
 * samples of the values a link reads with `mori.value.read`.
 *
 * A composite host's own composite notebooks are always sources of each other, since
 * every client of the host already reads both.
 *
 * @module
 */
import * as Path from "node:path";
import * as Crypto from "node:crypto";
import * as Freshness from "@mori/clients/Freshness";
import * as Graph from "@mori/clients/Graph";
import * as Session from "@mori/clients/Session";
import { Schemas } from "@mori/core/Protocol";
import type * as Protocol from "@mori/core/Protocol";
import type { VariableOutput } from "@mori/protocol/Schemas";
import * as Value from "@mori/core/Value";
import { Effect } from "effect";
import type * as Spool from "./Spool.ts";

/** Explicit authority to sample named notebooks on one source host. Paths are absolute. */
export interface Grant {
  readonly name: string;
  /** A native SQL or JavaScript host, or a composite host. */
  readonly engine: "sql" | "js" | "compose";
  readonly url: URL | string;
  readonly token: string;
  readonly paths: ReadonlyArray<string>;
  readonly operations: ReadonlyArray<"mori.value.read">;
}

/** The host's own notebooks, reached in process, which every composite may link. */
export interface Own {
  readonly name: string;
  readonly url: string;
  readonly token: string;
  readonly fetch: typeof globalThis.fetch;
  /** The absolute directory whose composite documents the host serves. */
  readonly root: string;
}

type Source = Grant & {
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly covers: (path: string) => boolean;
};

export interface Binding {
  readonly grant: Grant;
  readonly notebook: {
    readonly id: Protocol.NotebookId;
    readonly name: string;
    readonly path: string;
  };
  /** The absolute path the link resolved, which names the source in ancestry. */
  readonly path: string;
  readonly session: Session.NotebookSession;
  readonly admitted: () => boolean;
  readonly close: () => void;
}

type Resolution =
  | { status: "resolved"; binding: Binding }
  | { status: "unresolved" | "ambiguous" | "disconnected"; message: string };

type Ancestor =
  Protocol.Composite["links"][string]["names"][string]["ancestry"][number];

/** Whether a grant may read a notebook that offers `operations`. */
const readable = (grant: Grant, operations: ReadonlyArray<string>) =>
  grant.operations.includes("mori.value.read") &&
  operations.includes("mori.value.read");

/** Keeps source discovery separate from the paths and operations a grant admits. */
export class Sources {
  readonly #hosts = new Map<Source, Session.HostSession>();
  readonly #notebooks = new Map<
    Source,
    Map<string, { session: Session.NotebookSession; users: number }>
  >();
  readonly #identity = crypto.randomUUID();
  readonly #sources: ReadonlyArray<Source>;
  #closed = false;
  readonly root: string;
  constructor(root: string, grants: ReadonlyArray<Grant>, own?: Own) {
    this.root = root;
    this.#sources = [
      ...grants.map((grant) => ({
        ...grant,
        covers: (path: string) => grant.paths.includes(path),
      })),
      ...(own === undefined
        ? []
        : [
            {
              name: own.name,
              engine: "compose" as const,
              url: own.url,
              token: own.token,
              paths: [],
              operations: ["mori.value.read" as const],
              fetch: own.fetch,
              covers: (path: string) =>
                path.startsWith(own.root + Path.sep) || path === own.root,
            },
          ]),
    ];
  }
  #catalog(source: Source) {
    let host = this.#hosts.get(source);
    if (!host) {
      const send = source.fetch ?? globalThis.fetch.bind(globalThis);
      host = new Session.HostSession(
        Session.connect({
          url: source.url,
          token: source.token,
          attachment: {
            kind: "composite",
            name: "mori composite",
            identity: this.#identity,
          },
          fetch: (url, init) => send(url, { ...init, redirect: "error" }),
        }),
      );
      this.#hosts.set(source, host);
    }
    return host;
  }
  async resolve(
    locator: string,
    wake: () => void,
    signal: AbortSignal,
  ): Promise<Resolution> {
    const qualifier = /^(sql|js|compose):/.exec(locator);
    const path = Path.resolve(this.root, locator.slice(qualifier?.[0].length ?? 0));
    const permits = (source: Source) =>
      this.#sources.includes(source) &&
      source.covers(path) &&
      (!qualifier || qualifier[1] === source.engine);
    const matches: Array<{
      source: Source;
      host: Session.HostSession;
      notebook: Binding["notebook"];
    }> = [];
    for (const source of this.#sources.filter(permits)) {
      const host = this.#catalog(source);
      await host.waitFor(
        (state) =>
          state.phase === "live" &&
          [...state.projects.values()].every(
            (project) => project.status !== "indexing",
          ),
      );
      signal.throwIfAborted();
      if (this.#closed || host.state.status !== "connected") {
        return { status: "disconnected", message: "Source catalog disconnected" };
      }
      for (const nb of host.state.notebooks.values()) {
        const root = host.state.projects.get(nb.project_id)?.root;
        if (
          root &&
          nb.path &&
          Path.resolve(root, nb.path) === path &&
          readable(source, nb.operations)
        ) {
          matches.push({
            source,
            host,
            notebook: {
              id: Schemas.NotebookId.make(nb.id),
              name: nb.name,
              path: nb.path,
            },
          });
        }
      }
    }
    const [match] = matches;
    if (!match) {
      return { status: "unresolved", message: "No grant admits a notebook at " + path };
    }
    if (matches.length !== 1) {
      return {
        status: "ambiguous",
        message: "Multiple granted notebooks serve " + path,
      };
    }
    const { source, host, notebook } = match;
    const watchers =
      this.#notebooks.get(source) ??
      new Map<string, { session: Session.NotebookSession; users: number }>();
    this.#notebooks.set(source, watchers);
    const watcher = watchers.get(notebook.id) ?? {
      session: host.notebook(notebook.id),
      users: 0,
    };
    watchers.set(notebook.id, watcher);
    watcher.users++;
    const detach = watcher.session.subscribe(wake);
    const unwatch = host.subscribe(wake);
    let closed = false;
    const close = () => {
      if (closed) {
        return;
      }
      closed = true;
      detach();
      unwatch();
      watcher.users--;
      if (watcher.users === 0) {
        watcher.session.close();
        watchers.delete(notebook.id);
      }
    };
    try {
      signal.addEventListener("abort", close, { once: true });
      await watcher.session.ready;
      signal.throwIfAborted();
      return {
        status: "resolved",
        binding: {
          grant: source,
          notebook,
          path,
          session: watcher.session,
          close,
          admitted: () => {
            const entry = host.state.notebooks.get(notebook.id);
            const root = entry && host.state.projects.get(entry.project_id)?.root;
            return (
              !closed &&
              !this.#closed &&
              host.state.status === "connected" &&
              permits(source) &&
              !!root &&
              !!entry?.path &&
              Path.resolve(root, entry.path) === path &&
              readable(source, entry.operations)
            );
          },
        },
      };
    } catch (error) {
      close();
      throw error;
    } finally {
      signal.removeEventListener("abort", close);
    }
  }
  close() {
    this.#closed = true;
    for (const group of this.#notebooks.values()) {
      for (const watcher of group.values()) {
        watcher.session.close();
      }
    }
    for (const host of this.#hosts.values()) {
      host.close();
    }
  }
}

/** The live binding under this grant, excluding variables retained by an ended runtime. */
export function variable(binding: Binding, name: string) {
  const s = binding.session.state;
  const runtime = s.runtime;
  if (
    !binding.admitted() ||
    s.status !== "connected" ||
    s.phase !== "live" ||
    !runtime ||
    runtime.state.status === "ended"
  ) {
    return undefined;
  }
  return [...s.variables.values()].find(
    (v) =>
      v.name === name && s.executions.get(v.execution_id)?.runtime_id === runtime.id,
  );
}

/** Where a sampled value comes from, as a link publishes it. */
export interface Provenance {
  /** The source cells the value derives from, across every composite hop. */
  readonly ancestry: ReadonlyArray<Ancestor>;
  /** How many links the value crossed, one for a terminal source. */
  readonly depth: number;
  /**
   * Whether the value is current where it was computed. A composite source's value is
   * outdated when a linked value it derives from is outdated in its own source.
   */
  readonly freshness: "current" | "outdated" | "unknown";
}

/**
 * The provenance of the value that source `cell` computed: the cell and its ancestors in
 * the source's graph, and, through each link cell among them, the provenance the source
 * published for that link.
 */
export function provenance(binding: Binding, cell: string | undefined): Provenance {
  if (cell === undefined) {
    return { ancestry: [], depth: 1, freshness: "unknown" };
  }
  const state = binding.session.state;
  const graph = Graph.build(
    Session.cells(state).map((item) => item.id),
    state.analysis,
  );
  const parents = new Map(graph.nodes.map((node) => [node.id, node.parents]));
  const closure = [cell];
  for (const id of closure) {
    for (const parent of parents.get(id) ?? []) {
      if (!closure.includes(parent)) {
        closure.push(parent);
      }
    }
  }
  const ancestry = new Map<string, Ancestor>(
    closure.map((id) => [
      JSON.stringify([binding.path, id]),
      { path: binding.path, cell: id },
    ]),
  );
  let depth = 1;
  let outdated = false;
  for (const id of closure) {
    for (const name of Object.values(state.composite?.links[id]?.names ?? {})) {
      depth = Math.max(depth, name.depth + 1);
      outdated ||= name.freshness === "outdated";
      for (const ancestor of name.ancestry) {
        ancestry.set(JSON.stringify([ancestor.path, ancestor.cell]), ancestor);
      }
    }
  }
  const own = Freshness.compute(state).get(cell)?.status;
  return {
    ancestry: [...ancestry.values()].sort(
      (a, b) => a.path.localeCompare(b.path) || a.cell.localeCompare(b.cell),
    ),
    depth,
    freshness:
      own === "outdated" || (own === "current" && outdated)
        ? "outdated"
        : own === "current"
          ? "current"
          : "unknown",
  };
}

/** A sample taken from a source and installed in the spool. */
export interface Sample {
  readonly blob: Spool.Blob;
  readonly capture: "sample" | "snapshot";
  readonly captured_at: Protocol.Timestamp;
  readonly source_revision: Protocol.Revision;
  readonly generation: string;
  readonly variable: VariableOutput;
  /** How long the read took. */
  readonly ms: number;
}

const failed = (cause: unknown) =>
  cause instanceof Error ? cause : new Error(String(cause));

/** Reads a revision of `name`, verifies the source's response, and installs it for `owner`. */
export function take(
  binding: Binding,
  name: string,
  local: string,
  spool: Spool.Spool,
  owner: string,
): Effect.Effect<Sample, Error> {
  return Effect.gen(function* () {
    const began = Date.now();
    const sampled = yield* Effect.tryPromise({
      try: (signal) => fetchValue(binding, name, signal),
      catch: failed,
    });
    const target = { notebookId: "link-" + crypto.randomUUID(), name: local };
    const capture =
      sampled.encoding === "arrow"
        ? spool.engine.captureTable?.({ ...target, chunks: sampled.chunks })
        : spool.engine.capture({
            ...target,
            json: Buffer.concat(sampled.chunks).toString("utf8"),
          });
    if (!capture) {
      return yield* Effect.fail(new Error("The spool cannot import this encoding"));
    }
    const blob = yield* capture.pipe(
      Effect.flatMap((media) => spool.adopt(target.notebookId, local, media, owner)),
      Effect.ensuring(spool.settle(target.notebookId)),
      Effect.mapError((error) => new Error(error.message)),
    );
    return {
      blob,
      capture: sampled.capture,
      captured_at: sampled.captured_at,
      source_revision: sampled.source_revision,
      generation: sampled.generation,
      variable: sampled.variable,
      ms: Date.now() - began,
    };
  });
}

async function fetchValue(binding: Binding, name: string, signal: AbortSignal) {
  const v = variable(binding, name);
  const generation = binding.session.state.runtime?.id;
  if (!v || !generation) {
    throw new Error("The source does not currently bind " + name);
  }
  const response = await Effect.runPromise(
    binding.session.client.readValue(name, v.revision),
    { signal },
  );
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("Missing source response body");
  }
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (!response.ok) {
      throw new Error("Source read returned HTTP " + response.status);
    }
    const mime = response.headers.get("content-type")?.split(";")[0];
    const encoding =
      mime === Value.mediaTypes.arrow
        ? "arrow"
        : mime === Value.mediaTypes.json
          ? "json"
          : null;
    const capturedAt = response.headers.get("mori-captured-at");
    const mode = response.headers.get("mori-capture");
    if (
      !encoding ||
      !capturedAt ||
      !Number.isFinite(Date.parse(capturedAt)) ||
      (mode !== "sample" && mode !== "snapshot")
    ) {
      throw new Error("Invalid source capture metadata");
    }
    const limit = encoding === "arrow" ? Value.arrowLimit : Value.jsonLimit;
    const chunks: Array<Uint8Array> = [];
    const hash = Crypto.createHash("sha256");
    let bytes = 0;
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) {
        break;
      }
      bytes += part.value.byteLength;
      if (bytes > limit) {
        throw new Error("Source value exceeds its transfer limit");
      }
      hash.update(part.value);
      chunks.push(part.value);
    }
    signal.throwIfAborted();
    const digest = hash.digest("hex");
    if (digest !== response.headers.get("mori-digest")) {
      throw new Error("Source digest changed during transfer");
    }
    const now = variable(binding, name);
    if (
      binding.session.state.runtime?.id !== generation ||
      now?.revision.execution_id !== v.revision.execution_id ||
      now.revision.update !== v.revision.update
    ) {
      throw new Error("Source revision changed during transfer");
    }
    return {
      encoding,
      chunks,
      capture: mode,
      captured_at: Schemas.Timestamp.make(capturedAt),
      source_revision: Schemas.Revision.make({
        execution_id: Schemas.ExecutionId.make(v.revision.execution_id),
        update: v.revision.update,
      }),
      generation,
      variable: v,
    } as const;
  } finally {
    signal.removeEventListener("abort", cancel);
    await reader.cancel();
  }
}
