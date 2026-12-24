/**
 * Whether a document already is what a refused edit asks for.
 *
 * A host refuses an edit as stale when a part of the document is not as the edit names
 * it. After an edit whose answer was lost, that can be the edit's own work, on a host
 * that restarted and forgot the request. A change that asks for what is there replaces
 * nothing, whoever put it there, so it goes on against the document as it is now.
 *
 * @module
 */
import type { Configure } from "@mori/protocol/Config";
import type {
  CellInput,
  CellOutput,
  Change,
  DocumentOutput,
} from "@mori/protocol/Schemas";

/** What a host says of a stale edit. */
export interface Stale {
  /** The position of the first stale change. */
  readonly index: number;
  /** The cell that change named, or null when there is none. */
  readonly cell: Omit<
    CellOutput,
    "notebook_id" | "code_fingerprint" | "version"
  > | null;
  readonly document: Pick<
    DocumentOutput,
    "order" | "order_etag" | "app_config" | "app_config_etag"
  >;
}

/** What a host fills in for the settings a cell leaves out. */
const defaults = {
  column: null,
  disabled: false,
  hide_code: false,
  expand_output: false,
};

/** The source as hosts keep it, with one kind of line end. */
const lines = (code: string) => code.replaceAll(/\r\n?/g, "\n");

/** Whether a cell is what a change writes, with everything the change leaves out. */
const isAs = (
  cell: NonNullable<Stale["cell"]>,
  { code, name = "_", config = {} }: CellInput,
) => {
  const wanted = new Map<string, unknown>(Object.entries({ ...defaults, ...config }));
  const settings = Object.entries(cell.config);
  return (
    cell.code === lines(code) &&
    cell.name === name &&
    settings.length === wanted.size &&
    settings.every(([key, value]) => wanted.get(key) === value)
  );
};

const sameOrder = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** The stale change against the document as it is, or null when it asks for another one. */
const current = (change: Change, { cell, document }: Stale): Change | null => {
  switch (change.kind) {
    case "create_cell":
    case "replace_cell":
      return cell !== null && isAs(cell, change.cell)
        ? { kind: "replace_cell", base_etag: cell.etag, cell: change.cell }
        : null;
    case "set_order":
      return sameOrder(change.order, document.order)
        ? { ...change, base_etag: document.order_etag }
        : null;
    case "delete_cell":
      return null;
  }
};

/** What is left of a refused request. */
export interface Rest<Request> {
  readonly request: Request;
  /** The cell that is already deleted, when the stale change asked for that. */
  readonly deleted: string | null;
}

/**
 * What is left to ask for once the stale change is taken as done, or null when the
 * document holds something else in its place.
 */
export const rest = (
  changes: ReadonlyArray<Change>,
  stale: Stale,
): Rest<ReadonlyArray<Change>> | null => {
  const change = changes[stale.index];
  if (change === undefined) {
    return null;
  }
  if (change.kind === "delete_cell" && stale.cell === null) {
    return {
      request: changes.filter((other) => other !== change),
      deleted: change.id,
    };
  }
  const next = current(change, stale);
  return next === null
    ? null
    : {
        request: changes.map((other) => (other === change ? next : other)),
        deleted: null,
      };
};

/** A stale configuration against the app config as it is, or null when that differs. */
export const configured = (
  request: typeof Configure.Encoded,
  { document }: Pick<Stale, "document">,
): Rest<typeof Configure.Encoded> | null => {
  const config = document.app_config;
  const holds =
    Object.entries(request.set ?? {}).every(
      ([key, value]) =>
        Object.hasOwn(config, key) &&
        JSON.stringify(config[key]) === JSON.stringify(value),
    ) && !(request.remove ?? []).some((key) => Object.hasOwn(config, key));
  return holds
    ? { request: { ...request, base_etag: document.app_config_etag }, deleted: null }
    : null;
};
