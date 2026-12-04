import * as NodeFs from "node:fs/promises";
import { Schemas } from "@marimo-team/host-protocol/experimental";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { events } from "../src/Contract.ts";
import * as Files from "../src/features/files.ts";
import * as Relations from "../src/features/relations.ts";
import * as Sql from "../src/features/sql.ts";

const read = (path: string) =>
  NodeFs.readFile(new URL(`../features/${path}`, import.meta.url), "utf8");

/** Decodes a JSON example with the schema its route declares. */
const example = async <S extends Schema.Decoder<unknown>>(schema: S, path: string) =>
  Schema.decodeUnknownSync(schema)(JSON.parse(await read(path)));

/** Decodes each event of a server-sent event example as the notebook stream carries it. */
async function notebookEvents(path: string) {
  const decode = Schema.decodeUnknownSync(events.NotebookStreamEvent);
  return (await read(path))
    .trim()
    .split("\n\n")
    .map((block) =>
      decode({
        event: /^event: (.+)$/m.exec(block)?.[1],
        data: JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? "null"),
      }),
    );
}

describe("the relations feature", () => {
  it("publishes relations before their outputs and removes them by output id", async () => {
    const decoded = await notebookEvents("relations/fixtures/notebook-events.sse");
    expect(decoded.map(({ event }) => event)).toEqual([
      "mori.relation",
      "output",
      "mori.relation",
      "mori.relation.removed",
    ]);
  });

  it("decodes the query and export requests and their replies", async () => {
    expect(
      await example(Relations.QueryRequest, "relations/fixtures/page-request.json"),
    ).toMatchObject({ query: { kind: "page" } });
    expect(
      await example(Relations.QueryRequest, "relations/fixtures/profile-request.json"),
    ).toMatchObject({ query: { kind: "profile" } });
    expect(
      await example(Relations.Result, "relations/fixtures/page.json"),
    ).toMatchObject({ kind: "page", total: 1 });
    expect(
      await example(Relations.Result, "relations/fixtures/profile.json"),
    ).toMatchObject({ kind: "profile", column: 1 });
    expect(
      await example(Relations.ExportRequest, "relations/fixtures/export-request.json"),
    ).toMatchObject({ format: "parquet" });
    expect(
      await example(Relations.StaleRelationProblem, "relations/fixtures/stale.json"),
    ).toMatchObject({ status: 412, revision: "r2" });
  });
});

describe("the sql feature", () => {
  it("decodes the catalog and a catalog query", async () => {
    expect(await example(Sql.Catalog, "sql/fixtures/catalog.json")).toMatchObject({
      dialect: "duckdb",
    });
    expect(
      await example(Sql.CatalogQuery, "sql/fixtures/catalog-query-request.json"),
    ).toMatchObject({ reference: '"main"."orders"' });
  });

  it("decodes a preview and Selection SQL with both replies", async () => {
    expect(
      await example(Sql.Draft, "sql/fixtures/preview-request.json"),
    ).toHaveProperty("code");
    expect(await example(Schemas.Media, "sql/fixtures/preview.json")).toHaveProperty(
      "mimetype",
      "text/html",
    );
    expect(
      await example(Sql.SelectionRequest, "sql/fixtures/selection-request.json"),
    ).toHaveProperty("revision", "r1");
    expect(
      await example(Sql.SelectionQuery, "sql/fixtures/selection.json"),
    ).toHaveProperty("kind", "sql");
    expect(
      await example(Sql.SelectionQuery, "sql/fixtures/selection-snapshot.json"),
    ).toHaveProperty("kind", "snapshot");
  });

  it("decodes the sources and a join", async () => {
    expect(
      await example(Schema.Array(Sql.Source), "sql/fixtures/sources.json"),
    ).toHaveLength(2);
    expect(await example(Sql.Join, "sql/fixtures/join-request.json")).toMatchObject({
      left: "nb-orders",
      right: "nb-regions",
    });
  });
});

describe("the files feature", () => {
  it("decodes the formats a project imports", async () => {
    expect(await example(Files.Formats, "files/fixtures/formats.json")).toMatchObject({
      max_bytes: 16_777_216,
    });
  });
});

describe("the syntax feature", () => {
  it("decodes the stream example on the notebook stream", async () => {
    const [syntax] = await notebookEvents("syntax/fixtures/notebook-events.sse");
    expect(syntax).toMatchObject({ event: "mori.syntax" });
  });
});
