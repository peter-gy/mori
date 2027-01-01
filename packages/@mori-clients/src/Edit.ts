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
 * {@link apply} plans an edit against a session and sends it.
 *
 * @example
 * ```ts
 * import * as Edit from "@mori/clients/Edit";
 *
 * const edited = yield* Edit.apply(session, [
 *   { kind: "replace_cell", cell: { id: "growth", code: "growth = 0.09" } },
 * ]);
 * ```
 *
 * @module
 */
import { Schemas } from "@mori/protocol/Schemas";
import type { CellOutput, Change as ProtocolChange } from "@mori/protocol/Schemas";
import * as Syntax from "@mori/protocol/Syntax";
import { Effect, Result, Schema } from "effect";
import * as Client from "./Client.ts";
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

const id = Schema.String.annotate({
  description: "A cell's id, exactly as the notebook lists it.",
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
 * One intended change to a document, naming every cell by its exact id.
 *
 * A `replace_cell` keeps the code, name, and settings it leaves out, and its `config`
 * merges field by field over the current settings. A `create_cell` with `after` or
 * `before` is placed there by a `set_order` against the read order, and one without
 * either is appended. `set_parameter` rewrites one literal in the cell that declares
 * it.
 */
export const Change = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create_cell"),
    cell: NewCell,
    after: Schema.optionalKey(
      id.annotate({ description: "Defaults to the last cell." }),
    ),
    before: Schema.optionalKey(id),
  }),
  Schema.Struct({
    kind: Schema.Literal("replace_cell"),
    cell: Schema.Struct({
      id,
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
    cell: id.annotate({ description: "The id of the cell that declares it." }),
    base_etag: etag,
  }),
  Schema.Struct({
    kind: Schema.Literal("delete_cell"),
    id,
    base_etag: etag,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_order"),
    order: Schema.Array(id).annotate({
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
  "unread",
  "withheld-code",
  "unknown-parameter",
  "parameter-mismatch",
  "conflicting-changes",
]);
export type Reason = typeof Reason.Type;

/** A change could not be planned against the state and read the caller holds. */
export class InvalidEditError extends Schema.TaggedError<InvalidEditError>()(
  "@mori/clients/InvalidEditError",
  {
    reason: Reason,
    /** The cell id or parameter name the reason concerns, or null for the order. */
    subject: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

/** The state a plan reads: cells, the document order, and syntax. */
export type Observed = Pick<Session.NotebookState, "cells" | "document" | "syntax">;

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
 * Every change names cells by their exact ids, so a change to a cell `state` no longer
 * holds fails with reason `unknown-cell` rather than reaching another cell. A
 * `set_order` passes its ids through as given, so the host answers an order that a
 * peer changed with `412`. So does a replacement that leaves something out while `state`
 * holds another revision of the cell than the one the caller read. A change's own `base_etag` wins over `read`, and a cell or
 * order that neither names fails with reason `unread`. A cell with withheld source can
 * be deleted or moved, and replaced only with new code. Without an id, a created cell
 * gets one from {@link cellId}, so a caller that retries a request resends the planned
 * request rather than planning again. A caller that chose the id can plan it again: the
 * host's client takes a cell that is there already, with the same content, as created.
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

/**
 * Makes `changes` to the document that `session` shows, and answers once it shows the
 * result.
 *
 * It is {@link plan} with everything that `state` holds as read, so the host refuses the
 * whole edit when somebody else changed a cell it replaces. `state` defaults to what the
 * session shows now. Pass the state a decision was made from when that was earlier.
 *
 * The host may take as long as it likes to answer. Interrupt it to stop waiting, as
 * `Effect.timeout` does, and the edit may still be made.
 */
export const apply = Effect.fnUntraced(function* (
  session: Session.NotebookSession,
  changes: ReadonlyArray<Change>,
  state: Session.NotebookState = session.state,
) {
  const planned = yield* Effect.fromResult(plan(state, read(state), changes));
  const edited = yield* Client.answer((signal) =>
    session.client.edit(planned.changes, { signal }),
  );
  yield* Session.waitFor(
    session,
    // A host that started again counts its versions from the start, so they say nothing
    // until the session shows what that host has.
    ({ document, phase }) =>
      phase === "live" &&
      document !== null &&
      (document.etag === edited.document.etag ||
        document.version >= edited.document.version),
  );

  return edited;
});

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

  const existing = (cell: string) => {
    const current = state.cells.get(cell);
    if (created.has(cell)) {
      return refuse(
        "conflicting-changes",
        cell,
        `Cell ${cell} is created by this edit.`,
      );
    }
    if (current === undefined) {
      return refuse("unknown-cell", cell, `The notebook has no cell with id ${cell}.`);
    }
    if (touched.has(cell)) {
      return refuse(
        "conflicting-changes",
        cell,
        `Cell ${cell} changes twice in this edit.`,
      );
    }
    touched.add(cell);
    return current;
  };

  const base = (cell: string, given: string | undefined) =>
    given ??
    (Object.hasOwn(observed.cells, cell) ? observed.cells[cell] : undefined) ??
    refuse(
      "unread",
      cell,
      `Cell ${cell} was not read, so the edit could replace a change no one saw.`,
    );

  /**
   * Plans a replacement, of which `filled` says whether `current` supplied a part.
   *
   * `current` can be older or newer than the revision the base names, since a reply
   * and the stream bring an edit at different times. What it supplies then belongs to
   * another revision. The request names both, which no document satisfies, so the host
   * refuses it with the cell as it is now.
   */
  const replace = (
    current: CellOutput,
    named: string | undefined,
    cell: Extract<ProtocolChange, { readonly kind: "replace_cell" }>["cell"],
    filled: boolean,
  ) => {
    const base_etag = base(current.id, named);
    planned.push({ kind: "replace_cell", base_etag, cell });
    if (filled && base_etag !== "*" && base_etag !== current.etag) {
      planned.push({ kind: "replace_cell", base_etag: current.etag, cell });
    }
  };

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
        const cell = change.cell.id ?? cellId();
        if (created.has(cell)) {
          refuse("conflicting-changes", cell, `The edit creates cell ${cell} twice.`);
        }
        // An edit whose answer was lost comes again with the ids it chose. The host says
        // whether the cell is the same, and it stays where it is by now.
        const isThere = state.cells.has(cell);
        const anchor = change.after ?? change.before;
        let at = order.length;
        if (anchor !== undefined) {
          if (change.after !== undefined && change.before !== undefined) {
            refuse(
              "conflicting-changes",
              cell,
              "Place a new cell either after or before a cell.",
            );
          }
          if (explicit !== null) {
            refuse(
              "conflicting-changes",
              cell,
              `The edit sets the order, so place cell ${cell} in that order.`,
            );
          }
          if (!state.cells.has(anchor) && !created.has(anchor)) {
            refuse(
              "unknown-cell",
              anchor,
              `The notebook has no cell with id ${anchor}.`,
            );
          }
          const index = order.indexOf(anchor);
          if (index < 0) {
            refuse(
              "unknown-cell",
              anchor,
              `Cell ${anchor} is not in the document order, so a new cell cannot go beside it.`,
            );
          }
          at = change.after === undefined ? index : index + 1;
          placed ||= !isThere;
        }
        created.add(cell);
        if (!isThere) {
          order.splice(at, 0, cell);
        }
        planned.push({
          kind: "create_cell",
          cell: {
            id: cell,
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
        const { name, config } = change.cell;
        replace(
          current,
          change.base_etag,
          {
            id: current.id,
            code,
            name: name ?? current.name,
            config: { ...current.config, ...config },
          },
          change.cell.code === undefined ||
            name === undefined ||
            Object.keys(current.config).some(
              (key) => config === undefined || !Object.hasOwn(config, key),
            ),
        );
        break;
      }
      case "set_parameter": {
        const current = existing(change.cell);
        const parameter = Session.describe({
          cells: new Map([[current.id, current]]),
          syntax: state.syntax,
        })
          .get(current.id)
          ?.parameters.find((entry) => entry.name === change.name);
        if (parameter === undefined) {
          return refuse(
            "unknown-parameter",
            change.name,
            `Cell ${current.id} declares no source parameter ${change.name}.`,
          );
        }
        const code =
          current.code === null
            ? undefined
            : Syntax.rewrite(current.code, parameter, change.value);
        if (code === undefined) {
          return refuse(
            "parameter-mismatch",
            change.name,
            `${change.name} is a ${parameter.literal.kind}, and ${JSON.stringify(change.value)} is not.`,
          );
        }
        replace(
          current,
          change.base_etag,
          { id: current.id, code, name: current.name, config: current.config },
          true,
        );
        break;
      }
      case "delete_cell": {
        const current = existing(change.id);
        deleted.add(current.id);
        order = order.filter((entry) => entry !== current.id);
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
        if (placed) {
          refuse(
            "conflicting-changes",
            null,
            "The edit places a new cell, so give its place in this order instead.",
          );
        }
        if (new Set(change.order).size !== change.order.length) {
          refuse("conflicting-changes", null, "The order names a cell twice.");
        }
        explicit = change.order;
        order = [...change.order];
        planned.push({
          kind: "set_order",
          base_etag: orderBase(change.base_etag),
          order: [...change.order],
        });
        break;
      }
    }
  }
  const gone = explicit?.find((entry) => deleted.has(entry));
  if (gone !== undefined) {
    refuse(
      "conflicting-changes",
      gone,
      `The order names cell ${gone}, which the edit deletes.`,
    );
  }
  if (placed) {
    planned.push({ kind: "set_order", base_etag: orderBase(undefined), order });
  }
  return { changes: planned };
}
