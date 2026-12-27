/**
 * Tracks granted notebook bindings and commits samples to the composite spool.
 *
 * Every sample records where it comes from: the source bindings its revision derives
 * from, across every composite it passed through, and how many links it crossed, as
 * {@link Sources.provenance} traces them through what each execution read. A sample
 * whose ancestry includes this link's own binding of the name, or a cell that reads that
 * name, would feed the notebook its own output, so the commit refuses it with `link-cycle` and the link
 * keeps its previous sample. Ancestry follows revisions, so two composites that import
 * independent values from each other stay legal, even through one link cell. A sample
 * that crossed more links than the host's bound is refused the same way, which stops a
 * chain of distinct updates that ancestry published too late to catch.
 *
 * A link belongs to one execution of one cell's code, so an edit of the cell or another
 * run of it ends the link. The samples it committed stay in the notebook's record while
 * a retained result read them or a name still holds them, since a composite that links
 * this notebook traces its own samples through them.
 *
 * The names of one link come from one state of its source. A run whose source moves
 * between two reads reads every name again, and a link that follows its source waits for
 * the names the source is evaluating before it commits the others, so the cells that read
 * them run once for each change.
 *
 * Each link waits for its source on a fiber of its own, outside the notebook's work, so
 * the others keep following their sources meanwhile, and {@link Sources} bounds each wait.
 * A link whose source went away resolves its locator again, so it follows whichever
 * notebook the path names once its host is back.
 *
 * @module
 */
import type * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as Trace from "@mori/core/Trace";
import * as Freshness from "@mori/clients/Freshness";
import * as Crypto from "node:crypto";
import * as Session from "@mori/clients/Session";
import type { Duration } from "effect";
import { Cause, Data, Effect, Queue, Scope, Semaphore, Schema, Result } from "effect";
import * as Grammar from "./Grammar.ts";
import * as Rerun from "./internal/rerun.ts";
import * as Results from "./Results.ts";
import * as Scratch from "./Scratch.ts";
import * as Sources from "./Sources.ts";
import type * as Spool from "./Spool.ts";

type State = Protocol.Links["links"][string];
type Name = State["names"][string];
type Sample = Name["samples"][number];
/** The samples a name held in links that ended, oldest first. */
interface Past {
  readonly source: string;
  readonly samples: ReadonlyArray<Sample>;
}
/** A name to commit, at the source revision a refresh saw when it saw one. */
interface Wanted {
  readonly local: string;
  readonly source: string;
  readonly revision?: Sources.Tried["revision"] | undefined;
}
/** Whether something waits before it is tried again, and how long the next wait takes. */
interface Backoff {
  waiting: boolean;
  wait: number;
}
/** The first wait before another try, and the longest, in milliseconds. */
const shortest = 1000;
const longest = 30_000;
interface Link {
  readonly cell: Document.Cell;
  readonly definition: Grammar.Link;
  readonly runtime: Protocol.RuntimeId;
  readonly execution: Results.Execution;
  /** Whether its execution still runs, which settles the link's first samples itself. */
  running: boolean;
  /** Where its refreshes stand. `again` asks the one under way for another. */
  refreshing: "idle" | "busy" | "again";
  /** Whether it waits before it contacts a source again that did not answer, and how long. */
  readonly retry: Backoff;
  /** The source revisions a refresh failed to commit, and the wait before it tries again. */
  readonly refused: Backoff & { revisions: string };
  binding?: Sources.Binding;
  generation?: string | undefined;
  /** The runs the link owes: of its own cell, and of the cells that read its names. */
  readonly owed: { link: Rerun.State; readers: Rerun.State };
  /** Whether its run failed on a read of a name the source binds, and is to be made up. */
  unread: boolean;
  /** The source names the link ran without, and runs again for once the source binds them. */
  readonly waiting: Set<string>;
  status: State["status"];
  message: string | null;
  readonly names: Map<string, Name>;
  readonly producers: Map<
    string,
    { readonly cell: string; readonly execution: string }
  >;
}

/**
 * Why a link did not bind its names, with `link-cycle` for a sample that fed back and
 * `moved` for a source that bound a name again meanwhile.
 */
export class LinkError extends Data.TaggedError("@mori/compose/LinkError")<{
  readonly kind: "link" | "link-cycle" | "moved" | "unreadable";
  readonly message: string;
  /** The local name a commit failed for. */
  readonly local?: string | undefined;
  /** The source revision a `moved` read asked for, when it knew one. */
  readonly tried?: Sources.Tried | undefined;
}> {}

export interface Options {
  readonly sources: Sources.Sources;
  readonly spool: Spool.Spool;
  readonly context: Pick<Backend.Context, "notebookId" | "schedule" | "updateConfig">;
  readonly document: () => Document.State;
  readonly runtime: () => Protocol.RuntimeId | undefined;
  readonly publish: Effect.Effect<void>;
  readonly results: Results.Results;
  /** Whether a segment under way loads `name` at `revision` into its engine. */
  readonly staged: (name: string, revision: Protocol.Revision) => boolean;
  readonly readers: (cell: string, name: string) => ReadonlyArray<Protocol.CellId>;
  /** The cells that read `name` from link `cell`, directly or through other cells. */
  readonly downstream: (cell: string, name: string) => ReadonlySet<string>;
  /** The composite host's instance, which names its cells in ancestry. */
  readonly instance: string;
  /** The most links a sample may have crossed. */
  readonly depth: number;
  /** The longest a link waits for its source at a time. */
  readonly patience: Duration.Duration;
  readonly autorun: boolean;
}
const describe = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);
const problem = (cause: unknown, kind: LinkError["kind"] = "link") =>
  new LinkError({ kind, message: describe(cause) });
const blank = (source: string): Name => ({
  source,
  state: "disconnected",
  freshness: "unknown",
  samples: [],
});

const Expected = Schema.Struct({
  fingerprint: Schema.String,
  host: Schema.String,
  /** The digest of the source's cells and their code, from {@link codeOf}. */
  code: Schema.String,
});
const expected = Schema.decodeUnknownResult(Expected);
function expectations(document: Document.State) {
  const saved = document.appConfig["mori.links"];
  return Schema.is(Schema.Record(Schema.String, Schema.Json))(saved) ? saved : {};
}
/**
 * What a source computes: its cells in order with their code fingerprints.
 *
 * Settings and `app_config` stay out, so a composite source that records its own link
 * expectations still computes what it did.
 */
function codeOf(binding: Sources.Binding) {
  return Crypto.createHash("sha256")
    .update(
      JSON.stringify(
        Session.cells(binding.session.state).map((cell) => [
          cell.id,
          cell.code_fingerprint,
        ]),
      ),
    )
    .digest("hex");
}
const replacedMessage =
  "The source document changed. Edit the link to confirm the binding.";
/** Names a source revision of `name`, so a link recognizes a want it already served. */
const revisionOf = (
  name: string,
  revision: { readonly execution_id: string; readonly update: number },
) => `${name}@${revision.execution_id}:${revision.update}`;
/** The source notebook a binding names within one source host session. */
const identity = (binding: Sources.Binding) =>
  JSON.stringify([binding.grant.name, binding.notebook.id]);

export const make = Effect.fnUntraced(function* (options: Options) {
  const scope = yield* Scope.Scope;
  const results = options.results;
  const reader: Sources.Reader = {
    notebook: options.context.notebookId,
    patience: options.patience,
  };
  const links = new Map<string, Link>();
  /** What the ended links of each cell sampled that something still reads, by name. */
  const past = new Map<string, Map<string, Past>>();
  /** The source notebook each link cell last committed a sample of in this session. */
  const committed = new Map<string, string>();
  /** The waits before a link cell whose run failed to read its source runs again. */
  const reruns = new Map<string, Backoff>();
  /**
   * Whether a binding names a notebook other than the one the saved expectation
   * describes. A notebook the link committed from in this session is the same notebook
   * whatever it computes now, since notebook ids last as long as their host's session.
   */
  const replaced = (document: Document.State, link: Link, binding: Sources.Binding) => {
    if (committed.get(link.cell.id) === identity(binding)) {
      return false;
    }
    const saved = expected(expectations(document)[link.cell.id]);
    return (
      Result.isSuccess(saved) &&
      saved.success.fingerprint === link.cell.code_fingerprint &&
      (saved.success.host !== binding.grant.name ||
        saved.success.code !== codeOf(binding))
    );
  };
  const wake = yield* Queue.sliding<void>(1);
  const changed = () => {
    Queue.offerUnsafe(wake, undefined);
  };
  /** Keeps a link's start and its commits apart. No wait on a source holds it. */
  const permit = yield* Semaphore.make(1);
  const describes = (link: Link, document: Document.State) =>
    document.cells.get(link.cell.id)?.code_fingerprint === link.cell.code_fingerprint;
  const current = (link: Link) =>
    links.get(link.cell.id) === link &&
    options.runtime() === link.runtime &&
    describes(link, options.document()) &&
    results.latest(link.cell.id) === link.execution;

  /** Whether a result read this sample or is about to, or its name still holds it. */
  const read = (local: string, { local_revision: revision }: Sample) =>
    results.reads(local, revision) || options.staged(local, revision);

  /** What `cell` sampled in links that ended, `ending` among them, that is still read. */
  const pastOf = (cell: string, ending?: Link) => {
    const kept = new Map<string, Past>();
    const add = (local: string, source: string, samples: ReadonlyArray<Sample>) => {
      const still = samples.filter((sample) => read(local, sample));

      if (still.length > 0) {
        kept.set(local, {
          source,
          samples: [...(kept.get(local)?.samples ?? []), ...still],
        });
      }
    };

    for (const [local, { source, samples }] of past.get(cell) ?? []) {
      add(local, source, samples);
    }
    for (const [local, { source, samples }] of ending?.names ?? []) {
      add(local, source, samples);
    }

    return kept;
  };

  /** Drops the past samples of `cell` nothing reads, after adding those of `ending`. */
  const prune = (cell: string, ending?: Link) => {
    const kept = pastOf(cell, ending);

    if (kept.size > 0) {
      past.set(cell, kept);
    } else {
      past.delete(cell);
    }
  };

  /**
   * Resolves the link's locator and attaches the binding in place of the one it had. A
   * link that ended while its source answered closes the binding, which nothing else holds.
   */
  const attach = (link: Link) =>
    Effect.tryPromise({
      try: async (signal) => {
        const resolution = await options.sources.resolve(
          link.definition.locator,
          changed,
          signal,
        );
        if (resolution.status === "disconnected") {
          throw new Error(resolution.message);
        }
        if (resolution.status !== "resolved") {
          return resolution;
        }
        if (signal.aborted || !current(link)) {
          resolution.binding.close();
          throw new Error("The link changed during resolution");
        }
        link.binding?.close();
        link.binding = resolution.binding;
        return resolution;
      },
      catch: (error) => error,
    }).pipe(Trace.span("Source.resolve", { cell_id: link.cell.id }));

  /** Ends a link: it stops following its source, and its samples join the cell's past. */
  const clear = (link: Link) => {
    link.binding?.close();

    if (links.get(link.cell.id) === link) {
      prune(link.cell.id, link);
      links.delete(link.cell.id);
    }
  };
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const link of links.values()) {
        link.binding?.close();
      }
      options.sources.close();
    }),
  );

  const state = (doc: Document.State): StateMap => {
    const output: Array<[string, State]> = [];
    for (const cell of doc.cells.values()) {
      const parsed = Grammar.parse(cell.code);
      if (parsed.kind !== "link") {
        continue;
      }
      const definition = Grammar.link(parsed);
      const held = links.get(cell.id);
      // A link of code the document no longer holds says nothing about the new code.
      const link = held !== undefined && describes(held, doc) ? held : undefined;
      const binding = link?.binding;
      const names = new Map<string, Name>(
        link?.names ??
          (typeof definition === "string" ? [] : [...definition.names]).map(
            ([local, source]) => [local, blank(source)],
          ),
      );
      for (const [local, { source, samples }] of pastOf(
        cell.id,
        link === undefined ? held : undefined,
      )) {
        const name = names.get(local) ?? blank(source);
        names.set(local, { ...name, samples: [...samples, ...name.samples] });
      }
      output.push([
        cell.id,
        {
          locator: parsed.argument ?? "",
          status: link?.status ?? "unresolved",
          message: link?.message ?? null,
          grant: binding?.grant.name ?? null,
          notebook: binding?.notebook ?? null,
          names: Object.fromEntries(names),
        },
      ]);
    }
    return Object.fromEntries(output);
  };

  const transfer = (link: Link, wanted: Wanted, binding: Sources.Binding) =>
    Sources.take(binding, {
      name: wanted.source,
      local: wanted.local,
      spool: options.spool,
      owner: Results.owner(link.execution.id),
      reader,
    }).pipe(
      Effect.map((sampled) => ({ ...wanted, sampled })),
      Effect.mapError(
        ({ kind, message, tried }) =>
          new LinkError({
            kind: kind === "unavailable" ? "link" : kind,
            message,
            tried,
            local: wanted.local,
          }),
      ),
    );

  /** Why a sample of `local` with `provenance` would feed this notebook its own output. */
  const refusal = (link: Link, local: string, provenance: Sources.Provenance) => {
    const downstream = options.downstream(link.cell.id, local);
    const fed = provenance.ancestry.find(
      (ancestor) =>
        ancestor.host_id === options.instance &&
        ancestor.notebook_id === options.context.notebookId &&
        (ancestor.cell_id === link.cell.id
          ? ancestor.name === local
          : downstream.has(ancestor.cell_id)),
    );
    if (fed !== undefined) {
      return `${local} derives from ${fed.cell_id === link.cell.id ? "this link" : `cell ${fed.cell_id}`} of this document, which reads the link, so the link would feed the document its own output`;
    }
    if (provenance.depth > options.depth) {
      return `${local} crossed ${provenance.depth} links, more than this host's limit of ${options.depth}, so a chain of composites may be feeding back into itself`;
    }
    return undefined;
  };

  /**
   * Reads the link's names from `binding` and installs the samples, or refuses them.
   * Each read keeps its sample in the spool under the link's execution, so a read
   * that fails, an interruption, or a commit that refuses a sample, as for a cycle or a
   * revision that moved, releases every sample the link does not hold.
   */
  const commit = (link: Link, names: ReadonlyArray<Wanted>, binding: Sources.Binding) =>
    Effect.forEach(names, (wanted) => transfer(link, wanted, binding)).pipe(
      Effect.flatMap((values) =>
        permit.withPermits(1)(Effect.uninterruptible(install(link, values))),
      ),
      Effect.onError(() =>
        options.spool.release(Results.owner(link.execution.id), held(link)),
      ),
    );

  /** The digests of the samples the link's names hold. */
  const held = (link: Link) =>
    new Set(
      [...link.names.values()].flatMap((name) =>
        name.samples.map((sample) => sample.digest),
      ),
    );

  const install = Effect.fnUntraced(function* (
    link: Link,
    values: ReadonlyArray<Effect.Success<ReturnType<typeof transfer>>>,
  ) {
    const binding = link.binding;
    if (!binding || !current(link)) {
      return yield* problem("The link changed during its read");
    }
    const checked = [];
    for (const value of values) {
      const { sampled, local } = value;
      const v = Sources.variable(binding, sampled.variable.name);
      // A refresh takes only the names that moved, so its samples belong beside the
      // others only at the revisions it saw them all at.
      if (
        binding.session.state.runtime?.id !== sampled.generation ||
        !Scratch.same(v?.revision, sampled.source_revision) ||
        !Scratch.same(
          value.revision ?? sampled.source_revision,
          sampled.source_revision,
        )
      ) {
        return yield* problem("The source revision moved before commit", "moved");
      }
      const sourceCell = binding.session.state.executions.get(
        sampled.variable.execution_id,
      )?.cell_id;
      const provenance = Sources.provenance(
        binding,
        sampled.variable.name,
        sampled.source_revision,
      );
      if (provenance === undefined) {
        return yield* problem("The source's provenance moved before commit", "moved");
      }
      const refused = refusal(link, local, provenance);
      if (refused !== undefined) {
        link.status = "cyclic";
        link.message = refused;
        yield* options.publish;
        return yield* new LinkError({ kind: "link-cycle", message: refused, local });
      }
      checked.push({ ...value, sourceCell, provenance });
    }
    const readers = new Set<Protocol.CellId>();
    /** The local revisions the readers have yet to read. */
    const fresh: Array<string> = [];
    for (const { local, sampled, sourceCell, provenance } of checked) {
      const blob = sampled.blob;
      const name = link.names.get(local) ?? blank(sampled.variable.name);
      const previous = name.samples.at(-1);
      const bound = results.binding(local);
      const updated = bound?.execution === link.execution.id;
      const same = updated && previous?.digest === blob.digest;
      const update = updated ? bound.revision.update + (same ? 0 : 1) : 0;
      const localRevision = { execution_id: link.execution.id, update };
      results.file(local, localRevision, blob.digest, sampled.ms);
      if (!same) {
        const info = {
          name: local,
          type: sampled.variable.type,
          preview: sampled.variable.preview,
        };
        yield* updated
          ? results.update(info, update)
          : results.bind(link.execution, info);
      }
      const sample: Sample = {
        local_revision: localRevision,
        source_revision: sampled.source_revision,
        digest: blob.digest,
        captured_at: sampled.captured_at,
        capture: sampled.capture,
        ancestry: provenance.ancestry,
        depth: provenance.depth,
      };
      if (sourceCell) {
        link.producers.set(local, {
          cell: sourceCell,
          execution: sampled.variable.execution_id,
        });
      }
      link.names.set(local, {
        source: name.source,
        state: "held",
        freshness: provenance.freshness,
        samples: [
          ...name.samples.filter((old) => {
            if (old.local_revision.update === localRevision.update) {
              return false;
            }
            if (read(local, old)) {
              return true;
            }
            results.discard(local, old.local_revision);
            return false;
          }),
          sample,
        ],
      });
      if (!same) {
        // The run that made the link plans the readers of its first samples itself.
        if (!link.running) {
          for (const cell of options.readers(link.cell.id, local)) {
            readers.add(cell);
          }
          fresh.push(revisionOf(local, localRevision));
        }
      }
    }
    yield* options.spool.release(Results.owner(link.execution.id), held(link));
    link.status = "resolved";
    link.message = null;
    link.generation = binding.session.state.runtime?.id;
    committed.set(link.cell.id, identity(binding));
    const code = codeOf(binding);
    if (options.context.updateConfig) {
      yield* options.context.updateConfig((document) => {
        if (
          document.cells.get(link.cell.id)?.code_fingerprint !==
          link.cell.code_fingerprint
        ) {
          return undefined;
        }
        const saved = expectations(document);
        const previous = expected(saved[link.cell.id]);
        if (
          Result.isSuccess(previous) &&
          previous.success.host === binding.grant.name &&
          previous.success.code === code &&
          previous.success.fingerprint === link.cell.code_fingerprint
        ) {
          return undefined;
        }
        const entries = Object.entries(saved).filter(([id]) => document.cells.has(id));
        return {
          ...document.appConfig,
          "mori.links": {
            ...Object.fromEntries(entries),
            [link.cell.id]: {
              fingerprint: link.cell.code_fingerprint,
              host: binding.grant.name,
              code,
            },
          },
        };
      });
    }
    yield* options.publish;
    if (options.autorun && readers.size) {
      yield* ask(link, "readers", { key: fresh.join(" "), cells: [...readers] });
    }
  });

  /**
   * Runs a link cell: resolves its source, waits for the source to bind and trace every
   * name, and commits the first samples. A link that fails stays, so it can run again
   * once its source binds what it lacked. A cancelled one ends.
   */
  const run = Effect.fnUntraced(function* (
    cell: Document.Cell,
    runtime: Protocol.RuntimeId,
    execution: Results.Execution,
  ) {
    const definition = Grammar.link(Grammar.parse(cell.code));
    if (typeof definition === "string") {
      return yield* problem(definition);
    }
    const link: Link = {
      cell,
      definition,
      runtime,
      execution,
      running: true,
      refreshing: "idle",
      retry: { waiting: false, wait: shortest },
      refused: { waiting: false, wait: shortest, revisions: "" },
      unread: false,
      status: "resolving",
      message: null,
      names: new Map(
        [...definition.names].map(([local, source]) => [local, blank(source)]),
      ),
      producers: new Map(),
      waiting: new Set(),
      owed: { link: Rerun.initial, readers: Rerun.initial },
    };
    yield* permit.withPermits(1)(
      Effect.sync(() => {
        const previous = links.get(cell.id);
        if (previous) {
          clear(previous);
        }
        links.set(cell.id, link);
      }),
    );
    yield* settle(link).pipe(
      Trace.span("Link.run", { cell_id: cell.id, execution_id: execution.id }),
      Effect.onInterrupt(() =>
        Effect.andThen(
          Effect.sync(() => clear(link)),
          options.publish,
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          link.running = false;
          changed();
        }),
      ),
    );
  });

  const settle = Effect.fnUntraced(function* (link: Link) {
    const { definition } = link;
    yield* options.publish;
    // A resolve that throws, as when the source catalog's stream failed, settles the
    // link disconnected with the failure.
    const resolved = yield* attach(link).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          status: "disconnected" as const,
          message: describe(error),
        }),
      ),
    );
    link.status = resolved.status;
    if (resolved.status !== "resolved") {
      link.message = resolved.message;
      awaitNames(link);
      yield* options.publish;
      return yield* problem(resolved.message);
    }
    const binding = resolved.binding;
    if (replaced(options.document(), link, binding)) {
      link.status = "replaced";
      link.message = replacedMessage;
      // The source may yet come to hold the code the link expects, as an undone edit does.
      awaitNames(link);
      yield* options.publish;
      return yield* problem(link.message);
    }
    const names = [...definition.names].map(([local, source]) => ({ local, source }));
    const sources = names.map(({ source }) => source);
    const read = Sources.prepare(binding, sources, reader).pipe(
      Effect.andThen(Sources.traced(binding, sources, reader)),
      Effect.mapError((error) => problem(error)),
      Effect.andThen(commit(link, names, binding)),
    );
    let result = yield* Effect.result(read);

    // A source that moved between two reads is read again for every name, twice at most.
    for (let again = 0; again < 2; again++) {
      if (Result.isSuccess(result) || result.failure.kind !== "moved") {
        break;
      }
      result = yield* Sources.settled(
        binding,
        sources,
        reader,
        result.failure.tried,
      ).pipe(
        Effect.mapError((error) => problem(error)),
        Effect.andThen(read),
        Effect.result,
      );
    }
    if (Result.isFailure(result)) {
      const { kind } = result.failure;
      // A source that kept moving still binds the names, and the link runs again for them.
      awaitNames(link, kind === "moved" ? undefined : binding);

      if (kind === "link" && link.waiting.size === 0) {
        yield* rerunLater(link);
      }

      return yield* result.failure;
    }
    reruns.delete(link.cell.id);
  });

  /** Has the cell of a link whose run could not read its source run again after a wait. */
  const rerunLater = (link: Link) => {
    const { id } = link.cell;
    const backoff = reruns.get(id) ?? { waiting: false, wait: shortest };

    link.unread = true;
    reruns.set(id, backoff);

    // The cell may have run again meanwhile, so the wait ends for the link it has then.
    return later(backoff, () => {
      const now = links.get(id);

      if (now?.unread === true) {
        now.unread = false;
        awaitNames(now);
      }
    });
  };

  /**
   * Has the link run again for each name, or for those `binding` does not bind now, or
   * binds before the source published where the value comes from.
   */
  const awaitNames = (link: Link, binding?: Sources.Binding) => {
    for (const source of link.definition.names.values()) {
      const bound = binding && Sources.variable(binding, source);

      if (
        binding === undefined ||
        bound === undefined ||
        Sources.provenance(binding, source, bound.revision) === undefined
      ) {
        link.waiting.add(source);
      }
    }
  };

  /**
   * Asks the notebook for a run the link owes, after recording `want` when one is
   * given. The run the notebook admits serves the want once it completes, which wakes
   * the links, so a want for newer revisions that waited on it is asked for next.
   */
  const ask = Effect.fnUntraced(function* (
    link: Link,
    which: keyof Link["owed"],
    want?: Rerun.Want,
  ) {
    const schedule = options.context.schedule;
    if (schedule === undefined) {
      return;
    }
    const advance = (event: Rerun.Event) => {
      const [state, request] = Rerun.step(link.owed[which], event);
      link.owed[which] = state;
      return request;
    };
    if (want !== undefined) {
      advance({ _tag: "Wanted", want });
    }
    const request = advance({ _tag: "Refreshed" });
    if (request === null) {
      return;
    }
    const scheduled = yield* schedule(
      link.runtime,
      options.document().version,
      request.cells.map((cell) => Protocol.Schemas.CellId.make(cell)),
    ).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (exit._tag === "Failure") {
            advance({ _tag: "Failed" });
          }
        }),
      ),
    );
    advance({ _tag: "Answered", run: scheduled?.runId ?? null });
    if (scheduled === null) {
      return;
    }
    yield* scheduled.completed.pipe(
      Effect.andThen(
        Effect.sync(() => {
          advance({ _tag: "Completed", run: scheduled.runId });
          changed();
        }),
      ),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  });

  /** Drops the older samples of a live link that no result reads any more. */
  const trim = Effect.fnUntraced(function* (link: Link) {
    let dropped = false;
    for (const [local, name] of link.names) {
      const samples = name.samples.filter((sample, index) => {
        const kept = index === name.samples.length - 1 || read(local, sample);
        if (!kept) {
          results.discard(local, sample.local_revision);
        }
        return kept;
      });
      if (samples.length < name.samples.length) {
        dropped = true;
        link.names.set(local, { ...name, samples });
      }
    }
    if (dropped) {
      yield* options.spool.release(Results.owner(link.execution.id), held(link));
    }
  });

  /**
   * Whether the link has no source to follow: it never resolved one, the notebook left
   * its host or its path, or its stream ended for good, as one of a restarted host does.
   * A stream that is still connecting may yet return to the same notebook.
   */
  const lost = ({ binding }: Link) =>
    binding === undefined ||
    binding.session.state.status === "closed" ||
    (!binding.admitted() && binding.session.state.status === "connected");

  /**
   * Resolves the locator of a link that lost its source again. A source that did not
   * answer is asked again after a wait that doubles up to 30 seconds. One whose catalog
   * lists no such notebook wakes the links when the catalog changes.
   */
  const recover = Effect.fnUntraced(function* (link: Link) {
    const { retry } = link;
    if (retry.waiting) {
      return;
    }
    const result = yield* Effect.result(attach(link));
    if (Result.isSuccess(result)) {
      const resolution = result.success;
      retry.wait = shortest;
      link.status = resolution.status;
      link.message = resolution.status === "resolved" ? null : resolution.message;
      return;
    }
    link.status = "disconnected";
    link.message = describe(result.failure);
    yield* later(retry);
  });

  /**
   * Does `work` and wakes the links once `backoff` has waited, and doubles its next wait.
   * It never gives up, since a source that recovers and stays quiet would not wake the
   * links itself.
   */
  const later = (backoff: Backoff, work: () => void = () => {}) =>
    Effect.suspend(() => {
      if (backoff.waiting) {
        return Effect.void;
      }
      const { wait } = backoff;

      backoff.waiting = true;
      backoff.wait = Math.min(wait * 2, longest);

      return Effect.sync(() => {
        backoff.waiting = false;
        work();
        changed();
      }).pipe(Effect.delay(wait), Effect.forkIn(scope), Effect.asVoid);
    });

  const refresh = Effect.fnUntraced(function* (link: Link) {
    if (!current(link)) {
      return clear(link);
    }
    yield* trim(link);
    const before = link.binding;
    if (lost(link)) {
      yield* recover(link);
      if (!current(link)) {
        return clear(link);
      }
    }
    const binding = link.binding;
    if (!binding) {
      return;
    }
    const state = binding.session.state;
    const connected =
      binding.admitted() && state.status === "connected" && state.phase === "live";
    if (
      binding !== before ||
      link.status === "replaced" ||
      (connected &&
        link.generation &&
        state.runtime &&
        state.runtime.id !== link.generation)
    ) {
      if (replaced(options.document(), link, binding)) {
        link.status = "replaced";
        link.message = replacedMessage;
        return;
      }
      committed.set(link.cell.id, identity(binding));
    }
    // A refused sample keeps the link cyclic until a later sample commits.
    if (!connected) {
      link.status = "disconnected";
      link.message = "The source is not connected";
    } else if (link.status !== "cyclic") {
      link.status = "resolved";
      link.message = null;
    }
    /** The source revisions the link lacks, which its own cell has to run again for. */
    const lacking: Array<string> = [];
    /** The names whose source revision moved, which one commit takes together. */
    const moved: Array<Wanted> = [];
    /** Whether the source is still evaluating a name of the link. */
    let evaluating = false;
    for (const [local, name] of link.names) {
      const held = name.samples.at(-1);
      if (!held) {
        const status = !connected
          ? "disconnected"
          : state.runtime?.state.status === "ended"
            ? "ended"
            : "unbound";
        link.names.set(local, {
          ...name,
          state: status,
          freshness: status === "unbound" ? "unbound" : "unknown",
        });
        const bound = Sources.variable(binding, name.source);
        // A link that ran before its source bound a name runs again once the source
        // binds it, so running the source is enough to fill the link.
        if (
          link.waiting.has(name.source) &&
          bound !== undefined &&
          Sources.provenance(binding, name.source, bound.revision) !== undefined &&
          options.autorun
        ) {
          lacking.push(revisionOf(name.source, bound.revision));
        }
        continue;
      }
      const v = Sources.variable(binding, name.source);
      if (!connected || !v) {
        const lastProducer = link.producers.get(local);
        const producer =
          lastProducer &&
          Freshness.cellExecutions(state.executions).current.get(lastProducer.cell);
        // A run is already visible when the old binding leaves, even before its
        // successor is queued. A completed successor can settle the name at once.
        const pending =
          lastProducer &&
          state.cells.has(lastProducer.cell) &&
          ((producer && producer.state.status !== "completed") ||
            ((!producer || producer.id === lastProducer.execution) &&
              [...state.runs.values()].some(
                (run) =>
                  run.runtime_id === state.runtime?.id &&
                  run.state.status !== "completed",
              )));
        const status = !connected
          ? "disconnected"
          : !state.runtime || state.runtime.state.status === "ended"
            ? "ended"
            : pending
              ? "pending"
              : "unbound";
        if (status === "unbound") {
          yield* results.unbind(local, link.execution.id);
        }
        evaluating ||= status === "pending";
        link.names.set(local, {
          ...name,
          state: status,
          freshness: status === "unbound" ? "unbound" : "unknown",
        });
      } else if (results.binding(local) === undefined) {
        lacking.push(revisionOf(name.source, v.revision));
      } else if (
        !Scratch.same(v.revision, held.source_revision) ||
        name.state === "unbound"
      ) {
        // A moved revision waits for a later refresh until its provenance is published.
        if (Sources.provenance(binding, name.source, v.revision) !== undefined) {
          moved.push({ local, source: name.source, revision: v.revision });
        } else if (Sources.running(state)) {
          evaluating = true;
          link.names.set(local, { ...name, state: "pending", freshness: "unknown" });
        }
      } else {
        link.names.set(local, {
          ...name,
          state: "held",
          freshness:
            Sources.provenance(binding, name.source, v.revision)?.freshness ??
            name.freshness,
        });
      }
    }
    if (evaluating) {
      // Its readers run once for one change of the source, so the names move together.
      for (const { local } of moved) {
        const name = link.names.get(local);
        if (name !== undefined) {
          link.names.set(local, { ...name, state: "pending", freshness: "unknown" });
        }
      }
    } else if (moved.length > 0) {
      yield* advance(link, moved, binding);
      if (!current(link)) {
        return clear(link);
      }
    }
    yield* ask(
      link,
      "link",
      lacking.length > 0
        ? { key: lacking.join(" "), cells: [link.cell.id] }
        : undefined,
    );
    const { readers } = link.owed;
    if (
      readers._tag === "Owed" &&
      readers.want.cells.every((id) => upToDate(link, id))
    ) {
      link.owed.readers = Rerun.step(readers, { _tag: "Read" })[0];
    }
    yield* ask(link, "readers");
  });

  /** Whether the latest result of `cell` read the revisions the link's names hold now. */
  const upToDate = (link: Link, cell: string) => {
    const state = results.latest(cell)?.state;
    if (state?.status !== "completed") {
      return false;
    }
    const reads = [...link.names.keys()].flatMap((local) => {
      const read = state.dependsOn[local];
      return read === undefined
        ? []
        : [Scratch.same(read ?? undefined, results.binding(local)?.revision)];
    });
    return reads.length > 0 && reads.every(Boolean);
  };

  /**
   * Commits the names whose source moved, all at once. When the link can't take one of
   * them, such as one that would feed the notebook its own output or a value its source
   * can't send, the others still move together.
   * A commit that failed is tried again until it succeeds, at growing intervals.
   */
  const advance = Effect.fnUntraced(function* (
    link: Link,
    moved: ReadonlyArray<Wanted>,
    binding: Sources.Binding,
  ) {
    const revisions = moved
      .map(({ source, revision }) => revision && revisionOf(source, revision))
      .join(" ");
    const { refused } = link;
    if (refused.revisions !== revisions) {
      refused.revisions = revisions;
      refused.wait = shortest;
    }
    const failures: Array<LinkError> = [];
    let left = moved;

    // A name the link can't take at this revision leaves the others to move without it.
    // Any other failure holds all of them back, since they belong to one state.
    while (left.length > 0) {
      const result = yield* Effect.result(commit(link, left, binding));

      if (!current(link)) {
        return;
      }
      if (Result.isSuccess(result)) {
        break;
      }
      const { kind, local } = result.failure;

      failures.push(result.failure);
      if (kind === "moved" || kind === "link" || local === undefined) {
        break;
      }
      left = left.filter((name) => name.local !== local);
    }

    let again = false;
    for (const { kind, message, local } of failures) {
      if (kind === "link-cycle") {
        link.status = "cyclic";
        link.message = message;
        continue;
      }
      again = true;
      const name = local === undefined ? undefined : link.names.get(local);
      if (kind !== "moved") {
        link.message ??= message;
        if (local !== undefined && name !== undefined) {
          link.names.set(local, {
            ...name,
            state: "disconnected",
            freshness: "unknown",
          });
        }
      }
    }
    if (again) {
      yield* later(refused);
    }
  });

  /**
   * Refreshes a link on a fiber of its own, so a source that is slow to answer holds up
   * no other link. A wake that finds a refresh under way has it start over once it ends.
   */
  const follow = Effect.fnUntraced(function* (link: Link) {
    if (link.refreshing !== "idle") {
      link.refreshing = "again";
      return;
    }
    link.refreshing = "busy";
    yield* refresh(link).pipe(
      Effect.andThen(options.publish),
      // A refresh that broke leaves the link as it stood, and another one follows.
      Effect.catchDefect((defect) =>
        Effect.logError("mori.link.refresh_failed", Cause.die(defect)).pipe(
          Effect.annotateLogs({
            notebook_id: options.context.notebookId,
            cell_id: link.cell.id,
          }),
          Effect.andThen(later(link.refused)),
        ),
      ),
      Effect.repeat({
        while: () => {
          const again = link.refreshing === "again" && !link.running;
          link.refreshing = again ? "busy" : "idle";
          return again;
        },
      }),
      Effect.forkIn(scope),
    );
  });
  /** Refreshes every link that is not running, and drops what no cell or result needs. */
  const pass = Effect.gen(function* () {
    const { cells } = options.document();
    for (const id of committed.keys()) {
      if (!cells.has(Protocol.Schemas.CellId.make(id))) {
        committed.delete(id);
      }
    }
    for (const id of reruns.keys()) {
      if (!cells.has(Protocol.Schemas.CellId.make(id))) {
        reruns.delete(id);
      }
    }
    for (const id of past.keys()) {
      prune(id);
      if (!cells.has(Protocol.Schemas.CellId.make(id))) {
        past.delete(id);
      }
    }
    for (const link of links.values()) {
      if (!link.running) {
        yield* follow(link);
      }
    }
    yield* options.publish;
  });
  yield* Queue.take(wake).pipe(Effect.andThen(pass), Effect.forever, Effect.forkScoped);
  return {
    state,
    run,
    changed,
    /** Ends every link and forgets its samples, as a runtime does when it ends. */
    reset: () => {
      for (const link of links.values()) {
        link.binding?.close();
      }
      links.clear();
      past.clear();
    },
  };
});
type StateMap = Protocol.Links["links"];
