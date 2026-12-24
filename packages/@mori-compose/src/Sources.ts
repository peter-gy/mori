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
 * Every wait on a source ends: with what it waited for, with the source's stream, after
 * the {@link Reader}'s patience, or at once when the source waits for the reader's own
 * run. An error names the source and what it owed.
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
import * as Trace from "@mori/core/Trace";
import * as Value from "@mori/core/Value";
import { Data, Deferred, Duration, Effect, Exit, Predicate, Schema } from "effect";
import * as Waits from "./internal/waits.ts";
import * as Python from "./Python.ts";
import type * as Spool from "./Spool.ts";

/**
 * Why a link could not read its source.
 *
 * A source that bound the name again while the link read it has `moved`, and the link
 * reads its names again. A value its source can't send, or one over the transfer limit, is
 * `unreadable` at that revision. Every other failure leaves the source `unavailable` to the link.
 */
export class SourceError extends Data.TaggedError("@mori/compose/SourceError")<{
  readonly kind: "moved" | "unreadable" | "unavailable";
  readonly message: string;
  /** The revision a `moved` read asked for, when it knew one. */
  readonly tried?: Tried | undefined;
}> {}

/** A source's name at the revision a read asked for. */
export interface Tried {
  readonly name: string;
  readonly revision: VariableOutput["revision"];
}

const unavailable = (message: string) =>
  new SourceError({ kind: "unavailable", message });

const unreadable = (message: string) =>
  new SourceError({ kind: "unreadable", message });

const failed = (cause: unknown) =>
  unavailable(Predicate.isError(cause) ? cause.message : String(cause));

/** Explicit authority to sample named notebooks on one source host. Paths are absolute. */
export interface Grant {
  readonly name: string;
  /** The source qualifier in a link, such as `js`, `lua`, or `python`. */
  readonly engine: string;
  readonly url: URL | string;
  /** The source's token, for one whose address belongs to it as long as the grant lives. */
  readonly token?: string | undefined;
  /**
   * Sends each request to the source, as `@mori/core/LocalHosts` does with a token of its
   * own for a host that may stop. Defaults to `globalThis.fetch`.
   */
  readonly fetch?: typeof globalThis.fetch | undefined;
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
  /** Which of the host's notebooks wait for which, shared by all of them. */
  readonly waits: WaitList;
}

/** What one host's notebooks wait for from each other, as it stands now. */
interface WaitList {
  current: Waits.Waits;
  /** The last run a link asked each notebook for, so others wait for it and ask for none. */
  readonly asked: Map<string, Asked>;
}

/** A run a link asked another notebook of its host for. */
interface Asked {
  /** The run, once the notebook admitted it. */
  run: string | null;
  /** When the link that asked saw it end, or gave up on it. */
  ended: number | null;
  readonly done: Deferred.Deferred<void>;
}

/**
 * The longest a link waits for its own stream to show a run another link saw end. It
 * ends the wait for a run whose record the notebook has since retired.
 */
const lag = 1000;

/** The waits of a host none of whose notebooks waits. */
export const waitList = (): WaitList => ({ current: [], asked: new Map() });

/** The notebook whose link waits on a source, and how long each of its waits may last. */
export interface Reader {
  readonly notebook: string;
  readonly patience: Duration.Duration;
}

type Source = Grant & {
  /** The waits of the composite host itself, when the source is that host. */
  readonly own?: WaitList | undefined;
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
  readonly own: WaitList | undefined;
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

/** Says which wait on a source timed out, and passes every other failure on. */
const named = <A>(what: string, wait: Promise<A>) =>
  wait.catch((error: unknown) => {
    throw Schema.is(Session.SessionTimeout)(error)
      ? unavailable(
          `${what} within ${Duration.format(Duration.millis(error.timeoutMs))}`,
        )
      : error;
  });

/** Keeps source discovery separate from the paths and operations a grant admits. */
export class Sources {
  readonly #hosts = new Map<Source, Session.HostSession>();
  readonly #notebooks = new Map<
    Source,
    Map<string, { session: Session.NotebookSession; users: number }>
  >();
  readonly #identity = crypto.randomUUID();
  /** Who to wake when a catalog changes, whether or not it still lists their source. */
  readonly #wakes = new Set<() => void>();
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
      host.subscribe(() => {
        for (const wake of this.#wakes) {
          wake();
        }
      });
      this.#hosts.set(source, host);
    }
    return host;
  }
  /**
   * Finds the notebook `locator` names and follows it until the binding closes. `wake` is
   * called whenever the notebook or a catalog changes. The catalogs go on calling it
   * after the binding closed or a resolve failed, so a link can find its source later.
   */
  async resolve(
    locator: string,
    wake: () => void,
    signal: AbortSignal,
  ): Promise<Resolution> {
    this.#wakes.add(wake);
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
      await named(
        `${source.name} did not list its documents`,
        host.waitFor(
          (state) =>
            state.phase === "live" &&
            [...state.projects.values()].every(
              (project) => project.status !== "indexing",
            ),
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
    let closed = false;
    const close = () => {
      if (closed) {
        return;
      }
      closed = true;
      detach();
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
      await named(`${notebook.path} did not send its state`, watcher.session.ready);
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

/** What a source has yet to publish before a revision's provenance is known. */
interface Owed {
  readonly owed: string;
}

/**
 * The provenance of revision `revision` of the source's `name`, or what the source still
 * owes before it is known.
 *
 * Provenance follows what each execution actually read. It starts at the execution that
 * bound the revision and follows the revisions that execution recorded in `depends_on`.
 * A revision a composite source's link cell bound contributes the provenance the source
 * published with that sample. Other names of the same link stay out, so two values that
 * cross one link together keep separate ancestry.
 *
 * An execution records `depends_on` once it completes, and a composite publishes a
 * sample after binding its revision, so provenance waits for an unfinished execution on
 * the path and for a sample a composite source has not published yet. A composite keeps
 * publishing each sample a retained result read, so an older revision needs no wait.
 */
function trace(
  binding: Binding,
  name: string,
  revision: Protocol.Revision | VariableOutput["revision"],
): Provenance | Owed {
  const state = binding.session.state;
  const published = state.links;

  if (state.composite !== null && published === null) {
    return { owed: "its links" };
  }

  const host = published?.host_id ?? null;
  const ancestry = new Map<string, Ancestor>();
  const add = (ancestor: Ancestor) =>
    ancestry.set(
      JSON.stringify([
        ancestor.host_id,
        ancestor.notebook_id,
        ancestor.cell_id,
        ancestor.name,
        // Ids of hosts without an instance can repeat across hosts.
        ancestor.host_id === null ? ancestor.locator : null,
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
    // A link's sample names its revision whether or not the source still retains the
    // execution that bound it.
    const sampled = Object.entries(published?.links ?? {}).flatMap(([id, link]) => {
      const linked = link.names[read];
      const sample = linked?.samples.find((held) => same(held.local_revision, at));

      return linked === undefined || sample === undefined
        ? []
        : [{ id, sample, freshness: linked.freshness }];
    })[0];
    const bound = state.executions.get(at.execution_id);
    // A reader of a revision whose execution the source has since retired is outdated,
    // and the cell that binds the name now stands in for the one that bound it then.
    const execution =
      bound ??
      state.executions.get(
        variables.find((variable) => variable.name === read)?.execution_id ?? "",
      );
    const definer = sampled?.id ?? execution?.cell_id;

    if (definer === null || definer === undefined) {
      continue;
    }
    cell ??= definer;
    add({
      host_id: host,
      notebook_id: binding.notebook.id,
      cell_id: Schemas.CellId.make(definer),
      name: read,
      locator: binding.path,
    });

    if (sampled !== undefined) {
      depth = Math.max(depth, sampled.sample.depth + 1);
      outdated ||= sampled.freshness === "outdated";

      for (const ancestor of sampled.sample.ancestry) {
        add(ancestor);
      }
      continue;
    }
    if (published?.links[definer] !== undefined) {
      if (bound === undefined) {
        continue;
      }
      // An execution of code the cell held before it became a link has no sample.
      if (bound.code_fingerprint === state.cells.get(definer)?.code_fingerprint) {
        return { owed: `the sample of ${read} its link holds` };
      }
    }
    if (execution?.state.status !== "completed") {
      return { owed: `the result of the cell that binds ${read}` };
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

/** The provenance of a source revision, or undefined until the source published it. */
export function provenance(
  binding: Binding,
  name: string,
  revision: Protocol.Revision | VariableOutput["revision"],
): Provenance | undefined {
  const found = trace(binding, name, revision);

  return "owed" in found ? undefined : found;
}

/** Whether a source notebook has a run that has not completed. */
export const running = (state: Session.NotebookState) =>
  [...state.runs.values()].some((run) => run.state.status !== "completed");

/** Whether a source shows that `run` has completed. */
const completed = (run: string) => (state: Session.NotebookState) =>
  state.runs.get(run)?.state.status === "completed";

const labelOf = (binding: Binding) => Path.basename(binding.notebook.path);

/** Waits until `check` holds of the source, or fails once its stream has ended. */
const until = (binding: Binding, check: (state: Session.NotebookState) => boolean) =>
  Effect.callback<void, SourceError>((resume) => {
    const session = binding.session;
    const settle = () => {
      if (check(session.state)) {
        resume(Effect.void);
      } else if (session.state.status === "closed") {
        resume(Effect.fail(unavailable(`The connection to ${labelOf(binding)} ended`)));
      }
    };
    const detach = session.subscribe(settle);

    settle();

    return Effect.sync(detach);
  });

/**
 * Runs `work`, which waits for the source to bind `names`, while the host knows that
 * the reader waits. Fails at once when the source waits for the reader, and after the
 * reader's patience with what `owed` says the source had not done.
 */
const waiting = <A>(
  binding: Binding,
  names: ReadonlyArray<string>,
  reader: Reader,
  owed: () => string,
  work: Effect.Effect<A, SourceError>,
): Effect.Effect<A, SourceError> => {
  const waits = binding.own;

  if (waits === undefined) {
    return bounded(binding, "Source.wait", reader, owed, work);
  }

  return Effect.acquireUseRelease(
    Effect.suspend(() => {
      const wait: Waits.Wait = {
        waiter: reader.notebook,
        source: binding.notebook.id,
        label: labelOf(binding),
        names,
        cycle: null,
      };
      const cycle = Waits.path(waits.current, wait.source, wait.waiter);

      if (cycle === null) {
        waits.current = [...waits.current, wait];

        return Effect.void;
      }

      const why = Waits.explain(wait, cycle);

      waits.current = Waits.mark(waits.current, cycle, why);

      return Effect.fail(unavailable(why));
    }),
    () => bounded(binding, "Source.wait", reader, owed, work),
    () =>
      Effect.sync(() => {
        waits.current = Waits.leave(waits.current, reader.notebook);
      }),
  );
};

/**
 * Bounds `work` on a source by the reader's patience, in a span called `name`. Its error
 * names what the source owed.
 */
const bounded = <A>(
  binding: Binding,
  name: "Source.wait" | "Source.read",
  reader: Reader,
  owed: () => string,
  work: Effect.Effect<A, SourceError>,
) =>
  Effect.timeoutOrElse(work, {
    duration: reader.patience,
    orElse: () =>
      Effect.fail(
        unavailable(
          `${labelOf(binding)} did not ${owed()} within ${Duration.format(reader.patience)}`,
        ),
      ),
  }).pipe(Trace.span(name, { source_id: binding.notebook.id }));

/**
 * Runs the cells of a composite on the link's own host that bind any of `names` it does
 * not bind yet, starting its runtime first, so a link can read a notebook nobody has
 * run. A source with a run in progress may be about to bind them, so the link waits for
 * that run first, and for one another link of the host asked for. A source that already
 * waits, directly or through others, for the reader's own run can do neither, so a name
 * it lacks fails the link at once, with which notebook waits for which. Whatever the runs
 * leave unbound, the link reports when it reads the name.
 */
export const prepare = (
  binding: Binding,
  names: ReadonlyArray<string>,
  reader: Reader,
): Effect.Effect<void, SourceError> => {
  const session = binding.session;
  const label = labelOf(binding);
  const own = binding.own;
  const missing = () => names.filter((name) => variable(binding, name) === undefined);
  let owed = "finish its run";

  if (own === undefined || (missing().length === 0 && !running(session.state))) {
    return Effect.void;
  }

  /** Has the source run `cells`, which other links wait for instead of asking too. */
  const ask = (cells: ReadonlyArray<{ readonly id: string }>, defs: string) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const asked: Asked = { run: null, ended: null, done: Deferred.makeUnsafe() };

        own.asked.set(binding.notebook.id, asked);

        return asked;
      }),
      (asked) =>
        Effect.gen(function* () {
          const submitted = yield* Effect.tryPromise({
            try: (signal) => session.client.run({ cells, signal }),
            catch: failed,
          });
          if (!submitted.ok) {
            return yield* Effect.fail(
              unavailable(
                `${label} refused to run the cells that bind ${defs}: ${submitted.problem.title}`,
              ),
            );
          }
          asked.run = submitted.data.id;
          yield* until(binding, completed(submitted.data.id));
        }),
      (asked) =>
        Effect.sync(() => {
          asked.ended = Date.now();
          Deferred.doneUnsafe(asked.done, Exit.void);
        }),
    );

  /**
   * Waits for the run another link asked for, until this link's stream shows its end as
   * well. Answers whether there was one to wait for.
   */
  const joined = Effect.gen(function* () {
    const asked = own.asked.get(binding.notebook.id);

    if (asked === undefined) {
      return false;
    }
    if (asked.ended === null) {
      yield* Deferred.await(asked.done);
      return true;
    }
    const left = asked.ended + lag - Date.now();

    if (asked.run === null || left <= 0 || completed(asked.run)(session.state)) {
      return false;
    }
    yield* until(binding, completed(asked.run)).pipe(Effect.timeoutOption(left));
    return true;
  });

  const bind: Effect.Effect<void, SourceError> = Effect.gen(function* () {
    owed = "finish its run";
    yield* until(binding, (state) => !running(state));
    if (missing().length === 0) {
      return;
    }
    owed = "start its runtime";
    const runtime = yield* Session.readyRuntime(session, { timeout: 30_000 }).pipe(
      Effect.mapError((error) =>
        unavailable(`${label} has no runtime to run in: ${error.message}`),
      ),
    );
    owed = "analyze its cells";
    yield* until(binding, (state) => Session.analysis(state) !== null);
    const state = session.state;
    const analysis = Session.analysis(state);
    const defs = missing();
    if (runtime === null || analysis === null) {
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
    owed = `run the cells that bind ${defs.join(", ")}`;
    const waited = yield* joined;
    if (!waited) {
      yield* ask(cells, defs.join(", "));
    }
    if (missing().length === 0) {
      return;
    }
    /** Why the source could not finish its own links, once another link found out. */
    const refused = own.current.find((wait) => wait.waiter === reader.notebook)?.cycle;
    if (typeof refused === "string") {
      return yield* Effect.fail(unavailable(refused));
    }
    // The other link's run was for its own names, so this one looks again.
    if (waited) {
      return yield* bind;
    }
  });

  return waiting(binding, names, reader, () => owed, bind).pipe(
    // The source holds every name, so the link can read it whatever else the source does.
    Effect.catch((error) =>
      missing().length === 0 ? Effect.void : Effect.fail(error),
    ),
  );
};

/**
 * Waits until the source has no run in progress and no longer holds the revision a
 * `moved` read tried, so the next read finds one state of the source. The stream can
 * still show that revision when the source already refuses it.
 */
export const settled = (
  binding: Binding,
  names: ReadonlyArray<string>,
  reader: Reader,
  tried: Tried | undefined,
): Effect.Effect<void, SourceError> =>
  waiting(
    binding,
    names,
    reader,
    () => `finish binding ${names.join(", ")} again`,
    until(
      binding,
      (state) =>
        !running(state) &&
        (tried === undefined ||
          !same(variable(binding, tried.name)?.revision, tried.revision)),
    ),
  );

/**
 * Waits until the source has published the provenance of every name it binds, which a
 * composite source does just after binding a revision and any source does once the
 * execution that bound it completes.
 */
export const traced = (
  binding: Binding,
  names: ReadonlyArray<string>,
  reader: Reader,
): Effect.Effect<void, SourceError> => {
  const owed = () => {
    for (const name of names) {
      const held = variable(binding, name);
      const found =
        held === undefined ? undefined : trace(binding, name, held.revision);

      if (found !== undefined && "owed" in found) {
        return `publish ${found.owed}, which ${name} derives from,`;
      }
    }

    return undefined;
  };

  return Effect.suspend(() =>
    owed() === undefined
      ? Effect.void
      : waiting(
          binding,
          names,
          reader,
          () => owed() ?? "publish its results",
          until(binding, () => owed() === undefined),
        ),
  );
};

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

/**
 * Takes a sample of `name` the way `binding` reads its source, and installs it for
 * `owner`.
 *
 * A source that binds the name again meanwhile, as a run in progress does, fails the
 * read with a `moved` {@link SourceError}. {@link settled} then waits for what it holds next.
 */
export const take = (
  binding: Binding,
  request: {
    /** The source's variable, and the local name the link binds it to. */
    readonly name: string;
    readonly local: string;
    readonly spool: Spool.Spool;
    readonly owner: string;
    readonly reader: Reader;
  },
): Effect.Effect<Sample, SourceError> => {
  const { name, local, spool, owner, reader } = request;

  return bounded(
    binding,
    "Source.read",
    reader,
    () => `answer the read of ${name}`,
    binding.read === "sampler"
      ? scratch(binding, name, spool, owner)
      : read(binding, name, local, spool, owner),
  );
};

/** Why a link can't read `name` yet, naming the source notebook to run. */
const unbound = (binding: Binding, name: string) => {
  const notebook = labelOf(binding);
  return unavailable(
    `${notebook} does not bind ${name} yet. Run ${notebook} to bind it.`,
  );
};

/** Reads a revision and verifies the source's immutable response before installing it. */
function read(
  binding: Binding,
  name: string,
  local: string,
  spool: Spool.Spool,
  owner: string,
): Effect.Effect<Sample, SourceError> {
  return Effect.gen(function* () {
    const began = Date.now();
    const sampled = yield* Effect.tryPromise({
      try: (signal) => fetchValue(binding, name, signal),
      catch: (error) => (error instanceof SourceError ? error : failed(error)),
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
      return yield* Effect.fail(unavailable("The spool cannot import this encoding"));
    }
    const blob = yield* capture.pipe(
      Effect.flatMap((media) => spool.adopt(target.notebookId, local, media, owner)),
      Effect.ensuring(spool.settle(target.notebookId)),
      Effect.mapError(failed),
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
    throw unbound(binding, name);
  }
  const moved = (message: string) =>
    new SourceError({ kind: "moved", message, tried: { name, revision: v.revision } });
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
      throw moved("Source read returned HTTP 412");
    }
    if (response.status === 406) {
      throw unreadable("Source read returned HTTP 406");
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
        throw unreadable("Source value exceeds its transfer limit");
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
      throw moved("Source revision changed during transfer");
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

/** Whether both are known and name one revision. */
export const same = (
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
): Effect.Effect<Sample, SourceError> {
  const session = binding.session;

  return Effect.gen(function* () {
    const began = Date.now();
    const generation = session.state.runtime?.id;
    if (!generation || variable(binding, name) === undefined) {
      return yield* Effect.fail(unbound(binding, name));
    }
    if (!Python.forms.accepts(name)) {
      return yield* Effect.fail(unavailable(`${name} is not a Python name`));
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
          // A connection that dropped can show the execution only once it completed,
          // when the source may already have bound the name again.
          starts.set(
            execution.run_id,
            execution.state.status === "running" ? variable(binding, name) : undefined,
          );
        }
      }
    };
    const unwatch = session.subscribe(watch);
    const result = yield* Effect.gen(function* () {
      watch();
      const submitted = yield* Effect.tryPromise({
        try: (signal) => session.client.execute({ code, signal }),
        catch: failed,
      });
      if (!submitted.ok) {
        return yield* Effect.fail(
          unavailable(
            "The source refused the sampler's scratch run: " + submitted.problem.title,
          ),
        );
      }
      const run = submitted.data.id;
      yield* until(binding, completed(run));
      const execution = [...session.state.executions.values()].find(
        (candidate) => candidate.run_id === run && candidate.cell_id === null,
      );
      const at = starts.get(run);
      const now = variable(binding, name);
      if (
        execution?.state.status !== "completed" ||
        execution.state.outcome.kind !== "succeeded"
      ) {
        const outcome =
          execution?.state.status === "completed" ? execution.state.outcome : undefined;
        return yield* Effect.fail(
          unavailable(
            outcome?.kind === "failed"
              ? "The sampler's scratch run failed: " + outcome.error.message
              : "The sampler's scratch run did not succeed",
          ),
        );
      }
      if (
        session.state.runtime?.id !== generation ||
        at === undefined ||
        !same(at.revision, now?.revision)
      ) {
        return yield* Effect.fail(
          new SourceError({
            kind: "moved",
            message: "Source revision changed during sampling",
            tried: at && { name, revision: at.revision },
          }),
        );
      }
      const output = [...session.state.outputs.values()].find(
        (item) => item.execution_id === execution.id,
      );
      if (output?.media === undefined || output.media === null) {
        return yield* Effect.fail(
          unavailable("The sampler's scratch run showed no receipt"),
        );
      }
      return {
        media: output.media,
        variable: at,
        captured_at: Schemas.Timestamp.make(
          execution.state.started_at ?? new Date().toISOString(),
        ),
      };
    }).pipe(Effect.ensuring(Effect.sync(unwatch)));
    // The export names the source's variable in its receipt.
    const blob = yield* spool
      .adopt(notebookId, name, result.media, owner)
      .pipe(Effect.mapError(failed));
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
