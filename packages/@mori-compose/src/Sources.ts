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
 * every client of the host already reads and runs both. A link to one waits for its run
 * in progress, and runs the cells that bind a name it does not bind yet, with
 * {@link prepare}.
 *
 * @module
 */
import * as Path from "node:path";
import * as Crypto from "node:crypto";
import * as Freshness from "@mori/clients/Freshness";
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
  /** The source qualifier in a link, such as `js`, `lua`, or `python`. */
  readonly engine: string;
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
  /** Which of the host's notebooks wait for a run of which, shared by all of them. */
  readonly waits: Waits;
}

/**
 * The host's notebooks that wait for another's run to finish before a link reads it,
 * one entry per wait, by notebook id.
 */
export type Waits = Array<{ readonly waiter: string; readonly source: string }>;

/** Whether `from` waits, directly or through other waits, for `to`. */
const reaches = (waits: Waits, from: string, to: string) => {
  const seen = new Set<string>();
  const next = [from];
  for (let at = next.pop(); at !== undefined; at = next.pop()) {
    if (at === to) {
      return true;
    }
    if (!seen.has(at)) {
      seen.add(at);
      next.push(
        ...waits.filter((wait) => wait.waiter === at).map((wait) => wait.source),
      );
    }
  }
  return false;
};

type Source = Grant & {
  readonly fetch?: typeof globalThis.fetch | undefined;
  /** The waits of the composite host itself, when the source is that host. */
  readonly own?: Waits | undefined;
  readonly covers: (path: string) => boolean;
};

export interface Binding {
  readonly grant: Grant;
  readonly notebook: {
    readonly id: Protocol.NotebookId;
    readonly name: string;
    readonly path: string;
  };
  /** The absolute path the link resolved when it attached, which ancestry shows. */
  readonly path: string;
  /** How samples are taken: through the value endpoint, or by the scratch sampler. */
  readonly read: "value" | "sampler";
  /**
   * The waits of the link's own host when the notebook is a composite on it, which the
   * link may run, or undefined.
   */
  readonly own: Waits | undefined;
  readonly session: Session.NotebookSession;
  readonly admitted: () => boolean;
  readonly close: () => void;
}

type Resolution =
  | { status: "resolved"; binding: Binding }
  | { status: "unresolved" | "ambiguous" | "disconnected"; message: string };

type Ancestor =
  Protocol.Links["links"][string]["names"][string]["samples"][number]["ancestry"][number];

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
              own: own.waits,
              covers: (path: string) =>
                path.startsWith(own.root + Path.sep) || path === own.root,
            },
          ]),
    ];
  }
  /**
   * The catalog session of `source`. A session whose stream ended for good, after
   * refusals or a definitive failure, gives way to a new one, so a later resolve
   * contacts the source again.
   */
  #catalog(source: Source) {
    let host = this.#hosts.get(source);
    if (host?.state.status === "closed") {
      host.close();
      host = undefined;
    }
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
    const qualifier = Path.isAbsolute(locator)
      ? null
      : /^([a-zA-Z][\w.-]*):/.exec(locator);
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
      return { status: "unresolved", message: "No grant admits a document at " + path };
    }
    if (matches.length !== 1) {
      return {
        status: "ambiguous",
        message: "Multiple granted documents serve " + path,
      };
    }
    const { source, host, notebook, read } = match;
    const watchers =
      this.#notebooks.get(source) ??
      new Map<string, { session: Session.NotebookSession; users: number }>();
    this.#notebooks.set(source, watchers);
    const cached = watchers.get(notebook.id);
    // Users of a notebook session whose stream ended keep it until they close, and a
    // new resolve follows the notebook with a session of its own.
    const watcher =
      cached !== undefined && cached.session.state.status !== "closed"
        ? cached
        : { session: host.notebook(notebook.id), users: 0 };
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
        if (watchers.get(notebook.id) === watcher) {
          watchers.delete(notebook.id);
        }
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
          own: source.own,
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

/** Where a sampled revision comes from, as a link publishes it with the sample. */
export interface Provenance {
  /** The source bindings the revision derives from, across every composite hop. */
  readonly ancestry: ReadonlyArray<Ancestor>;
  /** How many links the revision crossed, one for a terminal source. */
  readonly depth: number;
  /**
   * Whether the revision is current where it was computed. A composite source's revision
   * is outdated when a linked revision it derives from is outdated in its own source.
   */
  readonly freshness: "current" | "outdated" | "unknown";
}

/**
 * The provenance of revision `revision` of the source's `name`, or undefined until the
 * source has published it.
 *
 * Provenance follows what each execution actually read. It starts at the execution that
 * bound the revision and follows the revisions that execution recorded in `depends_on`.
 * A revision a composite source's link cell bound contributes the provenance the source
 * published with that sample. Other names of the same link stay out, so two values that
 * cross one link together keep separate ancestry.
 *
 * An execution records `depends_on` once it completes, and a composite publishes a
 * sample after binding its revision, so provenance is undefined while an execution on
 * the path is unfinished or a composite source has not yet published the sample.
 */
export function provenance(
  binding: Binding,
  name: string,
  revision: Protocol.Revision | VariableOutput["revision"],
): Provenance | undefined {
  const state = binding.session.state;
  const published = state.links;

  if (state.composite !== null && published === null) {
    return undefined;
  }

  const host = published?.host ?? null;
  const ancestry = new Map<string, Ancestor>();
  const add = (ancestor: Ancestor) =>
    ancestry.set(
      JSON.stringify([
        ancestor.host,
        ancestor.notebook_id,
        ancestor.cell_id,
        ancestor.name,
        // Ids of hosts without an instance can repeat across hosts.
        ancestor.host === null ? ancestor.locator : null,
      ]),
      ancestor,
    );
  const variables = [...state.variables.values()];
  const visited = new Set<string>();
  const reads: Array<readonly [string, VariableOutput["revision"]]> = [
    [name, revision],
  ];
  let depth = 1;
  let outdated = false;
  let cell: string | undefined;

  for (const [read, at] of reads) {
    const key = JSON.stringify([read, at.execution_id, at.update]);

    if (visited.has(key)) {
      continue;
    }
    visited.add(key);
    // A reader of a revision whose execution the source has since retired is outdated,
    // and the cell that binds the name now stands in for the one that bound it then.
    const execution =
      state.executions.get(at.execution_id) ??
      state.executions.get(
        variables.find((variable) => variable.name === read)?.execution_id ?? "",
      );

    if (execution?.cell_id === null || execution?.cell_id === undefined) {
      continue;
    }
    cell ??= execution.cell_id;
    add({
      host,
      notebook_id: binding.notebook.id,
      cell_id: Schemas.CellId.make(execution.cell_id),
      name: read,
      locator: binding.path,
    });
    const link = published?.links[execution.cell_id];

    if (link !== undefined) {
      const linked = link.names[read];
      const sample = linked?.samples.find((candidate) =>
        same(candidate.local_revision, at),
      );

      if (linked === undefined || sample === undefined) {
        return undefined;
      }
      depth = Math.max(depth, sample.depth + 1);
      outdated ||= linked.freshness === "outdated";

      for (const ancestor of sample.ancestry) {
        add(ancestor);
      }
      continue;
    }
    if (execution.state.status !== "completed") {
      return undefined;
    }
    for (const [dependency, held] of Object.entries(execution.state.depends_on)) {
      if (held !== null) {
        reads.push([dependency, held]);
      }
    }
  }

  // A sample is current while its source result is current and live: a result whose
  // runtime has ended holds no value a rerun of its readers could read again.
  const fresh = cell === undefined ? undefined : Freshness.compute(state).get(cell);
  const own =
    fresh === undefined || cell === undefined
      ? undefined
      : Freshness.needsRun(fresh, Freshness.residency(state).get(cell))
        ? "outdated"
        : fresh.status;

  return {
    ancestry: [...ancestry.values()].sort(
      (a, b) =>
        a.locator.localeCompare(b.locator) ||
        a.notebook_id.localeCompare(b.notebook_id) ||
        a.cell_id.localeCompare(b.cell_id) ||
        a.name.localeCompare(b.name),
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

/** Whether a source notebook has a run that has not completed. */
const running = (state: Session.NotebookState) =>
  [...state.runs.values()].some((run) => run.state.status !== "completed");

/**
 * Runs the cells of a composite on the link's own host that bind any of `names` it does
 * not bind yet, starting its runtime first, so a link can read a notebook nobody has
 * run. A source with a run in progress may be about to bind them, so the link waits for
 * that run first, as `waiter`, unless the source already waits, directly or through
 * others, for the waiter's own run, which would make both wait forever. Whatever the
 * runs leave unbound, the link reports when it reads the name.
 */
export const prepare = (
  binding: Binding,
  names: ReadonlyArray<string>,
  waiter: string,
) =>
  Effect.gen(function* () {
    const session = binding.session;
    const waits = binding.own;
    const source = binding.notebook.id;
    if (waits === undefined) {
      return;
    }
    if (running(session.state) && !reaches(waits, source, waiter)) {
      const wait = { waiter, source };
      waits.push(wait);
      yield* Effect.tryPromise(() =>
        session.waitFor((current) => !running(current), 300_000),
      ).pipe(Effect.ensuring(Effect.sync(() => waits.splice(waits.indexOf(wait), 1))));
    }
    const missing = () => names.filter((name) => variable(binding, name) === undefined);
    if (missing().length === 0 || running(session.state)) {
      return;
    }
    const runtime = yield* Session.readyRuntime(session, { timeout: 30_000 });
    const state = yield* Effect.tryPromise(() =>
      session.waitFor((current) => Session.analysis(current) !== null, 30_000),
    );
    const analysis = Session.analysis(state);
    const defs = missing();
    if (runtime === null || analysis === null || running(state)) {
      return;
    }
    // A manual cell changes something outside the notebook, so a link never runs it,
    // nor a cell it holds, which a run could only skip.
    const manual = (id: string) => state.syntax?.cells[id]?.manual === true;
    const freshness = Freshness.compute(state);
    const residency = Freshness.residency(state);
    const held = Freshness.held(
      Object.entries(analysis.cells).map(([id, cell]) => {
        const fresh = freshness.get(id) ?? { status: "unexecuted" as const };
        return {
          id,
          parents: cell.parents ?? [],
          manual: manual(id),
          needsRun: Freshness.needsRun(fresh, residency.get(id)),
          failed: Freshness.isFailed(fresh),
        };
      }),
    );
    const cells = Object.entries(analysis.cells)
      .filter(
        ([id, cell]) =>
          cell.defs.some((def) => defs.includes(def)) && !manual(id) && !held.has(id),
      )
      .map(([id]) => ({ id }));
    if (cells.length === 0) {
      return;
    }
    const submitted = yield* Effect.tryPromise((signal) =>
      session.client.run({ cells, signal }),
    );
    if (submitted.ok) {
      yield* Effect.tryPromise(() => session.settled(submitted.data.id, 300_000));
    }
  }).pipe(Effect.ignore);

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

/** Why a link can't read `name` yet, naming the source notebook to run. */
const unbound = (binding: Binding, name: string) => {
  const notebook = Path.basename(binding.notebook.path);
  return new Error(
    `${notebook} does not bind ${name} yet. Run ${notebook} to bind it.`,
  );
};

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
      try: (signal) => settledValue(binding, name, signal),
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

/**
 * Reads `name` from the source. A source that binds the name again while the link
 * reads it, as a run in progress does, refuses the older revision, so the link waits
 * until the source holds a newer one and no run of it is in progress, then reads that.
 */
async function settledValue(binding: Binding, name: string, signal: AbortSignal) {
  for (let attempt = 1; ; attempt++) {
    const read = await fetchValue(binding, name, signal);
    if (read.moved === undefined) {
      return read;
    }
    if (attempt === 3) {
      throw new Error(read.moved);
    }
    const tried = read.revision;
    await binding.session.waitFor(
      (state) => !running(state) && !same(variable(binding, name)?.revision, tried),
      60_000,
      signal,
    );
  }
}

async function fetchValue(binding: Binding, name: string, signal: AbortSignal) {
  const v = variable(binding, name);
  const generation = binding.session.state.runtime?.id;
  if (!v || !generation) {
    throw unbound(binding, name);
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
    if (response.status === 412) {
      return { moved: "Source read returned HTTP 412", revision: v.revision } as const;
    }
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
      return {
        moved: "Source revision changed during transfer",
        revision: v.revision,
      } as const;
    }
    return {
      moved: undefined,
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
  const session = binding.session;

  return Effect.gen(function* () {
    const began = Date.now();
    const generation = session.state.runtime?.id;
    if (!generation || variable(binding, name) === undefined) {
      return yield* Effect.fail(unbound(binding, name));
    }
    if (!Python.forms.accepts(name)) {
      return yield* Effect.fail(new Error(`${name} is not a Python name`));
    }
    const { notebookId, incoming } = yield* spool.sampleDirectory;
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
  }).pipe(Effect.scoped);
}
