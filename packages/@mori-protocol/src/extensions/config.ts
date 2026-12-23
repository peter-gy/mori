/**
 * Writes a notebook's app config, where clients keep the state they share beside the
 * cells, such as the canvas and the notebook's guide for agents.
 *
 * The [spec](../../extensions/config/spec.md) defines the request, the keys a host
 * validates, and how the change reaches every client.
 *
 * @module
 */
import * as Problems from "@marimo-team/host-protocol/Problems";
import { EditResponse, Etag, NotebookId } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api";
import { defineHostExtension, notebookGroup } from "../defineHostExtension.ts";

/**
 * The body of `mori.notebook.configure`. A request names at least one of `set` and
 * `remove`, and no key in both.
 */
export const Configure = Schema.Struct({
  base_etag: Etag.annotateKey({
    description:
      "The document's `app_config_etag` as last read, or `*` to change whatever is there.",
  }),
  set: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)).annotateKey({
    description:
      "Top-level keys and their new values. Null is a value like any other. Keys left out keep theirs.",
  }),
  remove: Schema.optionalKey(Schema.Array(Schema.String)).annotateKey({
    description: "Top-level keys to remove. A key the app config lacks is ignored.",
  }),
})
  .check(
    Schema.makeFilter(
      ({ set, remove }) =>
        (set !== undefined || remove !== undefined) &&
        !remove?.some((key) => set !== undefined && Object.hasOwn(set, key)),
      {
        expected: "`set`, `remove`, or both, with no key in both",
        toJsonSchema: () => ({
          anyOf: [{ required: ["set"] }, { required: ["remove"] }],
        }),
      },
    ),
  )
  .annotate({
    identifier: "MoriConfigure",
    description: "A change to a notebook's top-level app config keys.",
  });
export type Configure = typeof Configure.Type;

/** The keys a {@link Configure} sets and removes. */
export type Change = Pick<Configure, "set" | "remove">;

const configure = HttpApiEndpoint.post("configure", "/app-config", {
  params: Schema.Struct({ notebookId: NotebookId }).pipe(
    Schema.encodeKeys({ notebookId: "notebook_id" }),
  ),
  headers: Schema.Struct({ idempotencyKey: Schema.NonEmptyString }).pipe(
    Schema.encodeKeys({ idempotencyKey: "idempotency-key" }),
  ),
  payload: Configure,
  success: EditResponse.pipe(HttpApiSchema.status(200)),
  error: [...Problems.Mutation.members, Problems.PreconditionFailedProblem],
})
  .annotate(OpenApi.Identifier, "mori.notebook.configure")
  .annotate(OpenApi.Summary, "Change the notebook's app config")
  .annotate(
    OpenApi.Description,
    "Replaces the top-level app config keys in `set` and removes those in `remove` if the app config is still the one `base_etag` names, and publishes the document to every client. A stale etag is `precondition-failed` with the document as it now is. The host checks `mori.canvas` and `mori.guide` against their schemas, and refuses other `mori.` keys, which the host itself owns.",
  );

export default defineHostExtension({
  name: "mori.notebook",
  objects: [],
  groups: [notebookGroup("mori.notebook", [configure])],
});
