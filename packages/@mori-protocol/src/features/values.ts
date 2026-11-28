/** Revision-addressed reads of a notebook variable.
 * @module
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, HttpApiSchema, OpenApi } from "effect/http-api";
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { ExecutionId, NotebookId, Variable } from "@marimo-team/host-protocol/Schemas";

export const Encoding = Schema.Literals(["arrow", "json"]).annotate({
  identifier: "ValueEncoding",
});

export const mediaTypes = {
  arrow: "application/vnd.apache.arrow.stream",
  json: "application/json",
} as const;

export class StaleRevisionProblem extends HttpApiError.Problem<StaleRevisionProblem>()(
  "StaleRevisionProblem",
  { type: "urn:mori:problem:stale-revision", status: 412, title: "Stale revision" },
  {
    variable: Schema.NullOr(Variable).annotateKey({
      description: "The variable bound to the name now, or null when no variable is.",
    }),
  },
  { description: "The name does not hold the requested revision." },
) {}

export class NotAcceptableProblem extends HttpApiError.Problem<NotAcceptableProblem>()(
  "NotAcceptableProblem",
  { type: "urn:mori:problem:not-acceptable", status: 406, title: "Not acceptable" },
  {
    encodings: Schema.Array(Encoding).annotateKey({
      description:
        "The encodings the host can produce for this value. Empty when none.",
    }),
  },
  {
    description:
      "The host cannot encode the value in a media type the request accepts.",
  },
) {}

export const ReadValue = HttpApiEndpoint.get(
  "readValue",
  "/notebooks/:notebook_id/value",
  {
    params: Schema.Struct({ notebookId: NotebookId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id" }),
    ),
    query: Schema.Struct({
      name: Schema.String,
      executionId: ExecutionId,
      update: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }).pipe(
      Schema.encodeKeys({
        name: "name",
        executionId: "execution_id",
        update: "update",
      }),
    ),
    headers: Schema.Struct({ accept: Schema.optionalKey(Schema.String) }),
    success: [
      HttpApiSchema.StreamUint8Array({ contentType: mediaTypes.arrow }),
      HttpApiSchema.WithHeaders(
        Schema.Union([
          Schema.Null,
          Schema.Boolean,
          Schema.Finite,
          Schema.String,
          Schema.Array(Schema.Json),
          Schema.Record(Schema.String, Schema.Json),
        ]).annotate({
          identifier: "MoriJsonValue",
          description: "A JSON scalar, array, or object.",
        }),
        {
          "mori-capture": Schema.Literals(["sample", "snapshot"]),
          "mori-digest": Schema.String.check(
            Schema.isPattern(/^[0-9a-f]{64}$/),
          ).annotate({
            description: "SHA-256 of the response bytes in lowercase hexadecimal.",
          }),
          "mori-captured-at": Schema.String.annotate({
            format: "date-time",
            description: "Time when the host captured the bytes.",
          }),
        },
      ),
    ],
    error: [
      ...Problems.Common.members,
      Problems.UnsupportedOperationProblem,
      Problems.NoRuntimeProblem,
      StaleRevisionProblem,
      NotAcceptableProblem,
    ],
  },
)
  .annotate(
    OpenApi.Description,
    "Pass the execution_id and nonnegative integer update of the variable's published revision.",
  )
  .annotate(OpenApi.Identifier, "mori.value.read")
  .annotate(OpenApi.Summary, "Read a variable's value at a revision");

export default defineFeature({ notebook: { endpoints: [ReadValue] } });
