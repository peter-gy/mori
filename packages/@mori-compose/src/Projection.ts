/**
 * One engine's projections of a composite notebook: the private notebooks that hold its
 * cells of that engine.
 *
 * The analysis projection holds the revision being analyzed, and the execution
 * projection holds one generation at a time for a child run. Both are opened on first
 * use and deleted with the composite notebook. {@link Projection.retire} deletes an
 * execution child's notebook early, and the next use opens a fresh one. A private id
 * encodes what it stands for, `c-`, `b-`, or `x-` before the hex of the public cell id
 * or the name, so no public cell can collide with a bridge or an export,
 * {@link Projection.owner} decodes each one, and no table of ids outlives the cells it
 * names.
 *
 * The coordinator is each projection's only writer. {@link Projection.write} reads the
 * child's document from its host and replaces it with one atomic edit whose changes
 * name the etags it read, and answers the etags the edit left.
 *
 * @module
 */
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import * as Trace from "@mori/core/Trace";
import { Effect, Exit, Scope, Semaphore } from "effect";
import * as Child from "./Child.ts";
import type * as Engines from "./internal/engines.ts";

/** What a private cell stands for. */
export type Owner =
  | { readonly kind: "cell"; readonly id: string }
  | { readonly kind: "bridge"; readonly name: string }
  | { readonly kind: "export"; readonly name: string };

/** A cell to write into a projection. */
export interface Entry {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly config: Protocol.CellConfig;
}

/** What a write left in the child: each cell's etag and the document's. */
interface Written {
  readonly etags: ReadonlyMap<string, string>;
  readonly document: string;
}

/** One engine's projections of one composite notebook. */
export interface Projection {
  readonly engine: Engines.Engine;
  /** The child analyses write to, opened on first use. */
  readonly analysis: Effect.Effect<Child.Child, Child.ChildError>;
  /** The child runs execute in, opened on first use. */
  readonly execution: Effect.Effect<Child.Child, Child.ChildError>;
  /** The execution child when one is open, without opening one. */
  readonly running: () => Child.Child | undefined;
  /**
   * Deletes an execution child's notebook, which ends every run in it, and the next
   * run opens a fresh child.
   */
  readonly retire: (child: Child.Child) => Effect.Effect<void>;
  /** The private id of a public cell. */
  readonly cell: (publicId: string) => string;
  /** The private id of the bridge for a foreign name. */
  readonly bridge: (name: string) => string;
  /** The private id of the export of a name. */
  readonly export: (name: string) => string;
  readonly owner: (privateId: string) => Owner | undefined;
  /** The code a child's document holds for the bridge of `name`. */
  readonly bridgeCode: (document: Child.Contents, name: string) => string | undefined;
  /** Replaces a child's document with `entries`, in order. */
  readonly write: (
    child: Child.Child,
    entries: ReadonlyArray<Entry>,
  ) => Effect.Effect<Written, Child.ChildError>;
}

/** How a projection opens its children. */
export interface Options {
  /** The composite notebook whose cells the children run. */
  readonly notebookId: string;
  readonly engine: Engines.Engine;
  readonly connection: Engines.Connection;
  /** Receives the execution child's records, under `locked`. */
  readonly observe: (record: Child.Record) => Effect.Effect<void>;
  /** Runs an effect under the coordinator's lock. */
  readonly locked: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}

const prefixes = { cell: "c", bridge: "b", export: "x" } as const;

/** The private id of what `owner` names. */
const privateId = (kind: Owner["kind"], value: string) =>
  `${prefixes[kind]}-${Buffer.from(value, "utf8").toString("hex")}`;

/** What a private id stands for, or undefined for an id no projection wrote. */
function ownerOf(id: string): Owner | undefined {
  const match = /^([cbx])-((?:[0-9a-f]{2})+)$/.exec(id);

  if (match === null) {
    return undefined;
  }

  const value = Buffer.from(match[2] ?? "", "hex").toString("utf8");

  switch (match[1]) {
    case "c":
      return { kind: "cell", id: value };
    case "b":
      return { kind: "bridge", name: value };
    default:
      return { kind: "export", name: value };
  }
}

const same = (a: Child.Cell, b: Entry) =>
  a.code === b.code &&
  a.name === b.name &&
  JSON.stringify(a.config) === JSON.stringify(b.config);

/** The changes that turn the document `known` into `entries`. */
function changesOf(known: Child.Contents, entries: ReadonlyArray<Entry>) {
  const wanted = new Set(entries.map((entry) => entry.id));
  const changes: Array<Protocol.Change> = [];

  for (const [id, cell] of known.cells) {
    if (!wanted.has(id)) {
      changes.push({
        kind: "delete_cell",
        id: Protocol.Schemas.CellId.make(cell.id),
        base_etag: cell.etag,
      });
    }
  }

  const kept = [...known.cells.keys()].filter((id) => wanted.has(id));
  const created: Array<string> = [];

  for (const entry of entries) {
    const cell = {
      id: Protocol.Schemas.CellId.make(entry.id),
      code: entry.code,
      name: entry.name,
      config: entry.config,
    };
    const current = known.cells.get(entry.id);

    if (current === undefined) {
      created.push(entry.id);
      changes.push({ kind: "create_cell", cell });
    } else if (!same(current, entry)) {
      changes.push({ kind: "replace_cell", base_etag: current.etag, cell });
    }
  }

  const order = entries.map((entry) => Protocol.Schemas.CellId.make(entry.id));

  if (JSON.stringify([...kept, ...created]) !== JSON.stringify(order)) {
    changes.push({ kind: "set_order", base_etag: known.orderEtag, order });
  }

  return changes;
}

/** Replaces a child's document with `entries` in one edit, answering the etags it left. */
const write = (child: Child.Child, entries: ReadonlyArray<Entry>) =>
  Effect.gen(function* () {
    const current = yield* child.document;
    const changes = changesOf(current, entries);
    const etags = (cells: Readonly<Record<string, { readonly etag: string } | null>>) =>
      new Map(
        entries.flatMap((entry) => {
          const etag = cells[entry.id]?.etag ?? current.cells.get(entry.id)?.etag;

          return etag === undefined ? [] : [[entry.id, etag] as const];
        }),
      );

    if (changes.length === 0) {
      return { etags: etags({}), document: current.etag };
    }

    const answer = yield* child.edit(changes);

    return { etags: etags(answer.cells), document: answer.document.etag };
  });

/** Makes one engine's projections. Their children close with the scope. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const scope = yield* Scope.Scope;
  const kind = options.engine.kind;

  /**
   * Opens a child on first use, and again after a failed open or a retirement, each in
   * a scope of its own.
   */
  const opened = Effect.fnUntraced(function* (
    observe: (record: Child.Record) => Effect.Effect<void>,
    locked: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>,
  ) {
    const once = yield* Semaphore.make(1);
    let held:
      | { readonly child: Child.Child; readonly scope: Scope.Closeable }
      | undefined;

    const get = once.withPermits(1)(
      Effect.suspend(() =>
        held !== undefined && !held.child.lost()
          ? Effect.succeed(held.child)
          : Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                // A child that lost records is removed, and a fresh one takes its place.
                if (held !== undefined) {
                  const lost = held.scope;

                  held = undefined;
                  yield* Scope.close(lost, Exit.void);
                }

                const own = yield* Scope.fork(scope);
                const opened = yield* restore(
                  Child.open(options.connection, {
                    name: Ids.make(`compose-${kind}`),
                    observe,
                    locked,
                  }),
                ).pipe(
                  Scope.provide(own),
                  Effect.onError(() => Scope.close(own, Exit.void)),
                  // The child serves later runs too, so what follows it belongs to none.
                  Trace.under(Trace.nobody, { notebook_id: options.notebookId }),
                  Trace.span("Child.open", { engine: kind }),
                );
                const child = Child.traced(opened, kind);

                held = { child, scope: own };

                return child;
              }),
            ),
      ),
    );

    const retire = (child: Child.Child) =>
      once.withPermits(1)(
        Effect.suspend(() => {
          if (held?.child !== child) {
            return Effect.void;
          }

          const own = held.scope;

          held = undefined;

          return Scope.close(own, Exit.void);
        }),
      );

    return { get, retire, held: () => held?.child };
  });

  const analysis = yield* opened(
    () => Effect.void,
    (effect) => effect,
  );
  const execution = yield* opened(options.observe, options.locked);

  const projection: Projection = {
    engine: options.engine,
    analysis: analysis.get,
    execution: execution.get,
    running: execution.held,
    retire: execution.retire,
    cell: (publicId) => privateId("cell", publicId),
    bridge: (name) => privateId("bridge", name),
    export: (name) => privateId("export", name),
    owner: ownerOf,
    bridgeCode: (document, name) => document.cells.get(privateId("bridge", name))?.code,
    write,
  };

  return projection;
});
