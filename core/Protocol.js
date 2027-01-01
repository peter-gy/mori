/**
 * The marimo host protocol that mori hosts serve, including its experimental features.
 *
 * {@link Api} is the protocol's HTTP API mounted under {@link basePath}, so a mori host
 * answers at the same URLs as marimo itself.
 *
 * @module
 */
import { Host, Notebook, Schemas } from "../marimo/experimental.js";
import { events } from "../protocol/Contract.js";
import { Context, Option } from "effect";
import { OpenApi } from "effect/http-api";
export { Host, Notebook, Schemas };
export * as Problems from "../marimo/Problems.js";
export { Api, basePath, events } from "../protocol/Contract.js";
/** The routes of an API, each named by its operation. */
export const routes = (api) => Object.values(api.groups).flatMap((group) => Object.values(group.endpoints).map((endpoint) => ({
    method: endpoint.method,
    path: endpoint.path,
    operation: Option.getOrElse(Context.getOption(endpoint.annotations, OpenApi.Identifier), () => endpoint.identifier),
})));
/** Any event the catalog stream carries. */
export const CatalogEvent = events.CatalogStreamEvent;
/** Any event a notebook stream carries. */
export const NotebookEvent = events.NotebookStreamEvent;
