/** The HTTP operations and stream records shared by mori hosts and clients.
 *
 * The contract has two parts. Protocol features are candidate shared contracts that
 * any host may serve and any client, agents included, may rely on, each with its own
 * spec and conformance tests. Host API extensions are internal to mori's hosts and
 * mori's clients. Each feature lives in `features/` and each extension in
 * `extensions/`. Schemas that mori's clients keep in a notebook's app config, such as
 * the canvas, live in `config/` and travel through the config feature.
 *
 * @module
 */
import {
  Host,
  Notebook,
  features as upstream,
  makeHostContract,
} from "@marimo-team/host-protocol/experimental";
import { objects } from "@marimo-team/host-protocol/Objects";
import { Schema } from "effect";
import { HttpApi } from "effect/http-api";
import type { HttpApiGroup } from "effect/http-api";
import composite from "./extensions/composite.ts";
import files, { groups as filesGroups } from "./extensions/files.ts";
import sql, { groups as sqlGroups } from "./extensions/sql.ts";
import syntax from "./extensions/syntax.ts";
import bindings from "./features/bindings.ts";
import config from "./features/config.ts";
import guide from "./features/guide.ts";
import output from "./features/output.ts";
import relations from "./features/relations.ts";
import values from "./features/values.ts";

/** mori's protocol features, beside the experimental features marimo defines. */
export const features = [values, relations, output, bindings, guide, config] as const;

/** mori's host API extensions. */
export const extensions = [syntax, composite, sql, files] as const;

/**
 * What every mori host serves through `@mori/core`: marimo's experimental features,
 * mori's features, and the extensions whose records the core publishes.
 */
const served = [...upstream, ...features, syntax, composite] as const;
const contract = makeHostContract(served);

/** The stream event schemas, including mori's features and extensions. */
export const events = contract.events;
/** Objects and the streams that carry each one. */
export const objectDefinitions = [
  ...objects,
  ...[...upstream, ...features, ...extensions].flatMap((feature) => [
    ...feature.objects,
  ]),
];
/** The versioned HTTP mount shared with marimo. */
export const basePath = "/api/marimo/v1";
/** The routes every host serves, mounted under {@link basePath}. */
export const Api = contract.Api.prefix(basePath);

/**
 * Mounts an extension's groups under {@link basePath}.
 *
 * The groups carry the request validation, bearer security, and strict payload parsing
 * of the core routes, so a host package that serves them answers its requests the way
 * the core routes answer theirs.
 */
const mount = <
  const Groups extends readonly [
    HttpApiGroup.Constraint,
    ...Array<HttpApiGroup.Constraint>,
  ],
>(
  groups: Groups,
) =>
  HttpApi.make("Host")
    .add(...groups)
    .middleware(Host.RequestValidation)
    .middleware(Host.HostToken)
    .annotate(HttpApi.PayloadParseOptions, { onExcessProperty: "error" })
    .prefix(basePath);

/** The `mori.sql` extension's routes, which a SQL host serves beside {@link Api}. */
export const SqlApi = mount(sqlGroups);

/** The `mori.files` extension's routes, which a host that imports files serves beside {@link Api}. */
export const FilesApi = mount(filesGroups);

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

/**
 * Every operation a client may request: the core protocol, the features, and the
 * extensions. Its event schemas admit future event names while validating every known
 * payload.
 */
export const ClientApi = HttpApi.make("Host").add(
  Host.group(
    Schema.Union([events.CatalogStreamEvent, openEvent("catalog")]),
    ...served.flatMap((feature) => [...feature.catalogEndpoints]),
  ),
  Notebook.group(
    Schema.Union([events.NotebookStreamEvent, openEvent("notebook")]),
    ...served.flatMap((feature) => [...feature.notebookEndpoints]),
  ),
  ...sqlGroups,
  ...filesGroups,
);
