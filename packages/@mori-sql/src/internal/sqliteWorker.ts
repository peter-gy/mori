/** SQLite's synchronous stepping runs in a disposable Node process. @module */
import { DatabaseSync } from "node:sqlite";
import { isUint8Array } from "node:util/types";
import * as Crypto from "node:crypto";
import * as Snapshots from "./sqliteRelations.ts";
import type { Answer, Calls, Message, Op, Session } from "./sqliteProtocol.ts";
import { attach, authorize, inspect, objects, writtenBy } from "./sqliteCatalog.ts";
import { decodeAttachment } from "./attachment.ts";
import { quote } from "@mori/sql-language/Lexer";
import { queryCatalog } from "./relationQuery.ts";

let db: DatabaseSync;
let schemas = ["main", "temp"];
/** The call whose caller went away. */
let abandoned = 0;
/** What the current call changed: the session's temporary relations, or possibly anything. */
let changed: "nothing" | "bindings" | "database" = "nothing";
/** The relations the current call may write, by what it changes of them. */
const writes = { rows: new Set<string>(), definition: new Set<string>() };
/** The rows this connection had changed when the current statement began. */
let rowsBefore = 0;

function forgetWrites() {
  writes.rows.clear();
  writes.definition.clear();
}

function rowsChanged() {
  return Number(db.prepare("SELECT total_changes() AS n").get()?.n);
}

function settled(failed: boolean): Session["settled"] {
  // A statement that fails keeps rows under `OR FAIL` alone, and never a definition.
  const rows = writes.rows.size > 0 && rowsChanged() !== rowsBefore ? writes.rows : [];
  return {
    outcome: failed ? "failed" : "succeeded",
    state: db.isTransaction ? "open" : "none",
    wrote: [...rows, ...(failed ? [] : writes.definition)],
  };
}

interface Told {
  readonly session: Session;
  readonly error?: string;
}

/**
 * What the session holds after the call. The image of a database can grow too large to
 * send, and the call then fails, while what it did to the database stands and is told.
 */
function session(failed: boolean): Told {
  const objects = db
    .prepare(
      "SELECT name, type, sql FROM sqlite_temp_schema WHERE type IN ('table', 'view') AND name NOT GLOB 'sqlite_*' ORDER BY name",
    )
    .all();

  const held = {
    settled: settled(failed),
    temporary: objects.map(({ name }) => String(name)),
  };
  if (db.isTransaction) {
    return { session: held };
  }
  try {
    const committed = {
      views: objects
        .filter(({ type }) => type === "view")
        .map(({ name, sql }) => ({
          name: String(name),
          sql: String(sql).replace(/^CREATE VIEW /i, "CREATE TEMP VIEW "),
        })),
      image:
        changed === "database" && db.location() === null
          ? Buffer.from(db.serialize()).toString("base64")
          : undefined,
    };
    return { session: { ...held, committed } };
  } catch (error) {
    return { session: held, ...failure(error) };
  }
}

function hash(names: ReadonlyArray<string>) {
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

    for (const name of names) {
      const schema = definition.get(name);

      if (!schema) {
        continue;
      }

      if (
        db
          .prepare("SELECT 1 FROM main." + quote(name) + " LIMIT 1 OFFSET " + rowBudget)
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

    return hashes;
  } finally {
    db.exec("ROLLBACK");
  }
}

/** Drops the bound views that a schema change would otherwise trip over. */
function dropBrokenViews() {
  const views = db
    .prepare("SELECT name FROM sqlite_temp_schema WHERE type='view'")
    .all();

  for (const { name } of views) {
    const qualified = "temp." + quote(String(name));

    try {
      db.prepare("SELECT * FROM " + qualified + " LIMIT 0");
    } catch (error) {
      if (!(error instanceof Error && /no such (table|column)/i.test(error.message))) {
        throw error;
      }
      db.exec("DROP VIEW " + qualified);
    }
  }
}

type Handlers = {
  readonly [K in Op]: (
    request: Calls[K]["request"],
    id: number,
  ) => Calls[K]["reply"] | Promise<Calls[K]["reply"]>;
};

const handlers: Handlers = {
  async open({ path, readWrite, attachments, views, image }) {
    db = new DatabaseSync(path, { readOnly: path !== ":memory:" && !readWrite });

    if (image !== undefined) {
      db.deserialize(Buffer.from(image, "base64"));
    }
    const sources = attachments.map(decodeAttachment);
    await attach(db, sources);
    schemas = ["main", "temp", ...sources.map(({ alias }) => alias)];
    db.setAuthorizer((action, first, second, schema) => {
      const write = writtenBy(action, first, second, schema);
      if (write !== undefined) {
        writes[write.part].add(write.relation);
      }
      return authorize(action);
    });
    Snapshots.registerSearch(db);

    for (const { sql } of views) {
      db.exec(sql);
    }

    return null;
  },
  "temporary-catalog": () => inspect(db, "temp"),
  "selection-sources": () =>
    schemas.flatMap((schema) =>
      objects(db, schema).map((object) => ({
        reference: [schema, String(object.name)],
        kind: object.type === "view" ? "view" : "table",
        sql: String(object.sql),
      })),
    ),
  "stable-functions"({ names }) {
    // SQLite flags deterministic scalar functions. It never flags an aggregate or
    // window function, whose result depends on the rows alone.
    const rows = db
      .prepare(
        "SELECT lower(name) AS name FROM pragma_function_list GROUP BY lower(name) HAVING min(flags & 0x800 <> 0 OR type IN ('a', 'w'))",
      )
      .all();
    return rows.map((row) => String(row.name)).filter((name) => names.includes(name));
  },
  async read({ name }, id) {
    const { capture } = await import("./sqliteArrow.ts");
    const { chunks, capturedAt } = await capture(
      db.prepare("SELECT * FROM " + quote(name)),
      () => abandoned === id,
    );
    return {
      at: capturedAt,
      chunks: chunks.map((chunk) => Buffer.from(chunk).toString("base64")),
    };
  },
  discard({ name }) {
    changed = "bindings";
    db.exec("DROP VIEW IF EXISTS temp." + quote(name));
    // The caller drops a name it already forgot.
    forgetWrites();
    return null;
  },
  bind({ name, sql }) {
    changed = "bindings";
    db.exec("SAVEPOINT mori_binding");

    try {
      db.exec("DROP VIEW IF EXISTS temp." + quote(name));
      db.exec("CREATE TEMP VIEW " + quote(name) + " AS " + sql);
      db.exec("RELEASE mori_binding");
    } catch (error) {
      db.exec("ROLLBACK TO mori_binding; RELEASE mori_binding");
      throw error;
    }

    return null;
  },
  execute({ sql, reads, destination }) {
    if (/^ALTER\s+TABLE\b/i.test(sql)) {
      dropBrokenViews();
      forgetWrites();
    }
    rowsBefore = rowsChanged();
    const statement = db.prepare(sql);
    // Set first, since a statement such as `INSERT OR FAIL` keeps the rows it changed
    // before it failed.
    changed = reads ? "nothing" : "database";
    return Snapshots.consume(statement, destination);
  },
  async "catalog-query"({ relation, query }) {
    db.exec("SAVEPOINT mori_catalog_read");
    try {
      return await queryCatalog("sqlite", relation, query, Snapshots.reader(db));
    } finally {
      db.exec("RELEASE mori_catalog_read");
    }
  },
  query: ({ path, relation, query }) => Snapshots.read(path, relation, query),
  async export({ path, relation, selection, destination }) {
    const { exportSqlite } = await import("./sqliteParquet.ts");
    await exportSqlite(path, relation, selection, destination);
    return null;
  },
  hash: ({ names }) => hash(names),
};

const failure = (error: unknown) => ({
  error: error instanceof Error ? error.message : String(error),
});

async function answer<K extends Op>(
  id: number,
  op: K,
  request: Calls[K]["request"],
): Promise<Answer<K>> {
  changed = "nothing";
  forgetWrites();
  const outcome = await Promise.resolve()
    .then(() => handlers[op](request, id))
    .then((reply) => ({ reply }), failure);
  try {
    return {
      id,
      ...outcome,
      ...(changed !== "nothing" && session("error" in outcome)),
    };
  } catch (error) {
    return { id, ...failure(error) };
  }
}

process.on("message", (message: Message) => {
  if ("abandon" in message) {
    abandoned = message.abandon;
    return;
  }
  void answer(message.id, message.op, message.request).then((reply) => {
    process.send?.(reply, () => {
      // A worker without a database can answer nothing.
      if (message.op === "open" && "error" in reply) {
        process.disconnect();
      }
    });
  });
});

process.on("disconnect", () => process.exit());
