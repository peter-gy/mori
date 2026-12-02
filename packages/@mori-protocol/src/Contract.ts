/** The HTTP operations and stream records shared by mori hosts and clients.
 * @module
 */
import {
  Host,
  Notebook,
  features,
  makeHostContract,
} from "@marimo-team/host-protocol/experimental";
import { objects } from "@marimo-team/host-protocol/Objects";
import { Schema } from "effect";
import { HttpApi } from "effect/http-api";
import bindings from "./features/bindings.ts";
import composite from "./features/composite.ts";
import files from "./features/files.ts";
import output from "./features/output.ts";
import relations from "./features/relations.ts";
import sql from "./features/sql.ts";
import syntax from "./features/syntax.ts";
import values from "./features/values.ts";

const extensions = [
  ...features,
  sql,
  values,
  relations,
  composite,
  output,
  bindings,
  files,
  syntax,
] as const;
const contract = makeHostContract(extensions);

/** The stream event schemas, including mori's experimental objects. */
export const events = contract.events;
/** Objects and the streams that carry each one. */
export const objectDefinitions = [
  ...objects,
  ...extensions.flatMap((feature) => [...feature.objects]),
];
/** The versioned HTTP mount shared with marimo. */
export const basePath = "/api/marimo/v1";
/** The API with the paths a host serves. */
export const HostApi = contract.Api;
export const Api = HostApi.prefix(basePath);

const openEvent = (stream: "catalog" | "notebook") => {
  const names = new Set([
    "ready",
    "reset",
    ...(stream === "notebook" ? ["custom"] : []),
    ...objectDefinitions
      .filter((object) => object.streams.some((s) => s === stream))
      .flatMap((object) =>
        object.removable ? [object.kind, object.kind + ".removed"] : [object.kind],
      ),
  ]);
  return Schema.Struct({
    event: Schema.String.check(Schema.makeFilter((name) => !names.has(name))),
    id: Schema.optionalKey(Schema.String),
    data: Schema.Json,
  });
};

/** Client operations admit future event names while validating every known payload. */
export const ClientApi = HttpApi.make("Host").add(
  Host.group(
    Schema.Union([events.CatalogStreamEvent, openEvent("catalog")]),
    ...extensions.flatMap((feature) => [...feature.catalogEndpoints]),
  ),
  Notebook.group(
    Schema.Union([events.NotebookStreamEvent, openEvent("notebook")]),
    ...extensions.flatMap((feature) => [...feature.notebookEndpoints]),
  ),
);
