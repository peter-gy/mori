/**
 * Which revision of the notebook each change of an edit builds on, and what the agent
 * knows once the host accepted it.
 *
 * An edit keeps what a change leaves out, and its undo puts back what was there. Both
 * come from the agent's stream, which can trail the host, so the stream first has to
 * reach the version the agent {@link Known knows} of, and then show the very revisions the
 * edit names. {@link moved} finds a change whose revision it does not show.
 *
 * This module has no runtime imports, so `specs/EditUndo.tla.ts` checks it as it ships.
 *
 * @module
 */
import type * as Edit from "@mori/clients/Edit";

/** The etags an agent knows of a notebook's cells and their order. */
export interface Known {
  readonly cells: Readonly<Record<string, string>>;
  /** The etag of each cell whose parameters the agent saw without its code. */
  readonly parameters: Readonly<Record<string, string>>;
  readonly order: string | null;
  /** The latest document version the agent knows of. */
  readonly version: number;
  /** The etag of the whole document as the agent knows it, or null before it read all. */
  readonly document: string | null;
}

/** A document's etags, order and version. */
interface Document {
  readonly etag: string;
  readonly order: ReadonlyArray<string>;
  readonly order_etag: string;
  readonly version: number;
}

/** The cells and the document as the agent's stream shows them. */
export interface Shown {
  readonly cells: ReadonlyMap<string, { readonly etag: string }>;
  readonly document: Document | null;
}

/** As much of a change the host took as says which cell or order it was about. */
type Sent =
  | {
      readonly kind: "create_cell" | "replace_cell";
      readonly cell: { readonly id: string };
    }
  | { readonly kind: "delete_cell"; readonly id: string }
  | { readonly kind: "set_order"; readonly order: ReadonlyArray<string> };

/** The etag recorded for a cell, whose id can be `constructor` or another inherited name. */
export const recorded = (
  etags: Readonly<Record<string, string>>,
  cell: string,
): string | undefined => (Object.hasOwn(etags, cell) ? etags[cell] : undefined);

/** Whether `state` shows everything the agent knows of, its own edits included. */
export const reached = (state: Pick<Shown, "document">, { version }: Known) =>
  (state.document?.version ?? 0) >= version;

/** The cell an intended change is made to, or undefined for a new cell or the order. */
export const cellOf = (change: Edit.Change): string | undefined => {
  switch (change.kind) {
    case "replace_cell":
      return change.cell.id;
    case "set_parameter":
      return change.cell;
    case "delete_cell":
      return change.id;
    default:
      return undefined;
  }
};

/**
 * Names in every change the revision it replaces: the one the change carries, as an undo
 * does, or the one the agent saw. A change stays as it is when the agent saw none.
 */
export const pinned = (
  known: Known,
  changes: ReadonlyArray<Edit.Change>,
): ReadonlyArray<Edit.Change> =>
  changes.map((change) => {
    if (change.kind === "create_cell" || change.base_etag !== undefined) {
      return change;
    }
    const cell = cellOf(change);
    const base =
      cell === undefined
        ? (known.order ?? undefined)
        : ((change.kind === "set_parameter"
            ? recorded(known.parameters, cell)
            : undefined) ?? recorded(known.cells, cell));
    return base === undefined ? change : { ...change, base_etag: base };
  });

/** Whether `state` shows the revision that `change` names, or the change names none. */
const holds = (state: Shown, change: Edit.Change) => {
  if (change.kind === "create_cell" || change.base_etag === undefined) {
    return true;
  }
  const cell = cellOf(change);
  return (
    change.base_etag ===
    (cell === undefined ? state.document?.order_etag : state.cells.get(cell)?.etag)
  );
};

/** The first of `changes` whose cell, or the order, is at another revision in `state`. */
export const moved = (state: Shown, changes: ReadonlyArray<Edit.Change>) =>
  changes.find((change) => {
    const cell = cellOf(change);
    return !holds(state, change) && (cell === undefined || state.cells.has(cell));
  });

/**
 * Which of `shown` a change replaced that made `made`, or -1 when the stream has not
 * shown it. `shown` holds what the stream showed from the change's check on. A list or a
 * name that someone set while the request was on its way comes right before the change's
 * own.
 */
export const replacedBy = (shown: ReadonlyArray<string>, made: string): number => {
  const at = shown.findIndex((value, index) => index > 0 && value === made);
  return at > 0 ? at - 1 : shown[0] === made ? 0 : -1;
};

/**
 * The document etag the agent knows once its own change turned `before` into `after`. A
 * change of the document adds one to its version, so a larger step holds someone else's
 * change too, and the agent then goes on knowing the older one.
 */
export const documentAfter = (
  known: string | null,
  before: Pick<Document, "etag" | "version"> | null,
  after: Pick<Document, "etag" | "version">,
): string | null =>
  known !== null && known === before?.etag && after.version <= before.version + 1
    ? after.etag
    : known;

const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** The document order `changes` leave when nobody else changes it. */
const reordered = (before: ReadonlyArray<string>, changes: ReadonlyArray<Sent>) => {
  let order = [...before];
  for (const change of changes) {
    if (change.kind === "create_cell") {
      order.push(change.cell.id);
    } else if (change.kind === "delete_cell") {
      order = order.filter((id) => id !== change.id);
    } else if (change.kind === "set_order") {
      order = [...change.order];
    }
  }
  return order;
};

/** What the host answered to an accepted edit. */
export interface Response {
  readonly cells: Readonly<Record<string, { readonly etag: string } | null>>;
  readonly document: Document;
}

/** An edit the host accepted, with the notebook as the agent's stream showed it before. */
export interface Accepted {
  readonly state: Shown;
  readonly changes: ReadonlyArray<Edit.Change>;
  readonly sent: ReadonlyArray<Sent>;
  readonly response: Response;
}

/**
 * What the agent knows after its own edit.
 *
 * The response names the etags of the whole document, which other people change too, so
 * one is recorded only when the agent knows what it stands for: a cell whose code it
 * wrote, or had read right before the edit, and an order that is the one it had read
 * with nothing but its own changes. The app config is not part of an edit, so its etag
 * stays as read.
 */
export function after<K extends Known>(
  read: K,
  { state, changes, sent, response }: Accepted,
): K {
  const cells = new Map(Object.entries(read.cells));
  const parameters = new Map(Object.entries(read.parameters));
  const { document } = state;

  for (const [index, change] of sent.entries()) {
    const id =
      change.kind === "set_order"
        ? undefined
        : change.kind === "delete_cell"
          ? change.id
          : change.cell.id;
    if (id === undefined) {
      continue;
    }
    const asked = changes[index];
    // The reply to a parameter's change holds the cell's code as it was, as its undo.
    const wrote =
      asked?.kind === "create_cell" ||
      asked?.kind === "set_parameter" ||
      (asked?.kind === "replace_cell" && asked.cell.code !== undefined);
    const before = state.cells.get(id)?.etag;
    const etag = response.cells[id]?.etag;
    const known = wrote || (before !== undefined && cells.get(id) === before);
    const listed = before !== undefined && parameters.get(id) === before;
    cells.delete(id);
    parameters.delete(id);
    if (etag !== undefined && known) {
      cells.set(id, etag);
    } else if (etag !== undefined && listed) {
      parameters.set(id, etag);
    }
  }

  const ordered =
    changes.some((change) => change.kind === "set_order") ||
    (document !== null &&
      read.order === document.order_etag &&
      same(response.document.order, reordered(document.order, sent)));

  return {
    ...read,
    cells: Object.fromEntries(cells),
    parameters: Object.fromEntries(parameters),
    order: ordered ? response.document.order_etag : read.order,
    version: Math.max(read.version, response.document.version),
    document: documentAfter(read.document, document, response.document),
  };
}
