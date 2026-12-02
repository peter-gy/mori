/** Imports a bounded file into a project that offers file import. @module */
import { defineFeature, Schemas } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api";

/** The largest supported browser upload, in bytes. */
export const maxUploadBytes = 16 * 1024 * 1024;

const importFile = HttpApiEndpoint.post("importFile", "/projects/:project_id/files", {
  params: Schema.Struct({ projectId: Schemas.ProjectId }).pipe(
    Schema.encodeKeys({ projectId: "project_id" }),
  ),
  query: Schema.Struct({ filename: Schema.NonEmptyString }),
  headers: Schema.Struct({ idempotencyKey: Schema.NonEmptyString }).pipe(
    Schema.encodeKeys({ idempotencyKey: "idempotency-key" }),
  ),
  payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
  success: Schemas.Notebook.pipe(HttpApiSchema.status(201)),
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.file.import")
  .annotate(OpenApi.Summary, "Import a data file and register its notebook");

export default defineFeature({ catalog: { endpoints: [importFile] } });
