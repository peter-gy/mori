/**
 * Names one version of an answer, so a browser that still holds it gets an empty `304`.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";

/** The tag of the bytes an answer sends. */
export const of = (body: Uint8Array) =>
  `"${NodeCrypto.createHash("sha256").update(body).digest("base64url")}"`;

/** Whether an `If-None-Match` header names `tag`, weakly or not. */
export const matches = (header: string | undefined, tag: string) =>
  (header ?? "")
    .split(",")
    .map((entry) => entry.trim().replace(/^W\//, ""))
    .some((entry) => entry === tag || entry === "*");
