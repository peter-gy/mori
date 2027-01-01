/**
 * How a composite host moves values between engines, and the JSON they carry.
 *
 * A composite host reads a value from the engine that holds it, as `mori.value.read` does,
 * and the engine serializes it with {@link encode}. The host hands each engine a
 * {@link Spool}, from which an import cell loads a staged value and decodes it with
 * {@link decode}. Every engine applies the same contract, so a value either crosses
 * exactly or is refused with the path that keeps it from crossing.
 *
 * The contract is a subset of JSON. Objects are plain, with string keys. Arrays have
 * no holes. Numbers are finite, and integers stay within ±(2⁵³ − 1), so every number
 * reads back as the same value in Python and JavaScript. A larger whole number of a
 * floating-point type crosses with an exponent, such as `1e+17`, which no engine reads
 * as an integer. Values nest at most 64 levels.
 *
 * @example
 * ```ts
 * import { Result } from "effect";
 * import * as Transfer from "@mori/core/Transfer";
 *
 * Transfer.encode({ customers: [1, 2] }, 1024); // Result.succeed('{"customers":[1,2]}')
 * Result.isFailure(Transfer.encode(new Map(), 1024)); // true
 * ```
 *
 * @module
 */
import { Result, Schema } from "effect";
import type { Effect } from "effect";
declare const TransferError_base: Schema.Class<TransferError, Schema.TaggedStruct<"@mori/core/TransferError", {
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/** A value that could not cross, or a load the spool refused. */
export declare class TransferError extends TransferError_base {
}
/** Where a host's import cells reach the values a composite owns. */
export interface Spool {
    /** A staged Arrow table as a bounded SQL relation for a SQL bridge. */
    readonly loadTable?: (request: {
        readonly notebookId: string;
        readonly handle: string;
        /** The engine that will run the relation's SQL. */
        readonly dialect: "duckdb" | "sqlite";
    }) => Effect.Effect<{
        sql: string;
        count: number;
    }, TransferError>;
    /**
     * The JSON of the value staged for `notebookId` under `handle`.
     *
     * Fails for a handle the composite did not stage for that notebook's current work.
     */
    readonly load: (request: {
        readonly notebookId: string;
        readonly handle: string;
    }) => Effect.Effect<string, TransferError>;
}
/** How deeply values may nest. */
export declare const depth = 64;
/** Revives each JSON integer that a double may not hold exactly as a bigint. */
export declare const integers: (_: string, item: unknown, { source }: {
    source?: string;
}) => unknown;
/**
 * Serializes `value` under the contract, refusing it once the text passes `limit` bytes.
 *
 * The writer stops as soon as the UTF-8 text grows past the limit. It enumerates the
 * own keys of each object it reaches once, and reads a key's descriptor and value only
 * when it reaches that key, so a refusal reads nothing past the point that passed the
 * limit, and a long string is escaped a slice at a time. Beyond the limit's worth of
 * output, the work is that one enumeration per object reached, which a proxy's own
 * trap performs, as code of the cell that made the value. A JavaScript number is a
 * double, so a whole one of any size crosses, while a bigint crosses only within the safe
 * range. An object with an enumerable symbol key is refused, since
 * JSON would drop the field.
 */
export declare function encode(value: unknown, limit: number): Result.Result<string, string>;
/** Parses JSON text under the contract, refusing what a producer could not have written. */
export declare function decode(text: string): Result.Result<unknown, string>;
export {};
