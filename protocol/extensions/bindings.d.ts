/** Values a running engine exposes for interactive editing.
 *
 * @module
 */
import * as Problems from "../../marimo/Problems.js";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError } from "effect/http-api";
/** The values a binding takes, tagged on `kind`. */
export declare const Control: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"number">;
    readonly min: Schema.Finite;
    readonly max: Schema.Finite;
    readonly step: Schema.Finite;
    readonly continuous: Schema.optionalKey<Schema.Literal<true>>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"boolean">;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"text">;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"json">;
}>]>;
export type Control = typeof Control.Type;
/** Whether a JSON value is in the control's declared domain. */
export declare function accepts(control: Control, value: Schema.Json): boolean;
/** A binding's current value and the identity a client must echo when committing. */
export declare const Binding: Schema.Struct<{
    readonly id: Schema.String;
    readonly label: Schema.optionalKey<Schema.NonEmptyString>;
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly revision: Schema.Int;
    readonly control: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"number">;
        readonly min: Schema.Finite;
        readonly max: Schema.Finite;
        readonly step: Schema.Finite;
        readonly continuous: Schema.optionalKey<Schema.Literal<true>>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"boolean">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"text">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"json">;
    }>]>;
    readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>;
export type Binding = typeof Binding.Type;
/** What an engine declares of a binding. The host adds the runtime and the revision. */
export type Declaration = Pick<Binding, "id" | "label" | "value" | "control">;
/** Replaces a value if the binding still belongs to this runtime and revision. */
export declare const Commit: Schema.Struct<{
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly revision: Schema.Int;
    readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>;
export type Commit = typeof Commit.Type;
declare const StaleBindingProblem_base: HttpApiError.ProblemClass<StaleBindingProblem, "StaleBindingProblem", "urn:mori:problem:stale-binding", 412, {
    readonly binding: Schema.NullOr<Schema.Struct<{
        readonly id: Schema.String;
        readonly label: Schema.optionalKey<Schema.NonEmptyString>;
        readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
        readonly revision: Schema.Int;
        readonly control: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"number">;
            readonly min: Schema.Finite;
            readonly max: Schema.Finite;
            readonly step: Schema.Finite;
            readonly continuous: Schema.optionalKey<Schema.Literal<true>>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"boolean">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"text">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"json">;
        }>]>;
        readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    }>>;
}, {}>;
/** A newer runtime or binding revision superseded the client's edit. */
export declare class StaleBindingProblem extends StaleBindingProblem_base {
}
declare const _default: {
    groups: readonly [import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.binding", HttpApiEndpoint.HttpApiEndpoint<"commit", "POST", "/extensions/mori.binding/notebooks/:notebook_id/bindings/:id/commit", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
        readonly id: Schema.String;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
        readonly revision: Schema.Int;
        readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    }>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly idempotencyKey: Schema.NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, Schema.toCodecJson<Schema.Struct<{
        readonly id: Schema.String;
        readonly label: Schema.optionalKey<Schema.NonEmptyString>;
        readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
        readonly revision: Schema.Int;
        readonly control: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"number">;
            readonly min: Schema.Finite;
            readonly max: Schema.Finite;
            readonly step: Schema.Finite;
            readonly continuous: Schema.optionalKey<Schema.Literal<true>>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"boolean">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"text">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"json">;
        }>]>;
        readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    }>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.ConflictProblem | typeof StaleBindingProblem | typeof Problems.NoRuntimeProblem>, never, never>, false>];
    objects: readonly {
        readonly kind: "mori.binding";
        readonly put: Schema.Struct<{
            readonly id: Schema.String;
            readonly label: Schema.optionalKey<Schema.NonEmptyString>;
            readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
            readonly revision: Schema.Int;
            readonly control: Schema.Union<readonly [Schema.Struct<{
                readonly kind: Schema.Literal<"number">;
                readonly min: Schema.Finite;
                readonly max: Schema.Finite;
                readonly step: Schema.Finite;
                readonly continuous: Schema.optionalKey<Schema.Literal<true>>;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"boolean">;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"text">;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"json">;
            }>]>;
            readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
        }>;
        readonly streams: readonly ["notebook"];
        readonly delete: true;
    }[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.binding";
};
export default _default;
