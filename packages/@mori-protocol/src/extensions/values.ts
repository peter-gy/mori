/** Revision-addressed reads of a notebook variable.
 * @module
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, HttpApiSchema, OpenApi } from "effect/http-api";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { ExecutionId, Timestamp, Variable } from "@marimo-team/host-protocol/Schemas";
import { defineHostExtension, notebookGroup } from "../defineHostExtension.ts";
import * as P from "../Parameters.ts";

/** A form a host writes a value in. */
export const Encoding = Schema.Literals(["arrow", "json"]).annotate({
  identifier: "MoriValueEncoding",
  description:
    "`json` for `application/json`, `arrow` for a table as an Apache Arrow IPC stream.",
});

/** The media type of each {@link Encoding}. */
export const mediaTypes = {
  arrow: "application/vnd.apache.arrow.stream",
  json: "application/json",
} as const;

/** The name holds another revision than the request names. */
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

/** The request accepts none of the encodings the value has. */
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

const read = HttpApiEndpoint.get("read", "/value", {
  params: P.notebook,
  query: Schema.Struct({
    name: Schema.String.annotateKey({ description: "The variable's name." }),
    executionId: ExecutionId.annotateKey({
      description: "The `execution_id` of the variable's published revision.",
    }),
    update: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotateKey({
      description: "The `update` of the variable's published revision.",
    }),
  }).pipe(
    Schema.encodeKeys({
      name: "name",
      executionId: "execution_id",
      update: "update",
    }),
  ),
  headers: Schema.Struct({
    accept: Schema.optionalKey(
      Schema.String.annotateKey({
        description:
          "The media types the client reads. Omitted, the host sends the value's own.",
      }),
    ),
  }),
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
        "mori-capture": Schema.Literals(["sample", "snapshot"]).annotate({
          description:
            "`sample` when the live runtime gave the bytes, `snapshot` when the host kept them.",
        }),
        "mori-digest": Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)).annotate(
          {
            description: "SHA-256 of the response bytes in lowercase hexadecimal.",
          },
        ),
        "mori-captured-at": Timestamp,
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
})
  .annotate(
    OpenApi.Description,
    "Answers the value the variable held at the revision the stream published. Another revision answers `stale-revision` with the variable as it now is.",
  )
  .annotate(OpenApi.Identifier, "mori.value.read")
  .annotate(OpenApi.Summary, "Read a variable's value at a revision");

export default defineHostExtension({
  name: "mori.value",
  objects: [],
  groups: [notebookGroup("mori.value", [read])],
});
