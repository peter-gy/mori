import type * as Protocol from "./Protocol.js";
/**
 * Mints an identifier with `prefix`, a hyphen, and 16 base32 characters.
 *
 * @example
 * ```ts
 * import * as Ids from "mori/core/Ids";
 *
 * Ids.make("job"); // "job-4c1x0m9k2q7d3f8v"
 * ```
 */
export declare function make(prefix: string): string;
/** Mints a notebook id, prefixed `nb`. */
export declare const notebook: () => Protocol.NotebookId;
/** Mints a run id, prefixed `run`. */
export declare const run: () => Protocol.RunId;
/** Mints an execution id, prefixed `exec`. */
export declare const execution: () => Protocol.ExecutionId;
/** Mints an item id for an output, console entry, input, or variable, prefixed `item`. */
export declare const item: () => Protocol.ItemId;
/** Mints a runtime id, prefixed `rt`. */
export declare const runtime: () => Protocol.RuntimeId;
/** Mints an attachment id, prefixed `att`. */
export declare const attachment: () => Protocol.AttachmentId;
