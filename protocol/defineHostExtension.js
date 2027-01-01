/**
 * Declares a mori host API extension: records and operations that mori's hosts serve
 * beside marimo's host protocol.
 *
 * It follows marimo's `defineHostExtension`. An extension is named in mori's namespace,
 * publishes its records on the protocol's streams, and mounts its operations under
 * `/extensions/<name>/notebooks/:notebook_id` and, for operations on a whole project,
 * `/extensions/<name>/projects/:project_id`. The notebook routes form the endpoint group
 * `<name>` and the project routes the group `<name>.projects`, so an Effect client
 * reaches them as `client["mori.sql"].catalog` and `client["mori.sql.projects"].join`.
 * marimo's helper takes the `marimo.` namespace and notebook routes only, and mori's
 * extensions also carry project routes and several records, so mori declares its own
 * with the same conventions and the same `defineFeature` underneath.
 *
 * @example
 * ```ts
 * // packages/@mori-protocol/src/extensions/sql.ts
 * import {
 *   defineHostExtension,
 *   notebookGroup,
 *   projectGroup,
 * } from "../defineHostExtension.ts";
 *
 * export default defineHostExtension({
 *   name: "mori.sql",
 *   objects: [],
 *   groups: [
 *     notebookGroup("mori.sql", [catalog, preview]),
 *     projectGroup("mori.sql", [sources]),
 *   ],
 * });
 * ```
 *
 * @module
 */
import { defineFeature } from "../marimo/experimental.js";
import { HttpApiGroup } from "effect/http-api";
/** The group of an extension's notebook routes, mounted below one notebook. */
export const notebookGroup = (name, endpoints) => HttpApiGroup.make(name)
    .add(...endpoints)
    .prefix(`/extensions/${name}/notebooks/:notebook_id`);
/** The group of an extension's project routes, mounted below one project. */
export const projectGroup = (name, endpoints) => HttpApiGroup.make(`${name}.projects`)
    .add(...endpoints)
    .prefix(`/extensions/${name}/projects/:project_id`);
/**
 * Declares an extension from the records it publishes and the route groups that
 * {@link notebookGroup} and {@link projectGroup} build. An extension without records or
 * without routes says so with an empty list. Record kinds stay in mori's namespace, as
 * the protocol asks of every producer.
 */
export function defineHostExtension(extension) {
    const { name, objects, groups } = extension;
    return { name, ...defineFeature({ objects }), groups };
}
