/**
 * A notebook's cells, their order, and its app configuration at one revision.
 *
 * A {@link State} never changes. {@link apply} checks an edit's preconditions and
 * returns the next state, so a notebook holds the current state and swaps it as
 * edits arrive. Etags are derived from content with the same formulas marimo uses,
 * so two hosts that hold the same document report the same etags.
 *
 * @example
 * ```ts
 * import * as Document from "@mori/core/Document";
 *
 * const state = Document.make({
 *   notebookId,
 *   cells: [{ id: cellId, code: "select 1" }],
 * });
 * const result = Document.apply(state, [
 *   { kind: "replace_cell", base_etag: "*", cell: { id: cellId, code: "select 2" } },
 * ]);
 * if (result._tag === "Applied") result.state.version; // 2
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import { Schemas } from "./Protocol.ts";
import type * as Protocol from "./Protocol.ts";

/**
 * Computes the opaque code identity that executions report and clients compare.
 *
 * Hosts choose a scheme for their language. The default identifies the exact source.
 */
export type Fingerprint = (code: string) => string;

/** Fingerprints the exact source as `text-v1:` and its SHA-256 digest. */
export const textFingerprint: Fingerprint = (code) =>
  `text-v1:${NodeCrypto.createHash("sha256").update(code).digest("hex")}`;

/** A cell as the document holds it, with etags derived from its content. */
export interface Cell {
  readonly id: Protocol.CellId;
  /** The source with line endings normalized to `\n`. */
  readonly code: string;
  readonly name: string;
  readonly config: Protocol.CellConfig;
  /** Identifies code, name, and config together. */
  readonly etag: Protocol.Etag;
  readonly code_fingerprint: Protocol.CodeFingerprint;
  /** The document version at which the cell was created or last changed. */
  readonly version: number;
  /**
   * The document version at which the cell was created. A cell that was deleted and
   * created again under its id, as an undo does, has a later one, so nothing takes the
   * results of the deleted cell for its own.
   */
  readonly created: number;
}

/** The document at one revision. */
export interface State {
  readonly notebookId: Protocol.NotebookId;
  /** Cells in document order, by id. */
  readonly cells: ReadonlyMap<string, Cell>;
  readonly appConfig: Readonly<Record<string, Protocol.Json>>;
  readonly etag: Protocol.Etag;
  readonly orderEtag: Protocol.Etag;
  readonly appConfigEtag: Protocol.Etag;
  /** The revision the store holds, or null when the host does not know it. */
  readonly savedEtag: Protocol.Etag | null;
  /** Counts changes to the content, starting at 1. */
  readonly version: number;
  readonly fingerprint: Fingerprint;
}

/** How to build the first revision of a document. */
export interface Options {
  readonly notebookId: Protocol.NotebookId;
  readonly cells?: ReadonlyArray<Protocol.CellInput> | undefined;
  readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
  /**
   * Whether the store already holds these contents.
   *
   * When true, `savedEtag` starts at the document's etag. Defaults to false.
   */
  readonly saved?: boolean | undefined;
  /** Defaults to {@link textFingerprint}. */
  readonly fingerprint?: Fingerprint | undefined;
}

/** The content of an edit that applied, and the records it changed. */
export interface Applied {
  readonly _tag: "Applied";
  readonly state: State;
  /** New cells and cells whose etag changed, in document order. */
  readonly changed: ReadonlyArray<Cell>;
  /** Ids of cells that no longer exist. */
  readonly removed: ReadonlyArray<Protocol.CellId>;
  /** The version of each cell the edit touched, and null for each it deleted. */
  readonly cells: Readonly<Record<string, Protocol.CellVersion | null>>;
}

/** An edit named a state the document no longer has. Nothing applied. */
export interface Stale {
  readonly _tag: "Stale";
  /** The position of the first stale change. */
  readonly index: number;
  /** The cell that change named, as it now is, or null. */
  readonly cell: Protocol.Cell | null;
  /** What that change found instead, for a person to read. */
  readonly message: string;
}

/** An edit that could not apply to any state, such as an order that skips a cell. */
export interface Invalid {
  readonly _tag: "Invalid";
  readonly index: number;
  readonly message: string;
}

const etag = (text: string): Protocol.Etag =>
  Schemas.Etag.make(
    NodeCrypto.createHash("sha256").update(text).digest("hex").slice(0, 16),
  );

/** Serializes JSON with sorted keys and no whitespace, like Python's `sort_keys`. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }

  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`);

    return `{${entries.join(",")}}`;
  }

  return JSON.stringify(value);
}

/** Converts `\r\n` and `\r` line endings to `\n` and drops a leading byte order mark. */
export const normalize = (code: string): string =>
  code.replace(/^\uFEFF/, "").replaceAll(/\r\n?/g, "\n");

/** The settings of a cell that sets none. */
export const defaultConfig: Protocol.CellConfig = {
  column: null,
  disabled: false,
  hide_code: false,
  expand_output: false,
};

function makeCell(
  input: Protocol.CellInput,
  fingerprint: Fingerprint,
  version: number,
): Cell {
  const code = normalize(input.code);
  const name = input.name ?? "_";

  const config: Protocol.CellConfig = {
    column: input.config?.column ?? null,
    disabled: input.config?.disabled ?? false,
    hide_code: input.config?.hide_code ?? false,
    expand_output: input.config?.expand_output ?? false,
  };

  const values = [
    config.column,
    config.disabled,
    config.hide_code,
    config.expand_output,
  ];

  return {
    id: input.id,
    code,
    name,
    config,
    etag: etag([etag(code), name, ...values.map((v) => JSON.stringify(v))].join("\n")),
    code_fingerprint: Schemas.CodeFingerprint.make(fingerprint(code)),
    version,
    created: version,
  };
}

function build(
  base: Omit<State, "cells" | "etag" | "orderEtag" | "appConfigEtag">,
  cells: ReadonlyMap<string, Cell>,
): State {
  const orderEtag = etag(JSON.stringify([...cells.keys()]));
  const appConfigEtag = etag(canonical(base.appConfig));
  const etags = [...cells.values()].map((cell) => cell.etag);

  return {
    ...base,
    cells,
    etag: etag([orderEtag, appConfigEtag, ...etags].join("\n")),
    orderEtag,
    appConfigEtag,
  };
}

/** Builds version 1 of a document. Cell ids must be unique. */
export function make(options: Options): State {
  const fingerprint = options.fingerprint ?? textFingerprint;
  const cells = new Map<string, Cell>();

  for (const input of options.cells ?? []) {
    if (cells.has(input.id)) {
      throw new Error(`Duplicate cell id ${input.id}`);
    }
    cells.set(input.id, makeCell(input, fingerprint, 1));
  }

  const state = build(
    {
      notebookId: options.notebookId,
      appConfig: structuredClone(options.appConfig ?? {}),
      savedEtag: null,
      version: 1,
      fingerprint,
    },
    cells,
  );

  return options.saved ? { ...state, savedEtag: state.etag } : state;
}

/** The document record clients read. */
export const record = (state: State): Protocol.Document => ({
  notebook_id: state.notebookId,
  order: [...state.cells.values()].map((cell) => cell.id),
  app_config: structuredClone(state.appConfig),
  etag: state.etag,
  saved_etag: state.savedEtag,
  order_etag: state.orderEtag,
  app_config_etag: state.appConfigEtag,
  version: state.version,
});

/** The record clients read for `cell`. */
export const cellRecord = (state: State, cell: Cell): Protocol.Cell => ({
  id: cell.id,
  notebook_id: state.notebookId,
  code: cell.code,
  name: cell.name,
  config: cell.config,
  etag: cell.etag,
  code_fingerprint: cell.code_fingerprint,
  version: cell.version,
});

const cellVersion = (cell: Cell): Protocol.CellVersion => ({
  etag: cell.etag,
  code_fingerprint: cell.code_fingerprint,
  version: cell.version,
});

/** The cell's inputs, for code that rebuilds a document from another one. */
export const cellInput = (cell: Cell): Protocol.CellInput => ({
  id: cell.id,
  code: cell.code,
  name: cell.name,
  config: cell.config,
});

/**
 * Commits staged content as the next revision.
 *
 * Cells whose etag did not change keep their version. When nothing changed, the
 * state is returned as it was and the version stays.
 */
function commit(
  state: State,
  staged: ReadonlyArray<Cell>,
  appConfig: Readonly<Record<string, Protocol.Json>>,
  touched: ReadonlyMap<string, boolean>,
): Applied {
  const candidate = build(
    { ...state, appConfig },
    new Map(staged.map((cell) => [cell.id, cell])),
  );

  const changed = staged.filter((cell) => state.cells.get(cell.id)?.etag !== cell.etag);

  const removed = state.cells
    .values()
    .filter((cell) => !candidate.cells.has(cell.id))
    .map((cell) => cell.id)
    .toArray();

  const revised =
    changed.length > 0 || removed.length > 0 || candidate.etag !== state.etag;

  const version = revised ? state.version + 1 : state.version;
  const cells = new Map<string, Cell>();

  for (const cell of staged) {
    const previous = state.cells.get(cell.id);
    cells.set(
      cell.id,
      previous?.etag === cell.etag
        ? previous
        : { ...cell, version, created: previous?.created ?? version },
    );
  }

  const next = revised ? { ...candidate, cells, version } : state;

  // Cell ids come from clients, so the record is built from entries: an id such as
  // `__proto__` stays an own key instead of setting the record's prototype.
  const versions: Record<string, Protocol.CellVersion | null> = Object.fromEntries(
    [...touched].map(([id, put]) => {
      const cell = next.cells.get(id);

      return [id, put && cell ? cellVersion(cell) : null];
    }),
  );

  return {
    _tag: "Applied",
    state: next,
    changed: changed.map((cell) => next.cells.get(cell.id) ?? cell),
    removed,
    cells: versions,
  };
}

/**
 * Applies `changes` in order as one unit, or none of them.
 *
 * Every precondition is checked against `state`, the document as it was when the
 * request arrived, so one request can create a cell and then place it with the order
 * etag the client read. `create_cell` is stale when the id exists, including a cell
 * deleted earlier in the same batch. `replace_cell` and `delete_cell` are stale when
 * the cell is missing or its etag differs, unless the base is `*`. `set_order` is
 * stale unless its base is `*` or the order etag, and invalid unless it names every
 * cell exactly once after the earlier changes in the batch.
 */
export function apply(
  state: State,
  changes: ReadonlyArray<Protocol.Change>,
): Applied | Stale | Invalid {
  const staged = new Map(state.cells);
  const touched = new Map<string, boolean>();

  const matches = (base: string, id: string) =>
    base === "*" || state.cells.get(id)?.etag === base;

  const stale = (index: number, id: string): Stale => {
    const cell = state.cells.get(id);

    return cell === undefined
      ? { _tag: "Stale", index, cell: null, message: `The document has no cell ${id}` }
      : {
          _tag: "Stale",
          index,
          cell: cellRecord(state, cell),
          message: `Cell ${id} has changed since it was read`,
        };
  };

  for (const [index, change] of changes.entries()) {
    switch (change.kind) {
      case "create_cell": {
        const id = change.cell.id;

        if (state.cells.has(id) || staged.has(id)) {
          return { ...stale(index, id), message: `Cell ${id} already exists` };
        }
        staged.set(id, makeCell(change.cell, state.fingerprint, state.version));
        touched.set(id, true);
        break;
      }

      case "replace_cell": {
        const id = change.cell.id;

        if (!staged.has(id) || !matches(change.base_etag, id)) {
          return stale(index, id);
        }
        staged.set(id, makeCell(change.cell, state.fingerprint, state.version));
        touched.set(id, true);
        break;
      }

      case "delete_cell": {
        if (!staged.has(change.id) || !matches(change.base_etag, change.id)) {
          return stale(index, change.id);
        }

        staged.delete(change.id);
        touched.set(change.id, false);
        break;
      }

      case "set_order": {
        if (change.base_etag !== "*" && change.base_etag !== state.orderEtag) {
          return {
            _tag: "Stale",
            index,
            cell: null,
            message: "The order of the cells has changed since it was read",
          };
        }

        const order = new Set<string>(change.order);

        if (
          order.size !== change.order.length ||
          order.size !== staged.size ||
          change.order.some((id) => !staged.has(id))
        ) {
          return {
            _tag: "Invalid",
            index,
            message: `change ${index} must name every cell exactly once`,
          };
        }

        const reordered = new Map<string, Cell>();

        for (const id of change.order) {
          const cell = staged.get(id);

          if (cell) {
            reordered.set(id, cell);
          }
        }

        staged.clear();

        for (const [id, cell] of reordered) {
          staged.set(id, cell);
        }
        break;
      }
    }
  }

  return commit(state, [...staged.values()], state.appConfig, touched);
}

/**
 * Whether `changes` replace the code of cells and nothing else.
 *
 * A change to a cell that `state` lacks counts as one, and {@link apply} finds it stale.
 */
export const onlyCode = (state: State, changes: ReadonlyArray<Protocol.Change>) =>
  changes.every((change) => {
    if (change.kind !== "replace_cell") {
      return false;
    }
    const cell = state.cells.get(change.cell.id);

    return (
      cell === undefined ||
      makeCell({ ...change.cell, code: cell.code }, state.fingerprint, 0).etag ===
        cell.etag
    );
  });

/**
 * Replaces the whole content, as when the store changed or a save rewrote code.
 *
 * Cells keep their versions when their content is unchanged. With `saved`, the new
 * content is also the revision the store holds.
 */
export function replace(
  state: State,
  content: {
    readonly cells: ReadonlyArray<Protocol.CellInput>;
    readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
    readonly saved?: boolean | undefined;
  },
): Applied {
  const ids = new Set<string>();

  const staged = content.cells.map((input) => {
    if (ids.has(input.id)) {
      throw new Error(`Duplicate cell id ${input.id}`);
    }
    ids.add(input.id);

    return makeCell(input, state.fingerprint, state.version);
  });

  const touched = new Map<string, boolean>();

  for (const cell of staged) {
    if (state.cells.get(cell.id)?.etag !== cell.etag) {
      touched.set(cell.id, true);
    }
  }

  for (const id of state.cells.keys()) {
    if (!ids.has(id)) {
      touched.set(id, false);
    }
  }

  const applied = commit(
    state,
    staged,
    structuredClone(content.appConfig ?? state.appConfig),
    touched,
  );

  return content.saved
    ? { ...applied, state: { ...applied.state, savedEtag: applied.state.etag } }
    : applied;
}

/**
 * Records `etag` as the revision the store holds.
 *
 * The revision may precede the current one when the document changed while it was
 * being written. Null says that the store holds something the host does not know.
 */
export const markSaved = (state: State, etag: Protocol.Etag | null): State =>
  state.savedEtag === etag ? state : { ...state, savedEtag: etag };
