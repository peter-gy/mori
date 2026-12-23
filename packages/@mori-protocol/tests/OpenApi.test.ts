import * as NodeFs from "node:fs/promises";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { additions, events } from "../src/document.ts";

/** A composite notebook's records, whose properties the composite spec describes. */
const composite = new Set([
  "MoriAncestor",
  "MoriComposite",
  "MoriLinks",
  "MoriSegment",
  "MoriTransfer",
]);

/** The members RFC 9457 defines for every problem. */
const problem = new Set(["type", "title", "status", "detail", "instance"]);

const isNode = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const isDescribed = Schema.is(Schema.Struct({ description: Schema.NonEmptyString }));
const isMoriProblem = Schema.is(
  Schema.Struct({
    properties: Schema.Struct({
      type: Schema.Struct({
        enum: Schema.Tuple([Schema.String.check(Schema.isPattern(/^urn:mori:/))]),
      }),
    }),
  }),
);

/** An object schema and where the document holds it. */
interface ObjectSchema {
  readonly path: string;
  readonly properties: ReadonlyMap<string, unknown>;
}

/** Every object schema in a part of the document, with where it is. */
function* objects(part: unknown, path: string): Generator<ObjectSchema> {
  if (Array.isArray(part)) {
    for (const [index, child] of part.entries()) {
      yield* objects(child, `${path}/${index}`);
    }
    return;
  }
  if (!isNode(part)) {
    return;
  }
  if (isNode(part.properties)) {
    yield { path, properties: new Map(Object.entries(part.properties)) };
  }
  for (const [key, child] of Object.entries(part)) {
    yield* objects(child, `${path}/${key}`);
  }
}

describe("mori's part of the OpenAPI document", () => {
  // marimo derives the envelope of every event from the record it carries.
  const envelopes = new Set(
    events.flatMap((name) => [name, name.replace(/Event$/, "Message")]),
  );
  const schemas = Object.entries(additions.components.schemas).filter(
    ([name, schema]) =>
      (name.startsWith("Mori") || isMoriProblem(schema)) &&
      !envelopes.has(name) &&
      !composite.has(name),
  );

  it("describes every property", () => {
    const undescribed = schemas.flatMap(([name, schema]) =>
      [...objects(schema, name)].flatMap(({ path, properties }) =>
        [...properties].flatMap(([key, property]) =>
          (isMoriProblem(schema) && problem.has(key)) || isDescribed(property)
            ? []
            : [`${path}.${key}`],
        ),
      ),
    );
    expect(undescribed).toEqual([]);
  });

  it("names and describes every object", () => {
    const anonymous = [
      ...schemas.flatMap(([name, schema]) =>
        [...objects(schema, name)].filter(({ path }) => path !== name),
      ),
      ...objects(additions.paths, "paths"),
    ].map(({ path }) => path);
    expect(anonymous).toEqual([]);
    expect(
      schemas
        // A problem's description belongs to the response that carries it.
        .filter(([, schema]) => !isMoriProblem(schema) && !isDescribed(schema))
        .map(([name]) => name),
    ).toEqual([]);
  });

  it("describes every operation and parameter", () => {
    const undescribed = Object.values(additions.paths)
      .flatMap((item) => [item.get, item.put, item.post, item.patch, item.delete])
      .flatMap((operation) =>
        operation === undefined
          ? []
          : [
              ...(operation.description === undefined ? [operation.operationId] : []),
              ...(operation.parameters ?? [])
                .filter((parameter) => !isDescribed(parameter.schema))
                .map((parameter) => `${operation.operationId} ${parameter.name}`),
            ],
      );
    expect(undescribed).toEqual([]);
  });

  it("matches the recorded contract", async () => {
    const recorded: unknown = JSON.parse(
      await NodeFs.readFile(new URL("../openapi.json", import.meta.url), "utf8"),
    );
    expect(
      structuredClone(additions),
      "mori's contract changed. Record a deliberate change with `bun run --cwd packages/@mori-protocol openapi --mori > packages/@mori-protocol/openapi.json`.",
    ).toEqual(recorded);
  });
});
