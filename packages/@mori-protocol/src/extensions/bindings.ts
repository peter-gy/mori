/** Values a running engine exposes for interactive editing.
 *
 * @module
 */
import * as Problems from "@marimo-team/host-protocol/Problems";
import { NotebookId, RuntimeId } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, OpenApi } from "effect/http-api";
import * as NumberGrid from "../NumberGrid.ts";
import { defineHostExtension, notebookGroup } from "../defineHostExtension.ts";
import * as P from "../Parameters.ts";

const kind = <const Kind extends string>(name: Kind) =>
  Schema.Literal(name).annotateKey({ description: "Which values the control takes." });

const NumberControl = Schema.Struct({
  kind: kind("number"),
  min: Schema.Finite.annotateKey({
    description: "The least value, where the grid starts.",
  }),
  max: Schema.Finite.annotateKey({ description: "The greatest value, inclusive." }),
  step: Schema.Finite.check(Schema.isGreaterThan(0)).annotateKey({
    description:
      "The distance between two values. Every value is `min + k × step`, unless the control is `continuous`.",
  }),
  continuous: Schema.optionalKey(Schema.Literal(true)).annotateKey({
    description:
      "Present when any value between the bounds will do, and `step` only paces a control that moves in steps.",
  }),
})
  .annotate({ description: "A finite number between two bounds, on a grid or not." })
  .check(Schema.makeFilter((range) => range.min <= range.max))
  .annotate({ identifier: "MoriNumberControl" });

const BooleanControl = Schema.Struct({ kind: kind("boolean") }).annotate({
  identifier: "MoriBooleanControl",
  description: "A JSON boolean.",
});

const TextControl = Schema.Struct({ kind: kind("text") }).annotate({
  identifier: "MoriTextControl",
  description: "A JSON string.",
});

const JsonControl = Schema.Struct({ kind: kind("json") }).annotate({
  identifier: "MoriJsonControl",
  description: "Any JSON value, null included.",
});

/** The values a binding takes, tagged on `kind`. */
export const Control = Schema.Union([
  NumberControl,
  BooleanControl,
  TextControl,
  JsonControl,
]).annotate({
  identifier: "MoriBindingControl",
  description: "The values a binding takes, tagged on `kind`.",
});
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
        (control.continuous === true ||
          NumberGrid.contains(value, control.min, control.step))
      );
    case "text":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "json":
      return true;
  }
}

const Id = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_.-]*$/),
).annotateKey({
  description: "Names the binding within its runtime, such as `gravity`.",
});
const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Value = Schema.Json;

/** A binding's current value and the identity a client must echo when committing. */
export const Binding = Schema.Struct({
  id: Id,
  label: Schema.optionalKey(Schema.NonEmptyString).annotateKey({
    description:
      "What the author calls the value, such as `Each month`. Clients show the id without it.",
  }),
  runtime_id: RuntimeId.annotateKey({
    description: "The runtime that holds the value. A commit names it.",
  }),
  revision: Revision.annotateKey({
    description:
      "Counts the value's changes in this runtime, from zero. A commit names the one it replaces.",
  }),
  control: Control.annotateKey({
    description: "The values the binding takes, fixed when the runtime declares it.",
  }),
  value: Value.annotateKey({ description: "The value now, one `control` takes." }),
})
  .annotate({ description: "A value of a running engine that a client may change." })
  .check(Schema.makeFilter((binding) => accepts(binding.control, binding.value)))
  .annotate({ identifier: "MoriBinding" });
export type Binding = typeof Binding.Type;

/** What an engine declares of a binding. The host adds the runtime and the revision. */
export type Declaration = Pick<Binding, "id" | "label" | "value" | "control">;

/** Replaces a value if the binding still belongs to this runtime and revision. */
export const Commit = Schema.Struct({
  runtime_id: RuntimeId.annotateKey({
    description: "The binding's `runtime_id` when the gesture started.",
  }),
  revision: Revision.annotateKey({
    description: "The binding's `revision` when the gesture started.",
  }),
  value: Value.annotateKey({
    description: "The new value, which the binding's `control` must take.",
  }),
}).annotate({
  identifier: "MoriBindingCommit",
  description: "A new value for the binding at the revision the client saw.",
});
export type Commit = typeof Commit.Type;

/** A newer runtime or binding revision superseded the client's edit. */
export class StaleBindingProblem extends HttpApiError.Problem<StaleBindingProblem>()(
  "StaleBindingProblem",
  { type: "urn:mori:problem:stale-binding", status: 412, title: "Stale binding" },
  {
    binding: Schema.NullOr(Binding).annotateKey({
      description:
        "The binding as it now is, or null when the runtime has none with this id.",
    }),
  },
  { description: "The binding has another runtime or revision than the commit names." },
) {}

const commit = HttpApiEndpoint.post("commit", "/bindings/:id/commit", {
  params: Schema.Struct({
    notebookId: NotebookId.annotateKey({ description: "The notebook's id." }),
    id: Id,
  }).pipe(Schema.encodeKeys({ notebookId: "notebook_id" })),
  headers: P.idempotent,
  payload: Commit,
  success: Binding,
  error: [...Problems.Mutation.members, Problems.NoRuntimeProblem, StaleBindingProblem],
})
  .annotate(OpenApi.Identifier, "mori.binding.commit")
  .annotate(OpenApi.Summary, "Commit a value to a running engine")
  .annotate(
    OpenApi.Description,
    "Applies the value if the binding still has the runtime and revision the request names, publishes the binding with the next revision, and runs the cells that read it. A value the binding already holds changes nothing. Anything newer answers `stale-binding` with the current binding.",
  );

export default defineHostExtension({
  name: "mori.binding",
  objects: [
    { kind: "mori.binding", put: Binding, streams: ["notebook"], delete: true },
  ],
  groups: [notebookGroup("mori.binding", [commit])],
});
