/**
 * What a client's streams have shown of a notebook, for a request sent again.
 *
 * A host answers a repeated request with its first answer. When the caller had already
 * been shown that the work was since replaced or had finished, it asks for that work
 * anew, and the old answer would be wrong. Versions only grow while a host runs, so a
 * later document that holds another version of a cell shows that the cell was replaced.
 *
 * @module
 */
import type { NotebookStreamEvent } from "../Client.js";
import type { DocumentOutput, RuntimeOutput } from "../../protocol/Schemas.js";
import type { Owned } from "./owned.js";
/** What a stream or a reply says of the document. */
type Document = Pick<DocumentOutput, "version" | "order_etag" | "app_config_etag" | "saved_etag">;
/** What an edit, a save or a configuration answers. */
interface Edited {
    readonly document: Document;
    readonly cells: Readonly<Record<string, {
        readonly version: number;
    } | null>>;
}
type Runtime = Pick<RuntimeOutput, "id" | "created_at" | "state">;
/** The latest records of one notebook stream. */
export interface Shown {
    /** Whether they are whole, which they are from `ready` until the next snapshot. */
    readonly complete: boolean;
    readonly document: Document | null;
    /** The version of each cell, by id. */
    readonly cells: ReadonlyMap<string, number>;
    readonly runs: ReadonlySet<string>;
    readonly runtime: Runtime | null;
}
/** The records of a stream that is still read, in a map and a set its reader writes. */
export interface Seen extends Shown {
    readonly cells: Map<string, number>;
    readonly runs: Set<string>;
}
export declare const empty: () => Seen;
/** Takes in one event of the stream, writing into what `maps` still owns. */
export declare const see: (shown: Seen, event: NotebookStreamEvent, maps: Owned) => Seen;
/** Whether a later document no longer holds what an edit made of its cells or their order. */
export declare const replacedEdit: (ordered: boolean) => (shown: Shown, reply: Edited) => boolean;
/** Whether a later document holds another app config than the one a request made. */
export declare const replacedConfig: (shown: Shown, reply: Edited) => boolean;
/** Whether a later document is not the one a save stored. */
export declare const replacedSave: (shown: Shown, reply: Edited) => boolean;
/** Whether the run a request made was on show, so that asking again means another. */
export declare const knownRun: (shown: Shown, reply: {
    readonly id: string;
}) => boolean;
/** Whether the runtime a start made has ended, or another took its place. */
export declare const endedRuntime: ({ runtime }: Shown, reply: Runtime) => boolean;
export {};
