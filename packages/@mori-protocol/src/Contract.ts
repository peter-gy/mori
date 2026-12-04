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
import type { HttpApiGroup } from "effect/http-api";
import bindings from "./features/bindings.ts";
import composite from "./features/composite.ts";
import config from "./features/config.ts";
import files, { group as filesGroup } from "./features/files.ts";
import guide from "./features/guide.ts";
import output from "./features/output.ts";
import relations from "./features/relations.ts";
import sql, { group as sqlGroup } from "./features/sql.ts";
import syntax from "./features/syntax.ts";
import values from "./features/values.ts";

/** The features every mori host serves through `@mori/core`. */
const core = [
  ...features,
  values,
  relations,
  composite,
  output,
  bindings,
  syntax,
  guide,
  config,
] as const;
const extensions = [...core, sql, files] as const;
const contract = makeHostContract(core);

/** The stream event schemas, including mori's experimental objects. */
export const events = contract.events;
/** Objects and the streams that carry each one. */
export const objectDefinitions = [
  ...objects,
  ...extensions.flatMap((feature) => [...feature.objects]),
];
/** The versioned HTTP mount shared with marimo. */
export const basePath = "/api/marimo/v1";
/** The routes every host serves, mounted under {@link basePath}. */
export const Api = contract.Api.prefix(basePath);

/**
 * Mounts a feature's group under {@link basePath}.
 *
 * The group carries the request validation, bearer security, and strict payload
 * parsing of the core routes, so a host package that serves it answers its requests
 * the way the core routes answer theirs.
 */
const mount = <Group extends HttpApiGroup.Constraint>(group: Group) =>
  HttpApi.make("Host")
    .add(group)
    .middleware(Host.RequestValidation)
    .middleware(Host.HostToken)
    .annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" })
    .prefix(basePath);

/** The `sql` feature's routes, which a SQL host serves beside {@link Api}. */
export const SqlApi = mount(sqlGroup);

/** The `files` feature's routes, which a host that imports files serves beside {@link Api}. */
export const FilesApi = mount(filesGroup);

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
