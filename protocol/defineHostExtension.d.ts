import type { ObjectDefinition } from "../marimo/Objects.js";
import type { HttpApiEndpoint } from "effect/http-api";
import { HttpApiGroup } from "effect/http-api";
type Endpoints = readonly [
    HttpApiEndpoint.Constraint,
    ...Array<HttpApiEndpoint.Constraint>
];
/** The group of an extension's notebook routes, mounted below one notebook. */
export declare const notebookGroup: <const Name extends `mori.${string}`, const E extends Endpoints>(name: Name, endpoints: E) => HttpApiGroup.HttpApiGroup<Name, HttpApiEndpoint.AddPrefix<[...E][number], `/extensions/${Name}/notebooks/:notebook_id`>, false>;
/** The group of an extension's project routes, mounted below one project. */
export declare const projectGroup: <const Name extends `mori.${string}`, const E extends Endpoints>(name: Name, endpoints: E) => HttpApiGroup.HttpApiGroup<`${Name}.projects`, HttpApiEndpoint.AddPrefix<[...E][number], `/extensions/${Name}/projects/:project_id`>, false>;
/**
 * Declares an extension from the records it publishes and the route groups that
 * {@link notebookGroup} and {@link projectGroup} build. An extension without records or
 * without routes says so with an empty list. Record kinds stay in mori's namespace, as
 * the protocol asks of every producer.
 */
export declare function defineHostExtension<const Name extends `mori.${string}`, const Object extends ObjectDefinition, const Groups extends ReadonlyArray<HttpApiGroup.Constraint>>(extension: {
    readonly name: Name;
    readonly objects: ReadonlyArray<Object>;
    readonly groups: Groups;
}): {
    groups: Groups;
    objects: readonly Object[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: Name;
};
export {};
