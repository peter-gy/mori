/**
 * The OpenAPI document of mori's hosts, and the part of it that mori adds to marimo's
 * host protocol.
 *
 * @module
 */
import { referencePolicy } from "@marimo-team/host-protocol/Host";
import { Context, Option, Schema } from "effect";
import { HttpApi, OpenApi } from "effect/http-api";
import { addedKinds, Api, basePath, FilesApi, kindOf, SqlApi } from "./Contract.ts";
import { Canvas } from "./config/canvas.ts";
import { Exchange } from "./extensions/http.ts";
import { Preview } from "./extensions/output.ts";
import { Descriptor } from "./extensions/relations.ts";

/**
 * Everything a mori host serves, with marimo's schema names.
 *
 * It also names the schemas no route or record refers to, because they travel inside
 * marimo's: the metadata mori puts in an output's mimebundle, and the canvas in the app
 * config.
 */
export const complete = OpenApi.fromApi(
  Api.addHttpApi(SqlApi)
    .addHttpApi(FilesApi)
    .annotate(HttpApi.AdditionalSchemas, [
      ...Option.getOrElse(
        Context.getOption(Api.annotations, HttpApi.AdditionalSchemas),
        () => [],
      ),
      Descriptor,
      Preview,
      Exchange,
      Canvas,
    ]),
  { referencePolicy },
);

const prefix = "#/components/schemas/";

/** The names of the component schemas a part of the document refers to. */
function references(part: unknown): ReadonlyArray<string> {
  if (Array.isArray(part)) {
    return part.flatMap(references);
  }
  if (typeof part !== "object" || part === null) {
    return [];
  }
  return Object.entries(part).flatMap(([key, child]) =>
    key === "$ref" && typeof child === "string"
      ? [child.slice(prefix.length)]
      : references(child),
  );
}

const isEvent = Schema.is(
  Schema.Struct({
    properties: Schema.Struct({
      event: Schema.Struct({ enum: Schema.Tuple([Schema.String]) }),
    }),
  }),
);

/** The component schemas of the events of records marimo's stable protocol does not have. */
export const events: ReadonlyArray<string> = Object.entries(
  complete.components.schemas,
).flatMap(([name, schema]) =>
  isEvent(schema) && addedKinds.has(kindOf(schema.properties.event.enum[0]))
    ? [name]
    : [],
);

/** The routes of mori's extensions. */
const paths = Object.fromEntries(
  Object.entries(complete.paths).filter(([path]) =>
    path.startsWith(`${basePath}/extensions/mori.`),
  ),
);

/** Every component the routes, the events, and mori's own schemas are made of. */
const used = new Set([
  ...references(paths),
  ...events,
  ...Object.keys(complete.components.schemas).filter((name) => name.startsWith("Mori")),
]);
// A set visits the members added while it is iterated.
for (const name of used) {
  for (const reference of references(complete.components.schemas[name])) {
    used.add(reference);
  }
}

/**
 * What a mori host adds to marimo's stable document: its extension routes, the stream
 * events of its records and of marimo's experimental `analysis`, and every schema they are
 * made of.
 *
 * `openapi.json` records it, so a change to the contract shows in review.
 */
export const additions = {
  openapi: complete.openapi,
  info: {
    title: "mori host extensions",
    version: complete.info.version,
    description:
      "The routes and stream records mori's hosts serve beside marimo's host protocol.",
  },
  paths,
  components: {
    schemas: Object.fromEntries(
      Object.entries(complete.components.schemas).filter(([name]) => used.has(name)),
    ),
    securitySchemes: complete.components.securitySchemes,
  },
};
