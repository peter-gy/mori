import { mediaTypes } from "../protocol/extensions/values.js";
export { mediaTypes };
/** Maximum bytes per JSON capture. */
export declare const jsonLimit: number;
/** Maximum bytes per Arrow IPC stream. */
export declare const arrowLimit: number;
/** A self-contained value, captured before its revision guard is released. */
export interface Capture {
    readonly encoding: keyof typeof mediaTypes;
    readonly chunks: ReadonlyArray<Uint8Array>;
    readonly mode: "sample" | "snapshot";
    readonly capturedAt: string;
}
/** Why a value has no form in which it leaves its engine. */
export interface Refusal {
    readonly refused: string;
}
/**
 * What a read answers: the bytes, the representation there is when the caller declines
 * them, or why there is none.
 */
export type ReadResult = Capture | Refusal | {
    readonly encoding: Capture["encoding"];
    readonly mode: Capture["mode"];
};
/** Serializes a sample under the transfer contract, with a bound on the writer. */
export declare function json(value: unknown, limit?: number): Capture;
/** Whether a media range accepts this encoding, honoring the most specific match. */
export declare function accepts(header: string | undefined, encoding: Capture["encoding"]): boolean;
