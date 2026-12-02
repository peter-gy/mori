/** Values a running engine exposes for interactive editing.
 *
 * @module
 */
import * as NumberGrid from "../NumberGrid.ts";
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { NotebookId, RuntimeId } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, OpenApi } from "effect/http-api";

/** The numeric interval is inclusive. Values are spaced by step starting at min. */
export const Control = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("number"),
    min: Schema.Finite,
    max: Schema.Finite,
    step: Schema.Finite.check(Schema.isGreaterThan(0)),
  }).check(Schema.makeFilter((range) => range.min <= range.max)),
  Schema.Struct({ kind: Schema.Literal("boolean") }),
  Schema.Struct({ kind: Schema.Literal("text") }),
  Schema.Struct({ kind: Schema.Literal("json") }),
]);
export type Control = typeof Control.Type;

/** Whether a JSON value is in the control's declared domain. */
export function accepts(control: Control, value: Schema.Json): boolean {
  switch (control.kind) {
    case "number":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= control.min &&
        value <= control.max &&
        NumberGrid.contains(value, control.min, control.step)
      );
    case "text":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "json":
      return true;
  }
}

const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_.-]*$/));
const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** A binding's current value and the identity a client must echo when committing. */
export const Binding = Schema.Struct({
  id: Id,
  runtime_id: RuntimeId,
  revision: Revision,
  control: Control,
  value: Schema.Json,
})
  .check(Schema.makeFilter((binding) => accepts(binding.control, binding.value)))
  .annotate({ identifier: "MoriBinding" });
export type Binding = typeof Binding.Type;

/** Replaces a value if the binding still belongs to this runtime and revision. */
export const Commit = Schema.Struct({
  runtime_id: RuntimeId,
  revision: Revision,
  value: Schema.Json,
}).annotate({ identifier: "MoriBindingCommit" });
export type Commit = typeof Commit.Type;

/** A newer runtime or binding revision superseded the client's edit. */
export class StaleBindingProblem extends HttpApiError.Problem<StaleBindingProblem>()(
  "StaleBindingProblem",
  { type: "urn:mori:problem:stale-binding", status: 412, title: "Stale binding" },
  { binding: Schema.NullOr(Binding) },
) {}

const commit = HttpApiEndpoint.post(
  "commitBinding",
  "/notebooks/:notebook_id/runtime/bindings/:id/commit",
  {
    params: Schema.Struct({ notebookId: NotebookId, id: Id }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id" }),
    ),
    headers: Schema.Struct({ idempotencyKey: Schema.NonEmptyString }).pipe(
      Schema.encodeKeys({ idempotencyKey: "idempotency-key" }),
    ),
    payload: Commit,
    success: Binding,
    error: [
      ...Problems.Mutation.members,
      Problems.NoRuntimeProblem,
      StaleBindingProblem,
    ],
  },
)
  .annotate(OpenApi.Identifier, "mori.binding.commit")
  .annotate(OpenApi.Summary, "Commit a value to a running engine");

export default defineFeature({
  notebook: { endpoints: [commit] },
  objects: [
    { kind: "mori.binding", schema: Binding, streams: ["notebook"], removable: true },
  ],
});
