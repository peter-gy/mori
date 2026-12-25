/** Media displayed by stock notebook output renderers. @module */
import * as Path from "node:path";
import { escapeHtml as escape, markdown } from "./internal/markdown.ts";
import type * as Protocol from "@mori/core/Protocol";
import * as Bundle from "@mori/protocol/Bundle";
import * as Relations from "@mori/protocol/Relations";
import * as Text from "@mori/relations/Text";

/** A result column and its database constraints. */
export interface Column {
  name: string;
  type: string;
  primary?: boolean;
  required?: boolean;
  foreign?: string;
}

/** A preview and its row count. A truncated count is a lower bound. */
export interface Result {
  columns: Array<Column>;
  /** Each value as `Text.preview` spells it, or null for a missing one. */
  rows: Array<Array<string | null>>;
  count: number;
  truncated?: boolean;
  relation?: Relations.Descriptor;
}

/** A relation as recorded by the database catalog. */
export interface CatalogRelation {
  name: string;
  schema: string;
  /** The database qualifier when a DuckDB notebook shows multiple catalogs. */
  database?: string;
  kind: "table" | "view";
  columns: Array<Column>;
  sql: string;
}

/** SQL identifier components for a relation in the execution connection. */
export const reference = (relation: CatalogRelation) =>
  relation.database === undefined
    ? [relation.schema, relation.name]
    : [relation.database, relation.schema, relation.name];

/** Schema label used to group relations in the database pane. */
export const schemaLabel = (relation: CatalogRelation) =>
  relation.database === undefined
    ? relation.schema
    : relation.database + "." + relation.schema;

/** The catalog used to build the initial notebook. */
export interface Catalog {
  engine: "duckdb" | "sqlite";
  version: string;
  path: string;
  /** What the engine calls the database, when a name can say it. */
  database?: string | undefined;
  relations: Array<CatalogRelation>;
}

/** Maximum number of rows displayed per result. */
export const PREVIEW_LIMIT = 100;

const display = (value: string | null) =>
  value === null ? `<i style="opacity:.6">${Text.missing}</i>` : escape(value);

/**
 * Renders a Markdown cell as HTML for stock notebook clients, with its source beside
 * it for clients that draw Markdown themselves.
 */
export const markdownCell = (source: string): Protocol.Media =>
  Bundle.make({ "text/html": markdown(source), "text/markdown": source });

function table(headers: Array<string>, rows: Array<Array<string>>) {
  const style =
    'style="text-align:left;vertical-align:top;padding:.25em .65em;border-bottom:1px solid #8885"';

  return (
    '<div style="overflow:auto"><table style="border-collapse:collapse"><thead><tr>' +
    headers.map((h) => "<th " + style + ' scope="col">' + h + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (row) =>
          "<tr>" +
          row.map((v) => "<td " + style + ">" + v + "</td>").join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table></div>"
  );
}

const numbers = new Intl.NumberFormat("en-US");

/** A count with its thousands apart, such as `1,000`. */
export const grouped = (count: number) => numbers.format(count);

/** Renders a result table and optional catalog constraints as escaped HTML. */
export function resultTable(
  result: Result,
  duration: number,
  relation?: CatalogRelation,
): Protocol.Media {
  const parts: Array<string> = [];

  if (relation) {
    parts.push("<h3>" + escape(relation.schema + "." + relation.name) + "</h3>");
  }

  if (relation?.kind === "table") {
    parts.push(
      table(
        ["Column", "Type", "Constraints"],
        relation.columns.map((col) => [
          escape(col.name),
          escape(col.type),
          [
            col.primary && "PK",
            col.foreign && "FK → " + escape(col.foreign),
            col.required && "NOT NULL",
          ]
            .flatMap((b) => (b ? ["<small>" + b + "</small>"] : []))
            .join(" · "),
        ]),
      ),
    );
  }

  const n = grouped(result.count);
  parts.push(
    "<p>" +
      (result.relation?.truncated
        ? "First " + n + " rows of a larger result"
        : result.truncated
          ? n + "+ rows"
          : result.count > result.rows.length
            ? "Showing " + result.rows.length + " of " + n + " rows"
            : n + " rows") +
      " · " +
      duration.toFixed(1) +
      " ms</p>",
    table(
      result.columns.map(
        (col) => escape(col.name) + " <small>" + escape(col.type) + "</small>",
      ),
      result.rows.map((row) => row.map(display)),
    ),
  );

  return { mimetype: "text/html", data: parts.join("\n") };
}

/** Says beside a table's rows what became of the relation since they were read. */
export const sinceRun = (
  media: Protocol.Media,
  since: Relations.SinceRun,
): Protocol.Media => ({
  ...media,
  data: "<p><em>" + escape(Relations.sinceRunText(since)) + "</em></p>\n" + media.data,
});

/** Renders SQL errors with their statement source. */
export const sqlError = (message: string, sql: string): Protocol.Media => ({
  mimetype: "text/html",
  data:
    "<p><strong>SQL error</strong> " +
    escape(message) +
    "</p><pre>" +
    escape(sql) +
    "</pre>",
});

/** Quotes text for an inline Markdown code span. */
export const markdownLiteral = (s: string) => {
  const fence = "`".repeat(
    Math.max(0, ...(s.match(/`+/g) ?? []).map((x) => x.length)) + 1,
  );

  return fence + " " + s.replaceAll(/[\r\n]/g, " ") + " " + fence;
};

/** Describes the database and its foreign keys in Markdown. */
export function overview(catalog: Catalog) {
  const { relations } = catalog;
  const tables = relations.filter((r) => r.kind === "table");

  const lines = [
    "# " + (catalog.engine === "duckdb" ? "DuckDB" : "SQLite") + " database",
    "",
    markdownLiteral(Path.basename(catalog.path)) +
      " · " +
      markdownLiteral(catalog.version),
    "",
    new Set(relations.map((r) => r.schema)).size +
      " schemas · " +
      tables.length +
      " tables · " +
      (relations.length - tables.length) +
      " views",
  ];

  for (const t of tables) {
    for (const c of t.columns) {
      if (c.foreign) {
        lines.push(
          "- " +
            markdownLiteral(t.schema + "." + t.name + "." + c.name) +
            " → " +
            markdownLiteral(c.foreign),
        );
      }
    }
  }

  return lines.join("\n");
}
