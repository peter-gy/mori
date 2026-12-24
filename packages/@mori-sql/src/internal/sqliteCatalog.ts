/** Lists objects shared by the SQLite schema browser and SQL selection compiler. @module */
import { constants } from "node:sqlite";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { attachmentPath } from "./attachment.ts";
import type { Attachment } from "./attachment.ts";
import { qualified, quote } from "@mori/sql-language/Lexer";

export const authorize = (action: number) =>
  action === constants.SQLITE_ATTACH || action === constants.SQLITE_DETACH
    ? constants.SQLITE_DENY
    : constants.SQLITE_OK;

/**
 * The relation an authorized action writes, qualified by its schema, or undefined.
 * SQLite authorizes what triggers and foreign keys of a statement do along with it.
 */
export function writtenBy(
  action: number,
  first: string | null,
  second: string | null,
  schema: string | null,
): { readonly relation: string; readonly part: "rows" | "definition" } | undefined {
  // ALTER TABLE names the schema first.
  const altered = action === constants.SQLITE_ALTER_TABLE;
  const name = altered ? second : first;
  const part = rowActions.has(action)
    ? "rows"
    : altered || definitionActions.has(action)
      ? "definition"
      : undefined;

  return part === undefined || name === null || /^sqlite_/i.test(name)
    ? undefined
    : { relation: qualified([(altered ? first : schema) ?? "main", name]), part };
}

const rowActions = new Set([
  constants.SQLITE_INSERT,
  constants.SQLITE_UPDATE,
  constants.SQLITE_DELETE,
]);
const definitionActions = new Set([
  constants.SQLITE_CREATE_TABLE,
  constants.SQLITE_CREATE_TEMP_TABLE,
  constants.SQLITE_CREATE_VTABLE,
  constants.SQLITE_CREATE_VIEW,
  constants.SQLITE_CREATE_TEMP_VIEW,
  constants.SQLITE_DROP_TABLE,
  constants.SQLITE_DROP_TEMP_TABLE,
  constants.SQLITE_DROP_VTABLE,
  constants.SQLITE_DROP_VIEW,
  constants.SQLITE_DROP_TEMP_VIEW,
]);

export async function attach(db: DatabaseSync, sources: ReadonlyArray<Attachment>) {
  for (const source of sources) {
    const uri = pathToFileURL(await attachmentPath(source));
    uri.searchParams.set("mode", "ro");
    db.prepare("ATTACH DATABASE ? AS " + quote(source.alias)).run(uri.href);
  }
}
import type { CatalogRelation, Column } from "../Render.ts";

export function objects(db: DatabaseSync, schema: string) {
  return db
    .prepare(
      `SELECT name,type,sql FROM ${quote(schema)}.sqlite_schema WHERE type IN ('table','view') AND name NOT GLOB 'sqlite_*' ORDER BY type,name`,
    )
    .all();
}

export function inspect(db: DatabaseSync, schema = "main"): Array<CatalogRelation> {
  return objects(db, schema).map((o) => {
    const name = String(o.name);

    const foreign =
      o.type === "view"
        ? []
        : db.prepare("SELECT * FROM pragma_foreign_key_list(?, ?)").all(name, schema);

    let fields: ReturnType<ReturnType<DatabaseSync["prepare"]>["all"]>;
    try {
      fields = db
        .prepare("SELECT * FROM pragma_table_xinfo(?, ?) ORDER BY cid")
        .all(name, schema);
    } catch (error) {
      if (o.type !== "view") {
        throw error;
      }
      fields = [];
    }

    const columns: Array<Column> = fields.map((c) => {
      const fk = foreign.find((f) => f.from === c.name);

      const column: Column = {
        name: String(c.name),
        type: String(c.type),
        primary: Boolean(c.pk),
        required: Boolean(c.notnull),
      };
      if (fk) {
        const target =
          fk.to ??
          db
            .prepare("SELECT name FROM pragma_table_xinfo(?, ?) WHERE pk = ?")
            .get(fk.table, schema, Number(fk.seq) + 1)?.name;
        column.foreign = [schema, fk.table, target]
          .filter((v) => v !== null && v !== undefined)
          .join(".");
      }
      return column;
    });

    return {
      schema,
      name,
      kind: o.type === "view" ? "view" : "table",
      sql: String(o.sql),
      columns,
    };
  });
}
