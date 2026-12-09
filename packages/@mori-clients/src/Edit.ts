/**
 * Compiles synchronous cell edits against observed versions into one atomic edit request.
 *
 * Every mutation carries the `base_etag` of the observed cell or document order so stale
 * writes fail cleanly with `412 Precondition Failed` instead of overwriting concurrent
 * edits.
 *
 * @module
 */
import { Schemas } from "@mori/protocol/Schemas";
import type { CellConfig, CellOutput, DocumentOutput } from "@mori/protocol/Schemas";
import { Effect, Schema } from "effect";

/** An edit transaction violated a local precondition before reaching the host. */
export class InvalidEditError extends Schema.TaggedError<InvalidEditError>()(
  "InvalidEditError",
  { message: Schema.String },
) {}

/** Where an inserted cell goes relative to an existing or earlier-inserted cell. */
export interface Placement {
  readonly before?: string | undefined;
  readonly after?: string | undefined;
}

/** Fields to replace on an existing or newly created cell. */
export interface CellPatch {
  readonly code?: string | undefined;
  readonly name?: string | undefined;
  readonly config?: Partial<CellConfig> | undefined;
}

/** A new cell to add during a transaction. */
export interface InsertInput {
  readonly id?: string | undefined;
  readonly code: string;
  readonly name?: string | undefined;
  readonly config?: Partial<CellConfig> | undefined;
}

/** Operations recorded during one synchronous edit transaction. */
export interface Transaction {
  /** Updates an observed cell or a cell inserted earlier in this transaction. */
  update(cell: CellOutput | string, patch: CellPatch): void;
  /** Inserts a cell and returns its id, optionally placing it before or after an anchor. */
  insert(input: InsertInput, placement?: Placement): string;
  /** Removes an observed cell or cancels a cell inserted earlier in this transaction. */
  remove(cell: CellOutput | string): void;
  /** Sets the document's full cell order against an observed document version. */
  reorder(document: DocumentOutput, ids: ReadonlyArray<string>): void;
}

/** A synchronous callback that records edits on a {@link Transaction}. */
export type EditCallback = (tx: Transaction) => void;

const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Generates a 4-letter cell id that is not in `reserved`. */
export function createCellId(reserved: (id: string) => boolean): string {
  for (;;) {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    let id = "";
    for (const byte of bytes) {
      id += alphabet[byte % alphabet.length];
    }
    if (!reserved(id)) {
      return id;
    }
  }
}

const isThenable = (
  value: unknown,
): value is PromiseLike<unknown> & {
  readonly catch?: (onrejected: () => undefined) => void;
} =>
  typeof value === "object" &&
  value !== null &&
  "then" in value &&
  typeof value.then === "function";

const invalid = (message: string): never => {
  throw new InvalidEditError({ message });
};

/**
 * Runs `callback` synchronously and compiles its mutations into an atomic edit request.
 *
 * Throws {@link InvalidEditError} when the transaction violates a local constraint, such
 * as editing a deleted cell, supplying conflicting observed versions, passing an async
 * callback, or anchoring a placement to a missing cell.
 */
export function build(
  notebookId: string,
  reserved: ReadonlySet<string>,
  callback: EditCallback,
  document: DocumentOutput | null,
): typeof Schemas.EditRequest.Type {
  const knownIds = new Set(reserved);
  const changes = new Map<string, typeof Schemas.Change.Type>();
  let order: Extract<typeof Schemas.Change.Type, { kind: "set_order" }> | undefined;
  let active = true;
  const deleted = new Set<string>();
  const placements = new Map<string, Placement>();

  const check = () => {
    if (!active) {
      invalid("The transaction has ended.");
    }
  };

  const observed = (cell: CellOutput | string) => {
    check();
    if (typeof cell !== "string" && cell.notebook_id !== notebookId) {
      invalid("The cell belongs to another notebook.");
    }
    const key = typeof cell === "string" ? cell : cell.id;
    const previous = changes.get(key);
    if (previous?.kind === "delete_cell") {
      invalid("The cell was deleted in this transaction.");
    }
    if (typeof cell === "string" && previous?.kind !== "create_cell") {
      invalid("Only newly created cells can be edited by ID.");
    }
    if (
      typeof cell !== "string" &&
      (previous?.kind === "create_cell" ||
        (previous?.kind === "replace_cell" && previous.base_etag !== cell.etag))
    ) {
      invalid("Updates must use the same observed cell version.");
    }
    return { key, previous };
  };

  const transaction: Transaction = {
    update(cell, patch) {
      const { key, previous } = observed(cell);
      const base =
        previous?.kind === "replace_cell" || previous?.kind === "create_cell"
          ? previous.cell
          : typeof cell !== "string"
            ? cell
            : undefined;
      if (!base) {
        return invalid("The cell is unavailable.");
      }
      const code = patch.code ?? base.code;
      if (code === null) {
        return invalid("Supply code when the host withholds source.");
      }
      const configEntries = Object.entries(patch.config ?? {}).filter(
        ([, value]) => value !== undefined,
      );
      const input = Schema.decodeUnknownSync(Schemas.CellInput)({
        id: key,
        code,
        name: patch.name ?? base.name ?? "_",
        config: {
          ...base.config,
          ...Object.fromEntries(configEntries),
        },
      });
      if (typeof cell === "string") {
        changes.set(key, { kind: "create_cell", cell: input });
      } else {
        changes.set(key, {
          kind: "replace_cell",
          base_etag: Schemas.Etag.make(cell.etag),
          cell: input,
        });
      }
    },

    insert(input, placement = {}) {
      check();
      if (placement.before !== undefined && placement.after !== undefined) {
        invalid("Specify either before or after.");
      }
      const cellId = input.id ?? createCellId((candidate) => knownIds.has(candidate));
      if (changes.has(cellId)) {
        return invalid("The cell already exists in this transaction.");
      }
      knownIds.add(cellId);
      deleted.delete(cellId);

      const cell = Schema.decodeUnknownSync(Schemas.CellInput)(
        input.config === undefined
          ? { id: cellId, code: input.code, name: input.name ?? "_" }
          : {
              id: cellId,
              code: input.code,
              name: input.name ?? "_",
              config: input.config,
            },
      );
      changes.set(cellId, { kind: "create_cell", cell });
      if (placement.before !== undefined || placement.after !== undefined) {
        placements.set(cellId, placement);
      }
      return cellId;
    },

    remove(cell) {
      const { key, previous } = observed(cell);
      deleted.add(key);
      if (order) {
        order = { ...order, order: order.order.filter((id) => id !== key) };
      }
      if (previous?.kind === "create_cell") {
        placements.delete(key);
        changes.delete(key);
        return;
      }
      if (typeof cell === "string") {
        return invalid("The cell is unavailable.");
      }
      // Removing an updated cell discards its patch, while keeping the deletion after
      // any intervening insertions that anchored against the cell.
      changes.delete(key);
      changes.set(key, {
        kind: "delete_cell",
        id: Schemas.CellId.make(cell.id),
        base_etag: Schemas.Etag.make(cell.etag),
      });
    },

    reorder(targetDocument, ids) {
      check();
      if (targetDocument.notebook_id !== notebookId) {
        invalid("The document belongs to another notebook.");
      }
      if (new Set(ids).size !== ids.length) {
        invalid("The order contains duplicate cell IDs.");
      }
      order = {
        kind: "set_order",
        base_etag: Schemas.Etag.make(targetDocument.order_etag),
        order: ids.map((id) => Schemas.CellId.make(id)),
      };
    },
  };

  try {
    const returned: unknown = callback(transaction);
    if (isThenable(returned)) {
      if (typeof returned.catch === "function") {
        returned.catch(() => undefined);
      }
      invalid("The edit callback must be synchronous.");
    }
    if (order?.order.some((id) => deleted.has(id))) {
      invalid("The order contains a deleted cell.");
    }
    if (!order && placements.size > 0) {
      if (!document) {
        return invalid("Placing a cell requires an observed document order.");
      }
      const ids: Array<typeof Schemas.CellId.Type> = document.order.map((id) =>
        Schemas.CellId.make(id),
      );
      for (const change of changes.values()) {
        if (change.kind === "create_cell") {
          const placement = placements.get(change.cell.id);
          const anchor = placement?.before ?? placement?.after;
          if (anchor === undefined) {
            ids.push(change.cell.id);
          } else {
            const index = ids.indexOf(Schemas.CellId.make(anchor));
            if (index < 0) {
              return invalid("The placement anchor is unavailable.");
            }
            ids.splice(
              index + (placement?.after === undefined ? 0 : 1),
              0,
              change.cell.id,
            );
          }
        } else if (change.kind === "delete_cell") {
          const index = ids.indexOf(change.id);
          if (index >= 0) {
            ids.splice(index, 1);
          }
        }
      }
      order = {
        kind: "set_order",
        base_etag: Schemas.Etag.make(document.order_etag),
        order: ids,
      };
    }
    return { changes: [...changes.values(), ...(order ? [order] : [])] };
  } finally {
    active = false;
  }
}

/** Effect wrapper around {@link build} that surfaces {@link InvalidEditError} in the error channel. */
export const buildEffect = (
  notebookId: string,
  reserved: ReadonlySet<string>,
  callback: EditCallback,
  document: DocumentOutput | null,
): Effect.Effect<typeof Schemas.EditRequest.Type, InvalidEditError> =>
  Effect.try({
    try: () => build(notebookId, reserved, callback, document),
    catch: (error) =>
      Schema.is(InvalidEditError)(error)
        ? error
        : new InvalidEditError({
            message: error instanceof Error ? error.message : String(error),
          }),
  });
