import type * as Protocol from "./Protocol.js";
/**
 * Computes the opaque code identity that executions report and clients compare.
 *
 * Hosts choose a scheme for their language. The default identifies the exact source.
 */
export type Fingerprint = (code: string) => string;
/** Fingerprints the exact source as `text-v1:` and its SHA-256 digest. */
export declare const textFingerprint: Fingerprint;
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
/** Converts `\r\n` and `\r` line endings to `\n` and drops a leading byte order mark. */
export declare const normalize: (code: string) => string;
/** The settings of a cell that sets none. */
export declare const defaultConfig: Protocol.CellConfig;
/** Builds version 1 of a document. Cell ids must be unique. */
export declare function make(options: Options): State;
/** The document record clients read. */
export declare const record: (state: State) => Protocol.Document;
/** The record clients read for `cell`. */
export declare const cellRecord: (state: State, cell: Cell) => Protocol.Cell;
/** The cell's inputs, for code that rebuilds a document from another one. */
export declare const cellInput: (cell: Cell) => Protocol.CellInput;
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
export declare function apply(state: State, changes: ReadonlyArray<Protocol.Change>): Applied | Stale | Invalid;
/**
 * Whether `changes` replace the code of cells and nothing else.
 *
 * A change to a cell that `state` lacks counts as one, and {@link apply} finds it stale.
 */
export declare const onlyCode: (state: State, changes: ReadonlyArray<Protocol.Change>) => boolean;
/**
 * Replaces the whole content, as when the store changed or a save rewrote code.
 *
 * Cells keep their versions when their content is unchanged. With `saved`, the new
 * content is also the revision the store holds.
 */
export declare function replace(state: State, content: {
    readonly cells: ReadonlyArray<Protocol.CellInput>;
    readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
    readonly saved?: boolean | undefined;
}): Applied;
/**
 * Records `etag` as the revision the store holds.
 *
 * The revision may precede the current one when the document changed while it was
 * being written. Null says that the store holds something the host does not know.
 */
export declare const markSaved: (state: State, etag: Protocol.Etag | null) => State;
