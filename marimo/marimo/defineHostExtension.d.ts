import type { Schema } from "effect";
import type { HttpApiEndpoint } from "effect/http-api";
/** Define a marimo host extension scoped to one notebook. */
export declare function defineHostExtension<const Name extends `marimo.${string}`, S extends Schema.Constraint, const Endpoints extends readonly [
    HttpApiEndpoint.Constraint,
    ...HttpApiEndpoint.Constraint[]
]>(extension: {
    name: Name;
    record: S;
    endpoints: Endpoints;
}): {
    objects: readonly {
        readonly kind: Name;
        readonly put: S;
        readonly streams: readonly ["notebook"];
    }[];
    groups: readonly import("effect/http-api/HttpApiGroup").HttpApiGroup<Name, HttpApiEndpoint.AddPrefix<[...Endpoints][number], `/extensions/${Name}/notebooks/:notebook_id`>, false>[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: Name;
};
