/** Bounded value captures returned by notebook backends.
 * @module
 */
import { Result } from "effect";
import { mediaTypes } from "@mori/protocol/Values";
import * as Transfer from "./Transfer.ts";

export { mediaTypes };
/** Maximum bytes per JSON capture. */
export const jsonLimit = 16 * 1024 * 1024;
/** Maximum bytes per Arrow IPC stream. */
export const arrowLimit = 256 * 1024 * 1024;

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
export type ReadResult =
  | Capture
  | Refusal
  | { readonly encoding: Capture["encoding"]; readonly mode: Capture["mode"] };

/** Serializes a sample under the transfer contract, with a bound on the writer. */
export function json(value: unknown, limit = jsonLimit): Capture {
  const encoded = Transfer.encode(value, limit);
  if (Result.isFailure(encoded)) {
    throw new Error(encoded.failure);
  }
  return {
    encoding: "json",
    chunks: [new TextEncoder().encode(encoded.success)],
    mode: "sample",
    capturedAt: new Date().toISOString(),
  };
}

/** Whether a media range accepts this encoding, honoring the most specific match. */
export function accepts(header: string | undefined, encoding: Capture["encoding"]) {
  const type = mediaTypes[encoding];
  let specificity = -1;
  let quality = 0;
  for (const entry of (header ?? "*/*").toLowerCase().split(",")) {
    const [range, ...parameters] = entry.trim().split(/\s*;\s*/);
    const rank =
      range === type ? 2 : range === "application/*" ? 1 : range === "*/*" ? 0 : -1;
    if (rank < 0 || rank < specificity) {
      continue;
    }
    const q = Number(
      parameters.find((parameter) => parameter.startsWith("q="))?.slice(2) ?? 1,
    );
    quality = Math.max(rank === specificity ? quality : 0, q >= 0 && q <= 1 ? q : 0);
    specificity = rank;
  }
  return quality > 0;
}
