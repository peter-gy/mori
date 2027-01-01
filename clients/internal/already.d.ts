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
import type { Configure } from "../../protocol/extensions/config.js";
import type { CellOutput, Change, DocumentOutput } from "../../protocol/Schemas.js";
/** What a host says of a stale edit. */
export interface Stale {
    /** The position of the first stale change. */
    readonly index: number;
    /** The cell that change named, or null when there is none. */
    readonly cell: Omit<CellOutput, "notebook_id" | "code_fingerprint" | "version"> | null;
    readonly document: Pick<DocumentOutput, "order" | "order_etag" | "app_config" | "app_config_etag">;
}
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
export declare const rest: (changes: ReadonlyArray<Change>, stale: Stale) => Rest<ReadonlyArray<Change>> | null;
/** A stale configuration against the app config as it is, or null when that differs. */
export declare const configured: (request: typeof Configure.Encoded, { document }: Pick<Stale, "document">) => Rest<typeof Configure.Encoded> | null;
