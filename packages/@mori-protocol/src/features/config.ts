/**
 * Writes a notebook's app config, where clients keep the state they share beside the
 * cells, such as the canvas and the notebook's guide for agents.
 *
 * The [spec](../../features/config/spec.md) defines the request, the keys a host
 * validates, and how the change reaches every client.
 *
 * @module
 */
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { EditResponse, NotebookId } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api";

/** The body of `mori.notebook.configure`. */
export const Configure = Schema.Struct({
  base_etag: Schema.String.annotateKey({
    description: "The document's `app_config_etag` as last read, or `*`.",
  }),
  set: Schema.Record(Schema.String, Schema.NullOr(Schema.Json)).annotateKey({
    description:
      "Top-level keys to replace. Null removes a key. Keys left out keep their values.",
  }),
}).annotate({ identifier: "MoriConfigure" });
export type Configure = typeof Configure.Type;

const configure = HttpApiEndpoint.post(
  "configure",
  "/notebooks/:notebook_id/app-config",
  {
    params: Schema.Struct({ notebookId: NotebookId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id" }),
    ),
    headers: Schema.Struct({ idempotencyKey: Schema.NonEmptyString }).pipe(
      Schema.encodeKeys({ idempotencyKey: "idempotency-key" }),
    ),
    payload: Configure,
    success: EditResponse.pipe(HttpApiSchema.status(200)),
    error: [...Problems.Mutation.members, Problems.PreconditionFailedProblem],
  },
)
  .annotate(OpenApi.Identifier, "mori.notebook.configure")
  .annotate(OpenApi.Summary, "Change the notebook's app config")
  .annotate(
    OpenApi.Description,
    "Replaces the top-level app config keys in `set` if the app config is still the one `base_etag` names, and publishes the document to every client. A stale etag is `precondition-failed` with the document as it now is. The host checks `mori.canvas` and `mori.guide` against their schemas, and refuses other `mori.` keys, which the host itself owns.",
  );

export default defineFeature({ notebook: { endpoints: [configure] } });
