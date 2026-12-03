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
 * @module
 */
import * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as Freshness from "@mori/clients/Freshness";
import * as Crypto from "node:crypto";
import * as Session from "@mori/clients/Session";
import { Data, Effect, Queue, Scope, Semaphore, Schema, Result } from "effect";
import * as Grammar from "./Grammar.ts";
import * as Rerun from "./internal/rerun.ts";
import * as Sources from "./Sources.ts";
import type * as Spool from "./Spool.ts";

type State = Protocol.Links["links"][string];
type Name = State["names"][string];
type Sample = Name["samples"][number];
interface Link {
  readonly cell: Document.Cell;
  readonly definition: Grammar.Link;
  readonly runtime: Protocol.RuntimeId;
  readonly execution: Protocol.ExecutionId;
  readonly active: () => boolean;
  binding?: Sources.Binding;
  generation?: string | undefined;
  /** The runs the link owes: of its own cell, and of the cells that read its names. */
  readonly owed: { link: Rerun.State; readers: Rerun.State };
  /** The source names the source did not bind when the link ran. */
  readonly waiting: Set<string>;
  status: State["status"];
  message: string | null;
  readonly names: Map<string, Name>;
  readonly producers: Map<
    string,
    { readonly cell: string; readonly execution: string }
  >;
}

/** Why a link did not bind its names, with `link-cycle` for a sample that fed back. */
export class LinkError extends Data.TaggedError("LinkError")<{
  readonly kind: "link" | "link-cycle";
  readonly message: string;
}> {}

export interface Options {
  readonly sources: Sources.Sources;
  readonly spool: Spool.Spool;
  readonly context: Backend.Context;
  readonly document: () => Document.State;
  readonly runtime: () => Protocol.RuntimeId | undefined;
  readonly publish: Effect.Effect<void>;
  readonly revisions: Map<string, Protocol.Revision>;
  readonly capture: (
    name: string,
    revision: Protocol.Revision,
    digest: string,
    ms: number,
  ) => void;
  readonly referenced: (name: string, revision: Protocol.Revision) => boolean;
  readonly discard: (name: string, revision: Protocol.Revision) => void;
  readonly readers: (cell: string, name: string) => ReadonlyArray<Protocol.CellId>;
  /** The cells that read `name` from link `cell`, directly or through other cells. */
  readonly downstream: (cell: string, name: string) => ReadonlySet<string>;
  /** The composite host's instance, which names its cells in ancestry. */
  readonly instance: string;
  /** This notebook, which names its cells in ancestry. */
  readonly notebook: Protocol.NotebookId;
  /** The most links a sample may have crossed. */
  readonly depth: number;
  readonly autorun: boolean;
}
const problem = (cause: unknown, kind: LinkError["kind"] = "link") =>
  new LinkError({
    kind,
    message: cause instanceof Error ? cause.message : String(cause),
  });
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
/** Names a source revision of `name`, so a link recognizes a want it already served. */
const revisionOf = (
  name: string,
  revision: { readonly execution_id: string; readonly update: number },
) => `${name}@${revision.execution_id}:${revision.update}`;
/** The source notebook a binding names within one source host session. */
const identity = (binding: Sources.Binding) =>
  JSON.stringify([binding.grant.name, binding.notebook.id]);
/**
 * Waits until the source has published the provenance of every name it binds, which a
 * composite source does just after binding a revision and any source does once the
 * execution that bound it completes.
 */
const traced = (binding: Sources.Binding, names: ReadonlyArray<string>) =>
  Effect.callback<void>((resume) => {
    const known = () =>
      names.every((name) => {
        const v = Sources.variable(binding, name);
        return (
          v === undefined || Sources.provenance(binding, name, v.revision) !== undefined
        );
      });
    if (known()) {
      resume(Effect.void);
      return;
    }
    const detach = binding.session.subscribe(() => {
      if (known()) {
        detach();
        resume(Effect.void);
      }
    });
    return Effect.sync(detach);
  });

export const make = Effect.fnUntraced(function* (options: Options) {
  const scope = yield* Scope.Scope;
  const links = new Map<string, Link>();
  /** The source notebook each link cell last committed a sample of in this session. */
  const committed = new Map<string, string>();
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
  const permit = yield* Semaphore.make(1);
  const current = (link: Link) =>
    links.get(link.cell.id) === link &&
    options.runtime() === link.runtime &&
    options.document().cells.get(link.cell.id)?.code_fingerprint ===
      link.cell.code_fingerprint &&
    link.active();
  const clear = (link: Link) => {
    link.binding?.close();
    links.delete(link.cell.id);
  };
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const link of links.values()) {
        clear(link);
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
      const link = links.get(cell.id);
      const binding = link?.binding;
      output.push([
        cell.id,
        {
          locator: parsed.argument ?? "",
          status: link?.status ?? "unresolved",
          message: link?.message ?? null,
          grant: binding?.grant.name ?? null,
          notebook: binding?.notebook ?? null,
          names: link
            ? Object.fromEntries(link.names)
            : typeof definition === "string"
              ? {}
              : Object.fromEntries(
                  [...definition.names].map(([local, source]) => [
                    local,
                    blank(source),
                  ]),
                ),
        },
      ]);
    }
    return Object.fromEntries(output);
  };

  const transfer = (
    link: Link,
    local: string,
    source: string,
    binding: Sources.Binding,
  ) =>
    Sources.take(
      binding,
      source,
      local,
      options.spool,
      "revision:" + link.execution,
    ).pipe(
      Effect.map((sampled) => ({ sampled, local })),
      Effect.mapError((error) => problem(error)),
    );

  /** Why a sample of `local` with `provenance` would feed this notebook its own output. */
  const refusal = (link: Link, local: string, provenance: Sources.Provenance) => {
    const downstream = options.downstream(link.cell.id, local);
    const fed = provenance.ancestry.find(
      (ancestor) =>
        ancestor.host === options.instance &&
        ancestor.notebook_id === options.notebook &&
        (ancestor.cell_id === link.cell.id
          ? ancestor.name === local
          : downstream.has(ancestor.cell_id)),
    );
    if (fed !== undefined) {
      return `${local} derives from ${fed.cell_id === link.cell.id ? "this link" : `cell ${fed.cell_id}`} of this notebook, which reads the link, so the link would feed the notebook its own output`;
    }
    if (provenance.depth > options.depth) {
      return `${local} crossed ${provenance.depth} links, more than this host's limit of ${options.depth}, so a chain of composites may be feeding back into itself`;
    }
    return undefined;
  };

  /**
   * Installs sampled values as the link's names, or refuses them. Each sample was
   * adopted into the spool under the link's execution before the commit, so a commit
   * that refuses one, as for a cycle or a revision that moved, releases what the link
   * does not hold.
   */
  const commit = (
    link: Link,
    values: ReadonlyArray<Effect.Success<ReturnType<typeof transfer>>>,
    initial: boolean,
  ) =>
    install(link, values, initial).pipe(
      Effect.onError(() =>
        options.spool.release("revision:" + link.execution, held(link)),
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
    initial: boolean,
  ) {
    const binding = link.binding;
    if (!binding || !current(link)) {
      return yield* problem("The link changed during its read");
    }
    const checked = [];
    for (const value of values) {
      const { sampled, local } = value;
      const v = Sources.variable(binding, sampled.variable.name);
      if (
        binding.session.state.runtime?.id !== sampled.generation ||
        v?.revision.execution_id !== sampled.source_revision.execution_id ||
        v.revision.update !== sampled.source_revision.update
      ) {
        return yield* problem("The source revision moved before commit");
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
        return yield* problem("The source's provenance moved before commit");
      }
      const refused = refusal(link, local, provenance);
      if (refused !== undefined) {
        link.status = "cyclic";
        link.message = refused;
        yield* options.publish;
        return yield* problem(refused, "link-cycle");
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
      const bound = options.revisions.get(local);
      const updated = bound?.execution_id === link.execution;
      const same = updated && previous?.digest === blob.digest;
      const localRevision = {
        execution_id: link.execution,
        update: updated ? bound.update + (same ? 0 : 1) : 0,
      };
      options.capture(local, localRevision, blob.digest, sampled.ms);
      options.revisions.set(local, localRevision);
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
            if (options.referenced(local, old.local_revision)) {
              return true;
            }
            options.discard(local, old.local_revision);
            return false;
          }),
          sample,
        ],
      });
      if (!same) {
        const info = {
          name: local,
          type: sampled.variable.type,
          preview: sampled.variable.preview,
        };
        yield* options.context.report(
          updated
            ? Backend.Event.VariableUpdated({ ...info, runtimeId: link.runtime })
            : Backend.Event.VariableBound({ ...info, executionId: link.execution }),
        );
        if (!initial) {
          for (const reader of options.readers(link.cell.id, local)) {
            readers.add(reader);
          }
          fresh.push(revisionOf(local, localRevision));
        }
      }
    }
    yield* options.spool.release("revision:" + link.execution, held(link));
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

  const run = Effect.fnUntraced(function* (
    cell: Document.Cell,
    runtime: Protocol.RuntimeId,
    execution: Protocol.ExecutionId,
    active: () => boolean,
  ) {
    const definition = Grammar.link(Grammar.parse(cell.code));
    if (typeof definition === "string") {
      return yield* problem(definition);
    }
    const previous = links.get(cell.id);
    if (previous) {
      clear(previous);
    }
    const link: Link = {
      cell,
      definition,
      runtime,
      execution,
      active,
      status: "resolving",
      message: null,
      names: new Map(
        [...definition.names].map(([local, source]) => [local, blank(source)]),
      ),
      producers: new Map(),
      waiting: new Set(),
      owed: { link: Rerun.initial, readers: Rerun.initial },
    };
    links.set(cell.id, link);
    yield* options.publish;
    // A resolve that throws, as when the source catalog's stream failed, settles the
    // link disconnected with the failure.
    const resolved = yield* Effect.tryPromise({
      try: (signal) => options.sources.resolve(definition.locator, changed, signal),
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          status: "disconnected" as const,
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
    link.status = resolved.status;
    if (resolved.status !== "resolved") {
      link.message = resolved.message;
      yield* options.publish;
      return yield* problem(resolved.message);
    }
    link.binding = resolved.binding;
    if (!current(link)) {
      resolved.binding.close();
      return yield* problem("The link changed during resolution");
    }
    if (replaced(options.document(), link, resolved.binding)) {
      link.status = "replaced";
      link.message =
        "The source document changed. Edit the link to confirm the binding.";
      yield* options.publish;
      return yield* problem(link.message);
    }
    yield* Sources.prepare(resolved.binding, [...definition.names.values()]);
    yield* traced(resolved.binding, [...definition.names.values()]);
    for (const source of definition.names.values()) {
      if (Sources.variable(resolved.binding, source) === undefined) {
        link.waiting.add(source);
      }
    }
    const values = yield* Effect.forEach([...definition.names], ([local, source]) =>
      transfer(link, local, source, resolved.binding),
    );
    yield* Effect.uninterruptible(commit(link, values, true));
  });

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
    const run = yield* schedule(
      link.runtime,
      options.document().etag,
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
    advance({ _tag: "Answered", run });
    if (run === null) {
      return;
    }
    const completed = Effect.sync(() => {
      advance({ _tag: "Completed", run });
      changed();
    });
    const awaitRun = options.context.awaitRun;
    yield* awaitRun === undefined
      ? completed
      : awaitRun(run).pipe(
          Effect.andThen(completed),
          Effect.forkIn(scope),
          Effect.asVoid,
        );
  });

  const refresh = Effect.fnUntraced(function* (link: Link) {
    if (!current(link)) {
      clear(link);
      return;
    }
    let binding = link.binding;
    if (link.status === "replaced") {
      return;
    }
    if (
      binding &&
      !binding.admitted() &&
      binding.session.state.status === "connected"
    ) {
      const result = yield* Effect.result(
        Effect.tryPromise({
          try: (signal) =>
            options.sources.resolve(link.definition.locator, changed, signal),
          catch: (cause) => problem(cause),
        }),
      );
      if (Result.isSuccess(result) && result.success.status === "resolved") {
        const replacement = result.success.binding;
        binding.close();
        binding = replacement;
        link.binding = replacement;
        if (replaced(options.document(), link, replacement)) {
          link.status = "replaced";
          link.message =
            "The source document changed. Edit the link to confirm the binding.";
          yield* options.publish;
          return;
        }
      }
    }
    if (!binding) {
      return;
    }
    const state = binding.session.state;
    const connected =
      binding.admitted() && state.status === "connected" && state.phase === "live";
    if (
      connected &&
      link.generation &&
      state.runtime &&
      state.runtime.id !== link.generation &&
      replaced(options.document(), link, binding)
    ) {
      link.status = "replaced";
      link.message =
        "The source document changed. Edit the link to confirm the binding.";
      yield* options.publish;
      return;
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
        if (
          status === "unbound" &&
          options.revisions.get(local)?.execution_id === link.execution
        ) {
          options.revisions.delete(local);
          yield* options.context.report(
            Backend.Event.VariableUnbound({ runtimeId: link.runtime, name: local }),
          );
        }
        link.names.set(local, {
          ...name,
          state: status,
          freshness: status === "unbound" ? "unbound" : "unknown",
        });
      } else if (!options.revisions.has(local)) {
        lacking.push(revisionOf(name.source, v.revision));
      } else if (
        (v.revision.execution_id !== held.source_revision.execution_id ||
          v.revision.update !== held.source_revision.update ||
          name.state === "unbound") &&
        // A moved revision waits for a later refresh until its provenance is published.
        Sources.provenance(binding, name.source, v.revision) !== undefined
      ) {
        const result = yield* Effect.result(
          transfer(link, local, name.source, binding).pipe(
            Effect.flatMap((value) =>
              Effect.uninterruptible(commit(link, [value], false)),
            ),
          ),
        );
        if (Result.isFailure(result) && result.failure.kind !== "link-cycle") {
          link.names.set(local, {
            ...name,
            state: "disconnected",
            freshness: "unknown",
          });
        }
      } else if (
        v.revision.execution_id === held.source_revision.execution_id &&
        v.revision.update === held.source_revision.update &&
        name.state !== "unbound"
      ) {
        link.names.set(local, {
          ...name,
          state: "held",
          freshness:
            Sources.provenance(binding, name.source, v.revision)?.freshness ??
            name.freshness,
        });
      }
    }
    yield* ask(
      link,
      "link",
      lacking.length > 0
        ? { key: lacking.join(" "), cells: [link.cell.id] }
        : undefined,
    );
    yield* ask(link, "readers");
    yield* options.publish;
  });
  yield* Queue.take(wake).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        permit.withPermits(1)(
          Effect.forEach([...links.values()], refresh, { discard: true }),
        ),
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  );
  return {
    state,
    run: (...args: Parameters<typeof run>) => permit.withPermits(1)(run(...args)),
    changed,
    reset: () => {
      for (const link of links.values()) {
        clear(link);
      }
    },
  };
});
type StateMap = Protocol.Links["links"];
