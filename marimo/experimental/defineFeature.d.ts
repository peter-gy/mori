import type { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import type { ObjectDefinition } from "../Objects.js";
export declare function defineFeature<const Object extends ObjectDefinition = never, const CatalogRoute extends HttpApiEndpoint.Constraint = never, const NotebookRoute extends HttpApiEndpoint.Constraint = never, const Group extends HttpApiGroup.Constraint = never>({ objects, catalog, notebook, groups, }: {
    objects?: readonly Object[];
    catalog?: {
        endpoints: readonly CatalogRoute[];
    };
    notebook?: {
        endpoints: readonly NotebookRoute[];
    };
    groups?: readonly Group[];
}): {
    objects: readonly Object[];
    groups: readonly Group[];
    catalogEndpoints: readonly CatalogRoute[];
    notebookEndpoints: readonly NotebookRoute[];
};
export type Feature = ReturnType<typeof defineFeature>;
