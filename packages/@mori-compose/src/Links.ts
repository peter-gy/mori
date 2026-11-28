/** Tracks granted notebook bindings and commits samples to the composite spool.
 * @module
 */
import * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import type * as Protocol from "@mori/core/Protocol";
import * as Freshness from "@mori/clients/Freshness";
import { Effect, Queue, Semaphore, Schema, Result } from "effect";
import * as Grammar from "./Grammar.ts";
import * as Sources from "./Sources.ts";
import type * as Spool from "./Spool.ts";

type State = Protocol.Composite["links"][string];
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
  queued?: boolean;
  status: State["status"];
  readonly names: Map<string, Name>;
  readonly sourceCells: Map<string, string>;
}
export interface Options {
  readonly sources: Sources.Sources;
  readonly spool: Spool.Spool;
  readonly context: Backend.Context;
  readonly document: () => Document.State;
  readonly runtime: () => Protocol.RuntimeId | undefined;
  readonly publish: Effect.Effect<void>;
  readonly revisions: Map<string, Protocol.Revision>;
  readonly capture: (name: string, revision: Protocol.Revision, digest: string) => void;
  readonly referenced: (name: string, revision: Protocol.Revision) => boolean;
  readonly discard: (name: string, revision: Protocol.Revision) => void;
  readonly readers: (cell: string, name: string) => ReadonlyArray<Protocol.CellId>;
  readonly autorun: boolean;
}
const problem = (cause: unknown) =>
  new Backend.BackendError({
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
  document_etag: Schema.String,
});
const expected = Schema.decodeUnknownResult(Expected);
function expectations(document: Document.State) {
  const saved = document.appConfig["mori.links"];
  return Schema.is(Schema.Record(Schema.String, Schema.Json))(saved) ? saved : {};
}
function replaced(document: Document.State, link: Link, binding: Sources.Binding) {
  const saved = expected(expectations(document)[link.cell.id]);
  return (
    Result.isSuccess(saved) &&
    saved.success.fingerprint === link.cell.code_fingerprint &&
    (saved.success.host !== binding.grant.name ||
      saved.success.document_etag !== binding.session.state.document?.etag)
  );
}
export const make = Effect.fnUntraced(function* (options: Options) {
  const links = new Map<string, Link>();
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
          host: binding?.grant.name ?? null,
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

  const transfer = Effect.fnUntraced(function* (
    link: Link,
    local: string,
    source: string,
    binding: Sources.Binding,
  ) {
    const sampled = yield* Effect.tryPromise({
      try: (signal) => Sources.sample(binding, source, signal),
      catch: problem,
    });
    const target = { notebookId: "link-" + crypto.randomUUID(), name: local };
    const spool = options.spool;
    const take =
      sampled.encoding === "arrow"
        ? spool.engine.captureTable?.({ ...target, chunks: sampled.chunks })
        : spool.engine.capture({
            ...target,
            json: Buffer.concat(sampled.chunks).toString("utf8"),
          });
    if (!take) {
      return yield* problem("The spool cannot import this encoding");
    }
    const owner = "revision:" + link.execution;
    const blob = yield* take.pipe(
      Effect.flatMap((media) => spool.adopt(target.notebookId, local, media, owner)),
      Effect.ensuring(spool.settle(target.notebookId)),
      Effect.mapError((error) => problem(error.message)),
    );
    return { sampled, blob, local };
  });

  const commit = Effect.fnUntraced(function* (
    link: Link,
    values: ReadonlyArray<Effect.Success<ReturnType<typeof transfer>>>,
    initial: boolean,
  ) {
    const binding = link.binding;
    if (!binding || !current(link)) {
      return yield* problem("The link changed during its read");
    }
    for (const { sampled } of values) {
      const v = Sources.variable(binding, sampled.variable.name);
      if (
        binding.session.state.runtime?.id !== sampled.generation ||
        v?.revision.execution_id !== sampled.source_revision.execution_id ||
        v.revision.update !== sampled.source_revision.update
      ) {
        return yield* problem("The source revision moved before commit");
      }
    }
    const readers = new Set<Protocol.CellId>();
    for (const { local, sampled, blob } of values) {
      const name = link.names.get(local) ?? blank(sampled.variable.name);
      const previous = name.samples.at(-1);
      const bound = options.revisions.get(local);
      const updated = bound?.execution_id === link.execution;
      const same = updated && previous?.digest === blob.digest;
      const localRevision = {
        execution_id: link.execution,
        update: updated ? bound.update + (same ? 0 : 1) : 0,
      };
      options.capture(local, localRevision, blob.digest);
      options.revisions.set(local, localRevision);
      const sample: Sample = {
        local_revision: localRevision,
        source_revision: sampled.source_revision,
        digest: blob.digest,
        captured_at: sampled.captured_at,
        capture: sampled.capture,
      };
      const sourceCell = binding.session.state.executions.get(
        sampled.variable.execution_id,
      )?.cell_id;
      if (sourceCell) {
        link.sourceCells.set(local, sourceCell);
      }
      const fresh = sourceCell
        ? Freshness.compute(binding.session.state).get(sourceCell)?.status
        : undefined;
      link.names.set(local, {
        source: name.source,
        state: "held",
        freshness: fresh === "current" || fresh === "outdated" ? fresh : "unknown",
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
        }
      }
    }
    const retained = new Set(
      [...link.names.values()].flatMap((name) =>
        name.samples.map((sample) => sample.digest),
      ),
    );
    yield* options.spool.release("revision:" + link.execution, retained);
    link.status = "resolved";
    link.generation = binding.session.state.runtime?.id;
    const etag = binding.session.state.document?.etag;
    if (etag && options.context.updateConfig) {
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
          previous.success.document_etag === etag &&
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
              document_etag: etag,
            },
          },
        };
      });
    }
    yield* options.publish;
    if (options.autorun && readers.size) {
      yield* (
        options.context.schedule?.(link.runtime, options.document().etag, [
          ...readers,
        ]) ?? Effect.void
      );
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
      names: new Map(
        [...definition.names].map(([local, source]) => [local, blank(source)]),
      ),
      sourceCells: new Map(),
    };
    links.set(cell.id, link);
    yield* options.publish;
    const resolved = yield* Effect.tryPromise({
      try: (signal) => options.sources.resolve(definition.locator, changed, signal),
      catch: problem,
    });
    link.status = resolved.status;
    if (resolved.status !== "resolved") {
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
      yield* options.publish;
      return yield* problem(
        "The source document changed. Edit the link to confirm the binding.",
      );
    }
    const values = yield* Effect.forEach([...definition.names], ([local, source]) =>
      transfer(link, local, source, resolved.binding),
    );
    yield* Effect.uninterruptible(commit(link, values, true));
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
          catch: problem,
        }),
      );
      if (Result.isSuccess(result) && result.success.status === "resolved") {
        const replacement = result.success.binding;
        binding.close();
        binding = replacement;
        link.binding = replacement;
        if (replaced(options.document(), link, replacement)) {
          link.status = "replaced";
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
      yield* options.publish;
      return;
    }
    link.status = connected ? "resolved" : "disconnected";
    for (const [local, name] of link.names) {
      const held = name.samples.at(-1);
      if (!held) {
        const status = !connected
          ? "disconnected"
          : !state.runtime || state.runtime.state.status === "ended"
            ? "ended"
            : "unbound";
        link.names.set(local, {
          ...name,
          state: status,
          freshness: status === "unbound" ? "unbound" : "unknown",
        });
        continue;
      }
      const v = Sources.variable(binding, name.source);
      if (!connected || !v) {
        const cell = link.sourceCells.get(local);
        const replaced = state.executions.get(held.source_revision.execution_id);
        const producer = cell
          ? Freshness.latestExecutions(state.executions).get(cell)
          : undefined;
        const pending =
          cell &&
          state.cells.has(cell) &&
          !replaced &&
          producer?.state.status !== "completed";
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
      } else if (!options.revisions.has(local) && options.context.schedule) {
        if (!link.queued) {
          link.queued = true;
          yield* options.context.schedule(link.runtime, options.document().etag, [
            link.cell.id,
          ]);
        }
      } else if (
        v.revision.execution_id !== held.source_revision.execution_id ||
        v.revision.update !== held.source_revision.update ||
        name.state === "unbound"
      ) {
        const result = yield* Effect.result(
          transfer(link, local, name.source, binding).pipe(
            Effect.flatMap((value) =>
              Effect.uninterruptible(commit(link, [value], false)),
            ),
          ),
        );
        if (result._tag === "Failure") {
          link.names.set(local, {
            ...name,
            state: "disconnected",
            freshness: "unknown",
          });
        }
      } else {
        const cell = link.sourceCells.get(local);
        const fresh = cell ? Freshness.compute(state).get(cell)?.status : undefined;
        link.names.set(local, {
          ...name,
          state: "held",
          freshness: fresh === "current" || fresh === "outdated" ? fresh : "unknown",
        });
      }
    }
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
type StateMap = Protocol.Composite["links"];
