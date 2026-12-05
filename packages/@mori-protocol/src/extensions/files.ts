/**
 * Imports a bounded file into a project that offers file import, and lists the file
 * types the project imports.
 *
 * @module
 */
import { Schemas } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api";
import { defineHostExtension, projectGroup } from "../defineHostExtension.ts";

/** The largest supported browser upload, in bytes. */
export const maxUploadBytes = 16 * 1024 * 1024;

/** A file type a project imports. */
export const Format = Schema.Struct({
  /** The filename extension with its leading period, such as `.csv`. */
  extension: Schema.String.check(Schema.isPattern(/^\.[A-Za-z0-9]+$/)),
  /** The name people know the format by, such as `CSV`. */
  label: Schema.String,
}).annotate({ identifier: "MoriFileFormat" });
export type Format = typeof Format.Type;

/** The file types a project imports and the largest file it accepts. */
export const Formats = Schema.Struct({
  formats: Schema.Array(Format),
  max_bytes: Schema.Int,
}).annotate({ identifier: "MoriFileFormats" });
export type Formats = typeof Formats.Type;

const projectParams = Schema.Struct({ projectId: Schemas.ProjectId }).pipe(
  Schema.encodeKeys({ projectId: "project_id" }),
);

const formats = HttpApiEndpoint.get("formats", "/formats", {
  params: projectParams,
  success: Formats,
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.files.formats")
  .annotate(OpenApi.Summary, "List the file types a project imports");

const importFile = HttpApiEndpoint.post("import", "/", {
  params: projectParams,
  query: Schema.Struct({ filename: Schema.NonEmptyString }),
  headers: Schema.Struct({ idempotencyKey: Schema.NonEmptyString }).pipe(
    Schema.encodeKeys({ idempotencyKey: "idempotency-key" }),
  ),
  payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
  success: Schemas.Notebook.pipe(HttpApiSchema.status(201)),
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.files.import")
  .annotate(OpenApi.Summary, "Import a data file and register its notebook");

/** The file extension's routes, on a project that imports files. */
export const groups = [projectGroup("mori.files", [formats, importFile])] as const;

export default defineHostExtension({ name: "mori.files", groups });
