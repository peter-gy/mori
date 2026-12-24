/** The HTTP operations and stream records shared by mori hosts and clients.
 *
 * mori adds to marimo's host protocol through host API extensions. Each one lives in
 * `extensions/`, declares its records and routes with `defineHostExtension`, and has
 * its spec and conformance tests under the package's `extensions/<name>`. Schemas that
 * mori's clients keep in a notebook's app config, such as the canvas, live in `config/`
 * and travel through the `mori.notebook` extension.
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
import type { StreamName } from "@marimo-team/host-protocol/Objects";
import { UnknownProblem as WireUnknownProblem } from "@marimo-team/host-protocol/Problems";
import { Effect, Schema } from "effect";
import { HttpApi, OpenApi } from "effect/http-api";
import type { HttpApiGroup } from "effect/http-api";
import { eventNames } from "./Events.ts";
import bindings from "./extensions/bindings.ts";
import composite from "./extensions/composite.ts";
import config from "./extensions/config.ts";
import files from "./extensions/files.ts";
import guide from "./extensions/guide.ts";
import output from "./extensions/output.ts";
import relations from "./extensions/relations.ts";
import sql from "./extensions/sql.ts";
import syntax from "./extensions/syntax.ts";
import values from "./extensions/values.ts";

export { eventNames, kindOf } from "./Events.ts";

/** The extensions every mori host serves through `@mori/core`. */
const core = [
  values,
  relations,
  output,
  bindings,
  config,
  guide,
  syntax,
  composite,
] as const;

/** mori's host API extensions, the ones a host package adds to the core's last. */
export const extensions = [...core, sql, files] as const;

/** What every mori host serves: marimo's experimental features and the core's extensions. */
const served = [...upstream, ...core] as const;
const contract = makeHostContract(served);
const clientContract = makeHostContract([...served, ...marimoExtensions]);

/** The stream event schemas served by mori hosts, including mori's extensions. */
export const events = contract.events;

/** The stream event schemas a client recognizes, including stock marimo extensions. */
export const clientEvents = clientContract.events;

/** Objects served by mori hosts and the streams that carry each one. */
export const objectDefinitions = [
  ...objects,
  ...[...upstream, ...extensions].flatMap((feature) => [...feature.objects]),
];

/** The names of the events a client recognizes on a stream, stock marimo extensions included. */
export const clientEventNames = (stream: StreamName): ReadonlySet<string> =>
  new Set([
    "ready",
    "reset",
    ...(stream === "notebook" ? ["custom"] : []),
    ...[
      ...objectDefinitions,
      ...marimoExtensions.flatMap((extension) => [...extension.objects]),
    ]
      .filter((object) => object.streams.some((name) => name === stream))
      .flatMap(eventNames),
  ]);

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
export const SqlApi = mount(sql.groups);

/** The `mori.files` extension's routes, which a host that imports files serves beside {@link Api}. */
export const FilesApi = mount(files.groups);

const openEvent = (stream: StreamName) => {
  const names = clientEventNames(stream);
  return Schema.Struct({
    event: Schema.String.check(Schema.makeFilter((name) => !names.has(name))),
    id: Schema.optionalKey(Schema.String),
    data: Schema.Json,
  });
};

/**
 * Every operation a client may request: the core protocol, marimo's host extensions,
 * and mori's extensions. Its event schemas admit future event names
 * while validating every known payload.
 */
export const ClientApi = HttpApi.make("Host").add(
  Host.group(
    Schema.Union([clientEvents.CatalogStreamEvent, openEvent("catalog")]),
    ...upstream.flatMap((feature) => [...feature.catalogEndpoints]),
  ),
  Notebook.group(
    Schema.Union([clientEvents.NotebookStreamEvent, openEvent("notebook")]),
    ...upstream.flatMap((feature) => [...feature.notebookEndpoints]),
  ),
  ...marimoExtensions.flatMap((extension) => [...extension.groups]),
  ...extensions.flatMap((extension) => [...extension.groups]),
);

/**
 * The response header of a retried mutation whose change no longer stands.
 *
 * A retry answers what the first request answered. When the host has since undone or
 * replaced what that request changed, it adds `Mori-Replay: superseded`, so a client that
 * asks for the change anew under a key it kept knows to ask again with a fresh one.
 */
export const replay = { header: "mori-replay", superseded: "superseded" } as const;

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
    replay.header,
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
