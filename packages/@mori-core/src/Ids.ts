/**
 * Opaque identifiers for the objects a host publishes.
 *
 * Each identifier is a short prefix and 80 random bits in Crockford base32, the same
 * shape marimo uses, such as `run-0f3k9q2m7d1x8c4v`. Owners decide whether an
 * identifier is still live, so identifiers carry no meaning beyond their prefix.
 *
 * @module
 */
import { Schemas } from "./Protocol.ts";
import type * as Protocol from "./Protocol.ts";

const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";

/**
 * Mints an identifier with `prefix`, a hyphen, and 16 base32 characters.
 *
 * @example
 * ```ts
 * import * as Ids from "@mori/core/Ids";
 *
 * Ids.make("job"); // "job-4c1x0m9k2q7d3f8v"
 * ```
 */
export function make(prefix: string): string {
  // 256 is a multiple of 32, so masking each byte keeps every character equally likely.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let body = "";

  for (const byte of bytes) {
    body += alphabet[byte & 31];
  }

  return `${prefix}-${body}`;
}

/** Mints a notebook id, prefixed `nb`. */
export const notebook = (): Protocol.NotebookId => Schemas.NotebookId.make(make("nb"));

/** Mints a run id, prefixed `run`. */
export const run = (): Protocol.RunId => Schemas.RunId.make(make("run"));

/** Mints an execution id, prefixed `exec`. */
export const execution = (): Protocol.ExecutionId =>
  Schemas.ExecutionId.make(make("exec"));

/** Mints an item id for an output, console entry, input, or variable, prefixed `item`. */
export const item = (): Protocol.ItemId => Schemas.ItemId.make(make("item"));

/** Mints a runtime id, prefixed `rt`. */
export const runtime = (): Protocol.RuntimeId => Schemas.RuntimeId.make(make("rt"));

/** Mints an attachment id, prefixed `att`. */
export const attachment = (): Protocol.AttachmentId =>
  Schemas.AttachmentId.make(make("att"));
