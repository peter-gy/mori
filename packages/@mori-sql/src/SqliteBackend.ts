/** Opens SQLite notebooks with interruptible execution and table-level change detection. @module */
import * as Child from "node:child_process";
import { DatabaseSync, backup } from "node:sqlite";
import { Effect, Semaphore } from "effect";
import { analyzeCell } from "./SqlAnalysis.ts";
import { tokenize } from "@mori/sql-language/Lexer";
import { encodeAttachment } from "./internal/attachment.ts";
import type { Attachment } from "./internal/attachment.ts";
import { attempt, backendError, settled } from "./internal/driver.ts";
import type { Driver, Issue } from "./internal/driver.ts";
import * as RelationFiles from "./internal/relationFiles.ts";
import { attach, authorize, inspect } from "./internal/sqliteCatalog.ts";
import * as Channel from "./internal/sqliteChannel.ts";
import type { Database } from "./internal/sqliteProtocol.ts";
import { registerSearch } from "./internal/sqliteRelations.ts";

/** Checks that the SQLite worker's Node.js supports database serialization. */
export function checkSqliteNode(): void {
  const required = "SQLite requires Node.js 24.16+ on the 24.x line or Node.js 26+.";
  let version: string;

  try {
    version = process.versions.bun
      ? Child.execFileSync(Channel.node, ["--version"], {
          encoding: "utf8",
          timeout: 3000,
        }).trim()
      : `v${process.versions.node}`;
  } catch {
    throw new Error(`${required} Make node available on PATH.`);
  }

  const match = /^v(\d+)\.(\d+)\.\d+$/.exec(version);
  const major = Number(match?.[1]);
  const minor = Number(match?.[2]);

  if (!(major >= 26 || (major === 24 && minor >= 16))) {
    throw new Error(`${required}${match === null ? "" : ` Found ${version}.`}`);
  }
}

/** Reads a rejected statement's message for its kind and where SQLite stopped. */
function issueOf(sql: string, message: string): Issue {
  const token = /near "([^"]+)": syntax error/.exec(message);
  const offset = token
    ? tokenize(sql, "sqlite").tokens.find((t) => t.value === token[1])?.start
    : undefined;
  const kind = /no such table/i.test(message)
    ? "missing-table"
    : /no such column/i.test(message)
      ? "missing-column"
      : /not authorized/i.test(message)
        ? "authorization"
        : /syntax error|incomplete input|unrecognized token/i.test(message)
          ? "syntax"
          : "sqlite";
  return { kind, message, ...(offset !== undefined && { offset }) };
}

/** The database of a process that reads files each call names. */
const scratch = (): Database => ({
  path: ":memory:",
  readWrite: false,
  attachments: [],
  views: [],
});

/** Opens a worker process on demand and ends it with the scope. */
const start = (options: Channel.Options) =>
  Effect.acquireRelease(
    Effect.sync(() => Channel.make(options)),
    (channel) => channel.stop,
  );

const sync = <A>(work: () => A) => Effect.try({ try: work, catch: backendError });

/**
 * Opens a scoped SQLite database with an independent read-only analysis connection. A
 * retained result keeps the leading rows within `retain`.
 *
 * SQLite steps a statement synchronously, so each kind of work has a process of its own.
 * Ending a process is the only way to stop its statement. The session's process holds
 * temporary tables, so an abandoned read finishes there and only `interrupt` ends it.
 * The other processes hold nothing and stop with their caller.
 */
export const open = Effect.fnUntraced(function* (
  path: string,
  readWrite: boolean = false,
  attachments: ReadonlyArray<Attachment> = [],
  retain: RelationFiles.Retention = RelationFiles.retention,
) {
  yield* sync(checkSqliteNode);
  const memory = path === ":memory:";

  const db = yield* Effect.acquireRelease(
    sync(() => new DatabaseSync(path, { readOnly: !memory })),
    (db) => Effect.sync(() => db.close()),
  );

  yield* attempt(() => attach(db, attachments));
  const schemas = ["main", ...attachments.map(({ alias }) => alias)];
  const relations = yield* sync(() => inspect(db));

  const row = db.prepare("SELECT sqlite_version() AS version").get();
  if (!row) {
    throw new Error("SQLite did not report its version");
  }
  const version = String(row.version);

  const files = yield* RelationFiles.open();
  const sources = attachments.map(encodeAttachment);

  /** What a fresh session process restores, and the temporary relations it would miss. */
  let committed: Pick<Database, "views" | "image"> = { views: [] };
  let temporary: ReadonlyArray<string> = [];
  let listener: ((lost: ReadonlyArray<string>) => void) | undefined;

  const session = yield* start({
    database: () => ({ path, readWrite, attachments: sources, ...committed }),
    abandoned: "finish",
    onSession: (held) => {
      temporary = held.temporary;
      if (held.committed) {
        const { views, image = committed.image } = held.committed;
        committed = { views, image };
        if (held.committed.image !== undefined) {
          show(held.committed.image);
        }
      }
    },
    onClose: () => {
      const restored = new Set(committed.views.map(({ name }) => name));
      const lost = temporary.filter((name) => !restored.has(name));
      temporary = [...restored];
      listener?.(lost);
    },
  });
  // The catalog reader of an in-memory database opens the session's last committed image.
  const catalogReader = yield* start({
    database: () => ({
      path,
      readWrite: false,
      attachments: sources,
      views: [],
      image: committed.image,
    }),
    abandoned: "stop",
    version: () => committed.image,
  });
  const reader = yield* start({ database: scratch, abandoned: "stop" });
  const exporter = yield* start({ database: scratch, abandoned: "stop" });

  /** Shows the analysis connection an in-memory database's committed contents. */
  const show = (image: string) => {
    // SQLite implements deserialization by attaching the supplied in-memory image.
    db.setAuthorizer(null);
    try {
      db.deserialize(Buffer.from(image, "base64"));
    } finally {
      db.setAuthorizer(authorize);
    }
  };

  db.setAuthorizer(authorize);
  registerSearch(db);

  const driver: Driver = {
    catalog: { engine: "sqlite", path, version, relations },
    inspect: sync(() => {
      db.exec("BEGIN");
      try {
        return { relations: schemas.flatMap((schema) => inspect(db, schema)), schemas };
      } finally {
        db.exec("ROLLBACK");
      }
    }),
    // Without a process there is no session, so neither answer is worth starting one.
    inspectTemporary: Effect.suspend(() =>
      session.active() ? session.call("temporary-catalog", null) : Effect.succeed([]),
    ),
    transaction: Effect.suspend(() =>
      session.active() ? session.call("transaction", null) : Effect.succeed(false),
    ),
    selectionSources: session.call("selection-sources", null),
    stableFunctions: (names) => session.call("stable-functions", { names }),
    readTable: (name) =>
      session.call("read", { name }).pipe(
        Effect.map(({ chunks, at }) => ({
          encoding: "arrow",
          mode: "sample",
          capturedAt: at,
          chunks: chunks.map((chunk) => Buffer.from(chunk, "base64")),
        })),
      ),
    execute: (sql, revision) => {
      const reads = analyzeCell(sql, "sqlite").statementKind === "select";
      if (revision === undefined) {
        return session.call("execute", { sql, reads });
      }
      const release = settled(() => files.release(revision));
      return settled(() => files.create(revision)).pipe(
        Effect.flatMap((path) =>
          session.call("execute", {
            sql,
            reads,
            destination: { path, revision, ...retain },
          }),
        ),
        Effect.tap((result) => (result.relation ? Effect.void : release)),
        Effect.onError(() =>
          Effect.ignore(release, { log: "Warn", message: "mori.sql.release_failed" }),
        ),
      );
    },
    queryCatalog: (relation, query) =>
      (relation.schema === "temp" ? session : catalogReader).call("catalog-query", {
        relation,
        query,
      }),
    queryRelation: (relation, query) =>
      Effect.suspend(() =>
        reader.call("query", {
          path: files.path(relation.revision),
          relation,
          query,
        }),
      ),
    exportRelation: (relation, selection, destination) =>
      Effect.suspend(() =>
        exporter.call("export", {
          path: files.path(relation.revision),
          relation,
          selection,
          destination,
        }),
      ).pipe(Effect.asVoid),
    releaseRelation: (revision) => settled(() => files.release(revision)),
    bind: (name, sql) => Effect.asVoid(session.call("bind", { name, sql })),
    materialize: (name, sql) => Effect.asVoid(session.call("bind", { name, sql })),
    discard: (name) => Effect.asVoid(session.call("discard", { name })),
    interrupt: session.interrupt,
    reset: Effect.suspend(() => {
      temporary = [];
      committed = { views: [], image: committed.image };
      return session.stop;
    }),
    watchSession: (listen) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          listener = listen;
        }),
        () =>
          Effect.sync(() => {
            listener = undefined;
          }),
      ),
    validate: (sql) =>
      Effect.sync(() => {
        try {
          db.prepare(sql);
          return undefined;
        } catch (error) {
          return issueOf(sql, error instanceof Error ? error.message : String(error));
        }
      }),
    copy: (target) => settled(() => backup(db, target)).pipe(Effect.asVoid),
  };

  if (memory) {
    return driver;
  }

  const watcher = yield* start({
    database: () => ({ path, readWrite: false, attachments: [], views: [] }),
    abandoned: "stop",
  });
  const names = relations.filter((r) => r.kind === "table").map((r) => r.name);
  const versionOfData = () => {
    const row = db.prepare("PRAGMA data_version").get();
    if (!row) {
      throw new Error("SQLite did not report its data version");
    }
    return Number(row.data_version);
  };
  const sampling = yield* Semaphore.make(1);
  const hashes = new Map<string, string>();
  let sampled = versionOfData();

  return {
    ...driver,
    external: {
      observe: (name) =>
        Effect.gen(function* () {
          if (!hashes.has(name)) {
            const taken = yield* watcher.call("hash", { names: [name] });
            for (const [table, hash] of Object.entries(taken)) {
              hashes.set(table, hash);
            }
          }
        }).pipe(sampling.withPermits(1)),
      changes: Effect.gen(function* () {
        const version = yield* sync(versionOfData);
        if (version === sampled) {
          return [];
        }
        const taken = new Map(Object.entries(yield* watcher.call("hash", { names })));
        const changed = names.filter((name) => {
          const hash = taken.get(name);
          return hash === "over-budget" || hash !== hashes.get(name);
        });
        hashes.clear();
        for (const [table, hash] of taken) {
          hashes.set(table, hash);
        }
        sampled = version;
        return changed;
      }).pipe(sampling.withPermits(1)),
    },
  };
});
