/**
 * Resolves granted source paths, shares a stream for each attached notebook, and takes
 * samples of the values a link reads.
 *
 * A source on a mori host is read with `mori.value.read`. A stock marimo notebook has no
 * value endpoint, so a grant that includes `runtime.execute` lets the **sampler** submit
 * a generated export as a scratch run on it, which the source's clients see in its run
 * queue. marimo starts runs one at a time and publishes a run's bindings before the run
 * completes, so the revision the source stream shows when the scratch execution starts
 * is the revision its code reads. The sampler requires the same revision when the run
 * completes and discards the sample otherwise. The export writes into the composite's
 * spool, so the source must share its filesystem.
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
import * as Python from "./Python.ts";
import type * as Spool from "./Spool.ts";

/** Explicit authority to sample named notebooks on one source host. Paths are absolute. */
export interface Grant {
  readonly name: string;
  /** A native SQL or JavaScript host, a composite host, or stock marimo (`python`). */
  readonly engine: "sql" | "js" | "compose" | "python";
  readonly url: URL | string;
  readonly token: string;
  readonly paths: ReadonlyArray<string>;
  /**
   * `mori.value.read` reads values a mori host holds. `runtime.execute` lets the
   * sampler run export code as scratch runs on a stock marimo source.
   */
  readonly operations: ReadonlyArray<"mori.value.read" | "runtime.execute">;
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
  /** How samples are taken: through the value endpoint, or by the scratch sampler. */
  readonly read: "value" | "sampler";
  readonly session: Session.NotebookSession;
  readonly admitted: () => boolean;
  readonly close: () => void;
}

type Resolution =
  | { status: "resolved"; binding: Binding }
  | { status: "unresolved" | "ambiguous" | "disconnected"; message: string };

type Ancestor =
  Protocol.Composite["links"][string]["names"][string]["ancestry"][number];

/** The way a grant may read a notebook that offers `operations`, if any. */
const readOf = (
  grant: Grant,
  operations: ReadonlyArray<string>,
): Binding["read"] | undefined =>
  grant.operations.includes("mori.value.read") && operations.includes("mori.value.read")
    ? "value"
    : grant.operations.includes("runtime.execute") &&
        operations.includes("runtime.execute")
      ? "sampler"
      : undefined;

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
    const qualifier = /^(sql|js|compose|python):/.exec(locator);
    const path = Path.resolve(this.root, locator.slice(qualifier?.[0].length ?? 0));
    const permits = (source: Source) =>
      this.#sources.includes(source) &&
      source.covers(path) &&
      (!qualifier || qualifier[1] === source.engine);
    const matches: Array<{
      source: Source;
      host: Session.HostSession;
      notebook: Binding["notebook"];
      read: Binding["read"];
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
        const read = readOf(source, nb.operations);
        if (root && nb.path && Path.resolve(root, nb.path) === path && read) {
          matches.push({
            source,
            host,
            read,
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
    const { source, host, notebook, read } = match;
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
          read,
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
              readOf(source, entry.operations) === read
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
  /** How long the read or the scratch run took. */
  readonly ms: number;
}

/** Takes a sample of `name` the way `binding` reads its source, and installs it for `owner`. */
export function take(
  binding: Binding,
  name: string,
  local: string,
  spool: Spool.Spool,
  owner: string,
): Effect.Effect<Sample, Error> {
  return binding.read === "sampler"
    ? scratch(binding, name, spool, owner)
    : read(binding, name, local, spool, owner);
}

const failed = (cause: unknown) =>
  cause instanceof Error ? cause : new Error(String(cause));

/** Reads a revision and verifies the source's immutable response before installing it. */
function read(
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

const same = (
  a: { readonly execution_id: string; readonly update: number } | undefined,
  b: { readonly execution_id: string; readonly update: number } | undefined,
) =>
  a !== undefined &&
  b !== undefined &&
  a.execution_id === b.execution_id &&
  a.update === b.update;

/**
 * Samples `name` on a stock marimo source by running generated export code there as a
 * scratch run, and adopts the receipt it shows.
 */
function scratch(
  binding: Binding,
  name: string,
  spool: Spool.Spool,
  owner: string,
): Effect.Effect<Sample, Error> {
  const notebookId = "sampler-" + crypto.randomUUID();
  const session = binding.session;

  return Effect.gen(function* () {
    const began = Date.now();
    const generation = session.state.runtime?.id;
    if (!generation || variable(binding, name) === undefined) {
      return yield* Effect.fail(
        new Error("The source does not currently bind " + name),
      );
    }
    if (!Python.forms.accepts(name)) {
      return yield* Effect.fail(new Error(`${name} is not a Python name`));
    }
    const incoming = yield* spool.files.incoming(notebookId);
    yield* spool.stage(notebookId, [], 1);
    const code = Python.bound({
      incoming,
      path: spool.files.path,
      limit: spool.engine.limit,
    }).export(name);
    // The revision the stream shows when each scratch execution starts, by run. The
    // stream can deliver the start before the submission answers with the run.
    const starts = new Map<string, VariableOutput | undefined>();
    const watch = () => {
      for (const execution of session.state.executions.values()) {
        if (
          execution.cell_id === null &&
          execution.run_id !== null &&
          execution.state.status !== "queued" &&
          !starts.has(execution.run_id)
        ) {
          starts.set(execution.run_id, variable(binding, name));
        }
      }
    };
    const unwatch = session.subscribe(watch);
    const result = yield* Effect.tryPromise({
      try: async () => {
        watch();
        const submitted = await session.client.execute({ code });
        if (!submitted.ok) {
          throw new Error(
            "The source refused the sampler's scratch run: " + submitted.problem.title,
          );
        }
        const run = await session.settled(submitted.data.id);
        const execution = [...session.state.executions.values()].find(
          (candidate) => candidate.run_id === run.id && candidate.cell_id === null,
        );
        const at = starts.get(run.id);
        const now = variable(binding, name);
        if (
          execution?.state.status !== "completed" ||
          execution.state.outcome.kind !== "succeeded"
        ) {
          const outcome =
            execution?.state.status === "completed"
              ? execution.state.outcome
              : undefined;
          throw new Error(
            outcome?.kind === "failed"
              ? "The sampler's scratch run failed: " + outcome.error.message
              : "The sampler's scratch run did not succeed",
          );
        }
        if (
          session.state.runtime?.id !== generation ||
          at === undefined ||
          !same(at.revision, now?.revision)
        ) {
          throw new Error("Source revision changed during sampling");
        }
        const output = [...session.state.outputs.values()].find(
          (item) => item.execution_id === execution.id,
        );
        if (output?.media === undefined || output.media === null) {
          throw new Error("The sampler's scratch run showed no receipt");
        }
        return {
          media: output.media,
          variable: at,
          captured_at: Schemas.Timestamp.make(
            execution.state.started_at ?? new Date().toISOString(),
          ),
        };
      },
      catch: failed,
    }).pipe(Effect.ensuring(Effect.sync(unwatch)));
    // The export names the source's variable in its receipt.
    const blob = yield* spool
      .adopt(notebookId, name, result.media, owner)
      .pipe(Effect.mapError((error) => new Error(error.message)));
    return {
      blob,
      capture: "sample" as const,
      captured_at: result.captured_at,
      source_revision: Schemas.Revision.make({
        execution_id: Schemas.ExecutionId.make(result.variable.revision.execution_id),
        update: result.variable.revision.update,
      }),
      generation,
      variable: result.variable,
      ms: Date.now() - began,
    };
  }).pipe(Effect.ensuring(spool.settle(notebookId)));
}
