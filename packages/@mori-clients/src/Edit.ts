/**
 * Plans document edits: what a caller read and what it intends become one edit request
 * with every precondition filled in.
 *
 * A caller passes the notebook state it holds, the etags it observed as a {@link Read},
 * and its intent as {@link Change} values, which are plain data that a tool call, a
 * command argument, or a stored draft can carry. {@link plan} resolves cell references,
 * keeps what a change leaves out, and names a `base_etag` on every change, so a host
 * rejects the whole group with `412 precondition-failed` when any part changed since
 * the read. The planner never retries. The caller reads the problem's current document
 * and cell, then plans again from a new read or keeps its draft as a conflict.
 *
 * @example
 * ```ts
 * import * as Edit from "@mori/clients/Edit";
 * import { Result } from "effect";
 *
 * const planned = Edit.plan(session.state, Edit.read(session.state), [
 *   { kind: "replace_cell", cell: { id: "growth", code: "growth = 0.09" } },
 * ]);
 * if (Result.isSuccess(planned)) {
 *   const edited = await session.client.edit(planned.success.changes);
 * }
 * ```
 *
 * @module
 */
import { Schemas } from "@mori/protocol/Schemas";
import type { Change as ProtocolChange } from "@mori/protocol/Schemas";
import * as Syntax from "@mori/protocol/Syntax";
import { Result, Schema } from "effect";
import * as Session from "./Session.ts";

/**
 * The etags a caller observed of one notebook. An edit only replaces what its read
 * names.
 */
export const Read = Schema.Struct({
  /** Each cell's etag by cell id. */
  cells: Schema.Record(Schema.String, Schema.String),
  /** The document's order etag, or null before the order was read. */
  order: Schema.NullOr(Schema.String),
  /** The document's app config etag, or null before it was read. */
  appConfig: Schema.NullOr(Schema.String),
});
export type Read = typeof Read.Type;

const reference = Schema.String.annotate({
  description: "A cell's id or name, or a variable it defines.",
});

const etag = Schema.optionalKey(
  Schema.String.annotate({
    description: "Defaults to the etag the caller read. * skips the check.",
  }),
);

/** A cell a change creates. A missing id gets a fresh one. */
export const NewCell = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  code: Schema.String,
  name: Schema.optionalKey(Schema.String),
  config: Schema.optionalKey(Schemas.CellConfigInput),
});
export type NewCell = typeof NewCell.Type;

/**
 * One intended change to a document.
 *
 * A `replace_cell` keeps the code, name, and settings it leaves out, and its `config`
 * merges field by field over the current settings. A `create_cell` with `after` or
 * `before` is placed there by a `set_order` against the read order, and one without
 * either is appended.
 */
export const Change = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create_cell"),
    cell: NewCell,
    after: Schema.optionalKey(
      reference.annotate({ description: "Defaults to the last cell." }),
    ),
    before: Schema.optionalKey(reference),
  }),
  Schema.Struct({
    kind: Schema.Literal("replace_cell"),
    cell: Schema.Struct({
      id: reference,
      code: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
      config: Schema.optionalKey(Schemas.CellConfigInput),
    }),
    base_etag: etag,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_parameter"),
    name: Schema.String.annotate({ description: "A name from a cell's `parameters`." }),
    value: Schema.Union([Schema.Finite, Schema.Boolean, Schema.String]),
    cell: Schema.optionalKey(
      reference.annotate({
        description: "The declaring cell, when two cells declare it.",
      }),
    ),
    base_etag: etag,
  }),
  Schema.Struct({
    kind: Schema.Literal("delete_cell"),
    id: reference,
    base_etag: etag,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_order"),
    order: Schema.Array(reference).annotate({
      description: "Every cell exactly once.",
    }),
    base_etag: etag,
  }),
]);
export type Change = typeof Change.Type;

/** A planned edit request, as `notebook.edit` takes it. */
export interface Request {
  readonly changes: ReadonlyArray<ProtocolChange>;
}

/** Why {@link plan} refused a change before any request reached the host. */
export const Reason = Schema.Literals([
  "unknown-cell",
  "ambiguous-cell",
  "unread",
  "withheld-code",
  "unknown-parameter",
  "parameter-mismatch",
  "conflicting-changes",
]);
export type Reason = typeof Reason.Type;

/** A change could not be planned against the state and read the caller holds. */
export class InvalidEditError extends Schema.TaggedError<InvalidEditError>()(
  "InvalidEditError",
  {
    reason: Reason,
    /** The reference, cell id, or parameter name the reason concerns, or null for the order. */
    subject: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

/** The state a plan reads: cells, the document order, syntax, and analysis. */
export type Observed = Pick<
  Session.NotebookState,
  "cells" | "document" | "syntax" | "analysis"
>;

/** Every etag `state` holds, as a caller that saw all of it reads it. */
export function read(state: Pick<Session.NotebookState, "cells" | "document">): Read {
  return {
    cells: Object.fromEntries(
      [...state.cells.values()].map((cell) => [cell.id, cell.etag]),
    ),
    order: state.document?.order_etag ?? null,
    appConfig: state.document?.app_config_etag ?? null,
  };
}

/** A fresh cell id, for a cell a client creates and may select before the host answers. */
export const cellId = () =>
  `cell-${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(6)), (byte) =>
    byte.toString(36).padStart(2, "0"),
  ).join("")}`;

function refuse(reason: Reason, subject: string | null, message: string): never {
  throw new InvalidEditError({ reason, subject, message });
}

/**
 * Plans `changes` against `state` with the preconditions `read` names.
 *
 * A change's own `base_etag` wins over `read`, and a cell or order that neither names
 * fails with reason `unread`. A cell with withheld source can be deleted or moved, and
 * replaced only with new code. Without an id, a created cell gets one from
 * {@link cellId}, so a caller that retries a request resends the planned request
 * rather than planning again.
 */
export function plan(
  state: Observed,
  observed: Read,
  changes: ReadonlyArray<Change>,
): Result.Result<Request, InvalidEditError> {
  try {
    return Result.succeed(compile(state, observed, changes));
  } catch (error) {
    if (Schema.is(InvalidEditError)(error)) {
      return Result.fail(error);
    }
    throw error;
  }
}

function compile(
  state: Observed,
  observed: Read,
  changes: ReadonlyArray<Change>,
): Request {
  const planned: Array<ProtocolChange> = [];
  const created = new Set<string>();
  const touched = new Set<string>();
  const deleted = new Set<string>();
  let order = [...(state.document?.order ?? [])];
  let placed = false;
  let explicit: ReadonlyArray<string> | null = null;

  const resolve = (ref: string): string => {
    if (created.has(ref)) {
      return ref;
    }
    const found = Session.named(state, ref);
    if (found.length === 1 && found[0] !== undefined) {
      return found[0];
    }
    return found.length === 0
      ? refuse("unknown-cell", ref, `The notebook has no cell ${ref}.`)
      : refuse(
          "ambiguous-cell",
          ref,
          `${found.length} cells match ${ref}: ${found.join(", ")}.`,
        );
  };

  const existing = (ref: string) => {
    const id = resolve(ref);
    const cell = state.cells.get(id);
    if (cell === undefined || created.has(id)) {
      return refuse("conflicting-changes", ref, `Cell ${ref} is created by this edit.`);
    }
    if (touched.has(id)) {
      return refuse(
        "conflicting-changes",
        ref,
        `Cell ${ref} changes twice in this edit.`,
      );
    }
    touched.add(id);
    return cell;
  };

  const base = (id: string, given: string | undefined) =>
    given ??
    observed.cells[id] ??
    refuse(
      "unread",
      id,
      `Cell ${id} was not read, so the edit could replace a change no one saw.`,
    );

  const orderBase = (given: string | undefined) =>
    given ??
    observed.order ??
    refuse(
      "unread",
      null,
      "The cell order was not read, so the edit could undo a move no one saw.",
    );

  for (const change of changes) {
    switch (change.kind) {
      case "create_cell": {
        const id = change.cell.id ?? cellId();
        if (state.cells.has(id) || created.has(id)) {
          refuse("conflicting-changes", id, `Cell ${id} already exists.`);
        }
        if (change.after !== undefined && change.before !== undefined) {
          refuse(
            "conflicting-changes",
            id,
            "Place a new cell either after or before a cell.",
          );
        }
        const anchor = change.after ?? change.before;
        let at = order.length;
        if (anchor !== undefined) {
          const index = order.indexOf(resolve(anchor));
          if (index < 0) {
            refuse("unknown-cell", anchor, `Cell ${anchor} is not in the order.`);
          }
          at = change.after === undefined ? index : index + 1;
          placed = true;
        }
        created.add(id);
        order.splice(at, 0, id);
        planned.push({
          kind: "create_cell",
          cell: {
            id,
            code: change.cell.code,
            name: change.cell.name ?? "_",
            config: change.cell.config ?? {},
          },
        });
        break;
      }
      case "replace_cell": {
        const current = existing(change.cell.id);
        const code = change.cell.code ?? current.code;
        if (code === null) {
          refuse(
            "withheld-code",
            current.id,
            `The host withholds the code of cell ${current.id}, so a replacement needs new code.`,
          );
        }
        planned.push({
          kind: "replace_cell",
          base_etag: base(current.id, change.base_etag),
          cell: {
            id: current.id,
            code,
            name: change.cell.name ?? current.name,
            config: { ...current.config, ...change.cell.config },
          },
        });
        break;
      }
      case "set_parameter": {
        const described = Session.describe(state);
        const scope = change.cell === undefined ? null : resolve(change.cell);
        const declaring = [...state.cells.values()].flatMap((cell) => {
          const parameter = described
            .get(cell.id)
            ?.parameters.find((entry) => entry.name === change.name);
          return parameter === undefined || (scope !== null && scope !== cell.id)
            ? []
            : [{ cell, parameter }];
        });
        const [found, ...others] = declaring;
        if (found === undefined) {
          return refuse(
            "unknown-parameter",
            change.name,
            `No cell declares the source parameter ${change.name}.`,
          );
        }
        if (others.length > 0) {
          refuse(
            "ambiguous-cell",
            change.name,
            `${declaring.length} cells declare ${change.name}: ${declaring.map((entry) => entry.cell.id).join(", ")}.`,
          );
        }
        const current = existing(found.cell.id);
        const code =
          current.code === null
            ? undefined
            : Syntax.rewrite(current.code, found.parameter, change.value);
        if (code === undefined) {
          return refuse(
            "parameter-mismatch",
            change.name,
            `${change.name} is a ${found.parameter.literal.kind}, and ${JSON.stringify(change.value)} is not.`,
          );
        }
        planned.push({
          kind: "replace_cell",
          base_etag: base(current.id, change.base_etag),
          cell: { id: current.id, code, name: current.name, config: current.config },
        });
        break;
      }
      case "delete_cell": {
        const current = existing(change.id);
        deleted.add(current.id);
        order = order.filter((id) => id !== current.id);
        planned.push({
          kind: "delete_cell",
          id: current.id,
          base_etag: base(current.id, change.base_etag),
        });
        break;
      }
      case "set_order": {
        if (explicit !== null) {
          refuse("conflicting-changes", null, "The edit sets the order twice.");
        }
        const ids = change.order.map(resolve);
        if (new Set(ids).size !== ids.length) {
          refuse("conflicting-changes", null, "The order names a cell twice.");
        }
        explicit = ids;
        order = [...ids];
        planned.push({
          kind: "set_order",
          base_etag: orderBase(change.base_etag),
          order: [...ids],
        });
        break;
      }
    }
  }
  const gone = explicit?.find((id) => deleted.has(id));
  if (gone !== undefined) {
    refuse(
      "conflicting-changes",
      gone,
      `The order names cell ${gone}, which the edit deletes.`,
    );
  }
  if (placed && explicit === null) {
    planned.push({ kind: "set_order", base_etag: orderBase(undefined), order });
  }
  return { changes: planned };
}
