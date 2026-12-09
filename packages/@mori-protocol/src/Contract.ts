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
import { extensions as marimoExtensions } from "@marimo-team/host-protocol/marimo";
import { objects } from "@marimo-team/host-protocol/Objects";
import { UnknownProblem as WireUnknownProblem } from "@marimo-team/host-protocol/Problems";
import { Effect, Schema } from "effect";
import { HttpApi, OpenApi } from "effect/http-api";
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
const clientContract = makeHostContract([...served, ...marimoExtensions]);

/** The stream event schemas served by mori hosts, including mori's features and extensions. */
export const events = contract.events;

/** The stream event schemas a client recognizes, including stock marimo extensions. */
export const clientEvents = clientContract.events;

/** Objects served by mori hosts and the streams that carry each one. */
export const objectDefinitions = [
  ...objects,
  ...[...upstream, ...features, ...extensions].flatMap((feature) => [
    ...feature.objects,
  ]),
];

/** Objects a client recognizes, including stock marimo extensions. */
export const clientObjectDefinitions = [
  ...objectDefinitions,
  ...marimoExtensions.flatMap((extension) => [...extension.objects]),
];

/** An unrecognized stream event from a newer host or extension, kept intact for forward compatibility. */
export const UnknownStreamEvent = Schema.Struct({
  event: Schema.String,
  id: Schema.optionalKey(Schema.String),
  data: Schema.Json,
});
export type UnknownStreamEvent = typeof UnknownStreamEvent.Type;

/** An RFC 9457 problem whose type is newer than the union this client compiles against. */
export class UnknownProblem extends Schema.TaggedError<UnknownProblem>()(
  "UnknownProblem",
  {
    type: Schema.String,
    title: Schema.String,
    status: Schema.Number,
    detail: Schema.optionalKey(Schema.String),
    extensions: Schema.Record(Schema.String, Schema.Json),
  },
) {}

/** Decodes an RFC 9457 problem JSON body into {@link UnknownProblem}, preserving extensions. */
export const decodeUnknownProblem = (input: unknown) =>
  Schema.decodeUnknownEffect(WireUnknownProblem)(input).pipe(
    Effect.map(({ type, title, status, detail, ...extensions }) =>
      detail === undefined
        ? new UnknownProblem({ type, title, status, extensions })
        : new UnknownProblem({ type, title, status, detail, extensions }),
    ),
  );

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
    ...clientObjectDefinitions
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
 * Every operation a client may request: the core protocol, marimo's host extensions,
 * mori's features, and mori's extensions. Its event schemas admit future event names
 * while validating every known payload.
 */
export const ClientApi = HttpApi.make("Host").add(
  Host.group(
    Schema.Union([clientEvents.CatalogStreamEvent, openEvent("catalog")]),
    ...served.flatMap((feature) => [...feature.catalogEndpoints]),
  ),
  Notebook.group(
    Schema.Union([clientEvents.NotebookStreamEvent, openEvent("notebook")]),
    ...served.flatMap((feature) => [...feature.notebookEndpoints]),
  ),
  ...marimoExtensions.flatMap((extension) => [...extension.groups]),
  ...sqlGroups,
  ...filesGroups,
);

/**
 * Wire headers and response media types derived from {@link ClientApi}.
 *
 * A gateway uses these allowlists so forwarding tracks the protocol contract instead of
 * a hand-maintained list that drifts when marimo or mori adds an endpoint or header.
 */
export const proxyAllowlist = (() => {
  const document = OpenApi.fromApi(ClientApi);
  const requestHeaders = new Set<string>([
    "accept",
    "content-type",
    "marimo-session-id",
  ]);
  const responseHeaders = new Set<string>([
    "content-type",
    "cache-control",
    "etag",
    "location",
  ]);
  const mediaTypes = new Set<string>([
    "application/json",
    "application/problem+json",
    "text/event-stream",
  ]);

  const httpMethods = [
    "get",
    "put",
    "post",
    "delete",
    "options",
    "head",
    "patch",
    "trace",
  ] as const;

  for (const pathItem of Object.values(document.paths)) {
    for (const parameter of pathItem.parameters ?? []) {
      if (parameter.in === "header") {
        requestHeaders.add(parameter.name.toLowerCase());
      }
    }
    for (const method of httpMethods) {
      const operation = pathItem[method];
      if (operation === undefined) {
        continue;
      }
      for (const parameter of operation.parameters ?? []) {
        if (parameter.in === "header") {
          requestHeaders.add(parameter.name.toLowerCase());
        }
      }
      for (const response of Object.values(operation.responses)) {
        for (const header of Object.keys(response.headers ?? {})) {
          responseHeaders.add(header.toLowerCase());
        }
        for (const type of Object.keys(response.content ?? {})) {
          const normalized = type.split(";")[0]?.trim().toLowerCase();
          if (normalized && normalized !== "*/*") {
            mediaTypes.add(normalized);
          }
        }
      }
    }
  }

  return {
    requestHeaders: [...requestHeaders].toSorted() as ReadonlyArray<string>,
    responseHeaders: [...responseHeaders].toSorted() as ReadonlyArray<string>,
    mediaTypes: mediaTypes as ReadonlySet<string>,
  };
})();
