/** SQLite's synchronous stepping runs in a disposable Node process. @module */
import { DatabaseSync } from "node:sqlite";
import { isUint8Array } from "node:util/types";
import * as Crypto from "node:crypto";
import type * as Relations from "@mori/protocol/Relations";
import * as Snapshots from "./sqliteRelations.ts";
import type { Destination } from "./sqliteRelations.ts";
import type { CatalogRelation, Result } from "../Render.ts";
import type { Definition } from "./selectionSource.ts";
import { attach, authorize, inspect, objects } from "./sqliteCatalog.ts";
import { decodeAttachment } from "./attachment.ts";
import type { EncodedAttachment } from "./attachment.ts";
import { quote } from "@mori/sql-language/Lexer";
import { queryCatalog } from "./relationQuery.ts";

export type Request =
  | {
      op: "open";
      path: string;
      readWrite: boolean;
      views: Array<string>;
      attachments?: ReadonlyArray<EncodedAttachment>;
      image?: string;
    }
  | { op: "read"; name: string }
  | { op: "selection-sources" }
  | { op: "stable-functions"; names: Array<string> }
  | { op: "temporary-catalog" }
  | { op: "transaction" }
  | { op: "catalog-query"; relation: CatalogRelation; query: Relations.Query }
  | { op: "execute"; sql: string; snapshot: boolean; destination?: Destination }
  | {
      op: "query";
      path: string;
      relation: Relations.Descriptor;
      query: Relations.Query;
    }
  | {
      op: "export";
      path: string;
      relation: Relations.Descriptor;
      selection: Relations.ExportSelection;
      destination: string;
    }
  | { op: "bind"; name: string; sql: string }
  | { op: "discard"; name: string }
  | { op: "hash"; names: Array<string> };

export interface Reply {
  error?: string;
  transaction?: boolean;
  arrow?: { chunks: ReadonlyArray<string>; capturedAt: string };
  result?: Result;
  queryResult?: Relations.Result;
  selectionSources?: Array<Definition>;
  stableFunctions?: Array<string>;
  temporaryCatalog?: Array<CatalogRelation>;
  hashes?: Record<string, string>;
  views?: Array<string>;
  image?: string;
}

let db: DatabaseSync;
let schemas = ["main", "temp"];

const view = (name: string, sql: string) =>
  db.exec("CREATE TEMP VIEW " + quote(name) + " AS " + sql);

function committedViews(): Reply {
  if (db.isTransaction) {
    return {};
  }

  const definitions = db
    .prepare("SELECT sql FROM sqlite_temp_schema WHERE type='view' ORDER BY name")
    .all();

  return {
    views: definitions.map((d) =>
      String(d.sql).replace(/^CREATE VIEW /i, "CREATE TEMP VIEW "),
    ),
  };
}

async function handle(request: Request): Promise<Reply> {
  switch (request.op) {
    case "open": {
      db = new DatabaseSync(request.path, {
        readOnly: request.path !== ":memory:" && !request.readWrite,
      });

      if (request.image) {
        db.deserialize(Buffer.from(request.image, "base64"));
      }
      const attachments = (request.attachments ?? []).map(decodeAttachment);
      await attach(db, attachments);
      schemas = ["main", "temp", ...attachments.map(({ alias }) => alias)];
      db.setAuthorizer(authorize);

      Snapshots.registerSelectionFunctions(db);

      for (const sql of request.views) {
        db.exec(sql);
      }

      return {};
    }
    case "temporary-catalog":
      return { temporaryCatalog: inspect(db, "temp") };
    case "transaction":
      return { transaction: db.isTransaction };
    case "selection-sources":
      return {
        selectionSources: schemas.flatMap((schema) =>
          objects(db, schema).map((object) => ({
            reference: [schema, String(object.name)],
            kind: object.type === "view" ? "view" : "table",
            sql: String(object.sql),
          })),
        ),
      };
    case "stable-functions": {
      // SQLite flags deterministic scalar functions. It never flags an aggregate or
      // window function, whose result depends on the rows alone.
      const names = new Set(request.names);
      const rows = db
        .prepare(
          "SELECT lower(name) AS name FROM pragma_function_list GROUP BY lower(name) HAVING min(flags & 0x800 <> 0 OR type IN ('a', 'w'))",
        )
        .all();
      return {
        stableFunctions: rows
          .map((row) => String(row.name))
          .filter((name) => names.has(name)),
      };
    }
    case "read": {
      const Table = await import("@mori/core/Table");
      const statement = db.prepare("SELECT * FROM " + quote(request.name));
      statement.setReadBigInts(true);
      statement.setReturnArrays(true);
      const table = new Table.Builder(
        statement.columns().map((column) => ({
          name: column.name,
          type: Table.sqlType(column.type ?? ""),
        })),
      );
      for (const row of statement.iterate()) {
        table.append(Object.values(row));
      }
      const capture = table.finish();
      return {
        arrow: {
          capturedAt: capture.capturedAt,
          chunks: capture.chunks.map((chunk) => Buffer.from(chunk).toString("base64")),
        },
      };
    }
    case "discard":
      db.exec("DROP VIEW IF EXISTS temp." + quote(request.name));

      return committedViews();
    case "bind":
      db.exec("SAVEPOINT mori_binding");

      try {
        db.exec("DROP VIEW IF EXISTS temp." + quote(request.name));
        view(request.name, request.sql);
        db.exec("RELEASE mori_binding");
      } catch (error) {
        db.exec("ROLLBACK TO mori_binding; RELEASE mori_binding");
        throw error;
      }

      return committedViews();
    case "execute": {
      if (/^ALTER\s+TABLE\b/i.test(request.sql)) {
        const views = db
          .prepare("SELECT name FROM sqlite_temp_schema WHERE type='view'")
          .all();

        for (const { name } of views) {
          const qualified = "temp." + quote(String(name));

          try {
            db.prepare("SELECT * FROM " + qualified + " LIMIT 0");
          } catch (error) {
            if (
              !(error instanceof Error && /no such (table|column)/i.test(error.message))
            ) {
              throw error;
            }
            db.exec("DROP VIEW " + qualified);
          }
        }
      }

      const result = Snapshots.consume(db.prepare(request.sql), request.destination);
      const reply: Reply = { result };
      if (request.snapshot) {
        Object.assign(reply, committedViews());
        if (db.location() === null && !db.isTransaction) {
          reply.image = Buffer.from(db.serialize()).toString("base64");
        }
      }
      return reply;
    }

    case "catalog-query": {
      db.exec("SAVEPOINT mori_catalog_read");
      try {
        const queryResult = await queryCatalog(
          "sqlite",
          request.relation,
          request.query,
          Snapshots.reader(db),
        );
        return { queryResult };
      } finally {
        db.exec("RELEASE mori_catalog_read");
      }
    }
    case "query":
      return {
        queryResult: await Snapshots.read(
          request.path,
          request.relation,
          request.query,
        ),
      };
    case "export": {
      const { exportSqlite } = await import("./sqliteParquet.ts");
      await exportSqlite(
        request.path,
        request.relation,
        request.selection,
        request.destination,
      );
      return {};
    }
    case "hash": {
      const rowBudget = 4096;
      const hashes: Record<string, string> = {};
      Object.setPrototypeOf(hashes, null);
      db.exec("BEGIN");

      try {
        const definition = db.prepare(
          "SELECT sql FROM main.sqlite_schema WHERE type='table' AND name=?",
        );

        const table = db.prepare(
          "SELECT wr FROM pragma_table_list WHERE schema='main' AND name=?",
        );

        const fields = db.prepare("SELECT name FROM pragma_table_xinfo(?)");

        for (const name of request.names) {
          const schema = definition.get(name);

          if (!schema) {
            continue;
          }

          if (
            db
              .prepare(
                "SELECT 1 FROM main." + quote(name) + " LIMIT 1 OFFSET " + rowBudget,
              )
              .get()
          ) {
            hashes[name] = "over-budget";
            continue;
          }

          const columns = new Set(
            fields.all(name).map((c) => String(c.name).toLowerCase()),
          );

          const rowid = table.get(name)?.wr
            ? undefined
            : ["rowid", "_rowid_", "oid"].find((n) => !columns.has(n));

          const sql =
            "SELECT " +
            (rowid ? rowid + "," : "") +
            "* FROM main." +
            quote(name) +
            " NOT INDEXED";

          const stmt = db.prepare(sql);
          stmt.setReadBigInts(true);
          stmt.setReturnArrays(true);
          const digest = Crypto.createHash("sha256").update(String(schema.sql) + "\n");
          let bytes = 0;

          for (const row of stmt.iterate()) {
            for (const value of Object.values(row)) {
              bytes +=
                typeof value === "string"
                  ? Buffer.byteLength(value)
                  : isUint8Array(value)
                    ? value.byteLength
                    : 8;
            }

            if (
              bytes > 4 * 1024 * 1024 ||
              Object.values(row).some(
                (v) => (typeof v === "string" || isUint8Array(v)) && v.length > 65_536,
              )
            ) {
              hashes[name] = "over-budget";
              break;
            }

            digest.update(
              JSON.stringify(row, (_key, v: unknown) =>
                typeof v === "bigint"
                  ? ["integer", String(v)]
                  : isUint8Array(v)
                    ? ["blob", Buffer.from(v).toString("base64")]
                    : v,
              ) + "\n",
            );
          }

          hashes[name] ??= digest.digest("hex");
        }

        return { hashes };
      } finally {
        db.exec("ROLLBACK");
      }
    }
  }
}

process.on("message", (request: Request) => {
  void handle(request).then(
    (reply) => {
      process.send?.(reply);
    },
    (error: unknown) => {
      process.send?.(
        { error: error instanceof Error ? error.message : String(error) },
        () => {
          if (request.op === "open") {
            process.disconnect();
          }
        },
      );
    },
  );
});

process.on("disconnect", () => process.exit());
