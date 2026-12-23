import * as NodeFs from "node:fs/promises";
import { Schemas } from "@marimo-team/host-protocol/experimental";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { events } from "../src/Contract.ts";
import * as Files from "../src/extensions/files.ts";
import * as Relations from "../src/extensions/relations.ts";
import * as Sql from "../src/extensions/sql.ts";

/** Reads a fixture under `extensions/`, such as `extensions/relations/...`. */
const read = (path: string) =>
  NodeFs.readFile(new URL(`../${path}`, import.meta.url), "utf8");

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

describe("the mori.relation extension", () => {
  it("describes each table inside the output that shows it", async () => {
    const decoded = await notebookEvents(
      "extensions/relations/fixtures/notebook-events.sse",
    );
    const tables = decoded.map((event) =>
      event.event === "output"
        ? Relations.detach(event.data.output.media).descriptor
        : null,
    );
    expect(tables).toMatchObject([
      { revision: "r1", rows: 2 },
      { revision: "r2", truncated: true },
      undefined,
    ]);
  });

  it("decodes the query and export requests and their replies", async () => {
    expect(
      await example(
        Relations.QueryRequest,
        "extensions/relations/fixtures/page-request.json",
      ),
    ).toMatchObject({ query: { kind: "page" } });
    expect(
      await example(
        Relations.QueryRequest,
        "extensions/relations/fixtures/profile-request.json",
      ),
    ).toMatchObject({ query: { kind: "profile" } });
    expect(
      await example(Relations.Result, "extensions/relations/fixtures/page.json"),
    ).toMatchObject({ kind: "page", total: 1 });
    expect(
      await example(Relations.Result, "extensions/relations/fixtures/profile.json"),
    ).toMatchObject({ kind: "profile", column: 1 });
    expect(
      await example(
        Relations.ExportRequest,
        "extensions/relations/fixtures/export-request.json",
      ),
    ).toMatchObject({ format: "parquet" });
    expect(
      await example(
        Relations.StaleRelationProblem,
        "extensions/relations/fixtures/stale.json",
      ),
    ).toMatchObject({ status: 412, revision: "r2" });
  });
});

describe("the mori.sql extension", () => {
  it("decodes the catalog and a catalog query", async () => {
    expect(
      await example(Sql.Catalog, "extensions/sql/fixtures/catalog.json"),
    ).toMatchObject({
      dialect: "duckdb",
    });
    expect(
      await example(
        Sql.CatalogQuery,
        "extensions/sql/fixtures/catalog-query-request.json",
      ),
    ).toMatchObject({ reference: '"main"."orders"' });
  });

  it("decodes a preview and Selection SQL with both replies", async () => {
    expect(
      await example(Sql.Draft, "extensions/sql/fixtures/preview-request.json"),
    ).toHaveProperty("code");
    expect(
      await example(Schemas.Media, "extensions/sql/fixtures/preview.json"),
    ).toHaveProperty("mimetype", "text/html");
    expect(
      await example(
        Sql.SelectionRequest,
        "extensions/sql/fixtures/selection-request.json",
      ),
    ).toHaveProperty("revision", "r1");
    expect(
      await example(Sql.SelectionQuery, "extensions/sql/fixtures/selection.json"),
    ).toHaveProperty("kind", "sql");
    expect(
      await example(
        Sql.SelectionQuery,
        "extensions/sql/fixtures/selection-snapshot.json",
      ),
    ).toHaveProperty("kind", "snapshot");
  });

  it("decodes the sources and a join", async () => {
    expect(
      await example(Schema.Array(Sql.Source), "extensions/sql/fixtures/sources.json"),
    ).toHaveLength(2);
    expect(
      await example(Sql.Join, "extensions/sql/fixtures/join-request.json"),
    ).toMatchObject({
      left: "nb-orders",
      right: "nb-regions",
    });
  });
});

describe("the mori.files extension", () => {
  it("decodes the formats a project imports", async () => {
    expect(
      await example(Files.Formats, "extensions/files/fixtures/formats.json"),
    ).toMatchObject({
      max_bytes: 16_777_216,
    });
  });
});

describe("the mori.syntax extension", () => {
  it("decodes the stream example on the notebook stream", async () => {
    const [syntax] = await notebookEvents(
      "extensions/syntax/fixtures/notebook-events.sse",
    );
    expect(syntax).toMatchObject({ event: "mori.syntax" });
  });
});
