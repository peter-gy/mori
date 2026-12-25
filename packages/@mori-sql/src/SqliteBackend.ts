/** Opens SQLite notebooks with interruptible execution and table-level change detection. @module */
import * as Child from "node:child_process";
import { DatabaseSync, backup } from "node:sqlite";
import { Effect, Option, Semaphore } from "effect";
import {
  analyzeCell,
  sessionSetting,
  splitStatements,
  transactionControl,
} from "./SqlAnalysis.ts";
import type { Statement } from "./SqlAnalysis.ts";
import { keyword, qualified, quote, tokenize } from "@mori/sql-language/Lexer";
import { encodeAttachment } from "./internal/attachment.ts";
import type { Attachment } from "./internal/attachment.ts";
import { attempt, backendError, settled } from "./internal/driver.ts";
import type { Driver, Issue, SessionEvent } from "./internal/driver.ts";
import * as RelationFiles from "./internal/relationFiles.ts";
import { attach, authorize, inspect } from "./internal/sqliteCatalog.ts";
import * as Channel from "./internal/sqliteChannel.ts";
import type { Calls, Database, DataVersion } from "./internal/sqliteProtocol.ts";
import { registerSearch } from "./internal/sqliteRelations.ts";
import type { Settled } from "./internal/transaction.ts";

/** Checks that the SQLite workers run on a Node.js whose `node:sqlite` Mori supports. */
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

/** Milliseconds a statement waits while another connection holds the lock it needs. */
const lockWait = 10_000;

/** As {@link lockWait} for the analysis connection, whose wait stops the whole host. */
const hostLockWait = 1000;

/**
 * The value a statement asks SQLite to keep its journal or its locks in, or undefined.
 * A scratch database belongs to several processes at once, which need the modes it has.
 */
function sharingMode({ tokens }: Statement) {
  const at = tokens[2]?.value === "." ? 3 : 1;
  const name = keyword(tokens[at]).toLowerCase();
  const value = tokens[at + 2]?.value;

  return keyword(tokens[0]) === "PRAGMA" &&
    (name === "journal_mode" || name === "locking_mode") &&
    value !== undefined &&
    /^\w+$/.test(value)
    ? { name, value: value.toLowerCase() }
    : undefined;
}

/** The database of a process that reads files each call names. */
const scratch = (): Database => ({
  path: ":memory:",
  readWrite: false,
  disposable: false,
  timeout: 0,
  attachments: [],
  views: [],
});

/** Opens a worker process on demand and ends it with the scope. */
const start = (options: Channel.Options) =>
  Effect.acquireRelease(
    Effect.sync(() => Channel.make(options)),
    (channel) => channel.end,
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
  const files = yield* RelationFiles.open();
  // Several processes read a scratch database, and it outlives the one that runs its
  // cells, so it is a private file. Its write-ahead log lets them read during a write.
  const stored = memory ? files.scratch : path;
  // The analysis connection reads on the host's own thread, so it waits for nobody
  // unless the readers of a scratch database have to take turns.
  let timeout = 0;
  if (memory) {
    yield* sync(() => {
      using made = new DatabaseSync(stored);
      // The file gives back the space of what is dropped or deleted.
      made.exec("PRAGMA auto_vacuum = FULL");
      const mode = made.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode;
      // A folder without shared memory keeps no log, and readers then take turns with
      // the cell that writes.
      timeout = mode === "wal" ? 0 : hostLockWait;
    });
  }

  const db = yield* Effect.acquireRelease(
    sync(() => new DatabaseSync(stored, { readOnly: true, timeout })),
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

  const sources = attachments.map(encodeAttachment);

  /** What a fresh session process restores, and the temporary relations it would miss. */
  let views: Database["views"] = [];
  let temporary: ReadonlyArray<string> = [];
  let listener: ((event: SessionEvent) => void) | undefined;
  /** The statement the session is running, unless it only reads. */
  let running: Pick<Settled, "control" | "wrote" | "setting"> | null = null;

  const commits = memory ? undefined : watchCommits(db);

  const session = yield* start({
    database: () => ({
      path: stored,
      readWrite: readWrite || memory,
      disposable: memory,
      timeout: lockWait,
      attachments: sources,
      views,
    }),
    abandoned: "finish",
    onOpen: (version) => commits?.opened(version),
    onSession: (held) => {
      const { control = null, setting = null } = running ?? {};
      if (running !== null) {
        commits?.settled(held.settled);
      }
      // Its answer is here, so a process that closes now takes nothing uncertain along.
      running = null;
      listener?.({ kind: "settled", control, setting, ...held.settled });
      temporary = held.temporary ?? temporary;
      views = held.views ?? views;
    },
    onClose: () => {
      const restored = new Set(views.map(({ name }) => name));
      const lost = temporary.filter((name) => !restored.has(name));
      temporary = [...restored];
      // The database may hold a commit whose answer never came.
      listener?.({ kind: "lost", temporary: lost, unsettled: running });
      commits?.closed();
      running = null;
    },
  });
  const catalogReader = yield* start({
    database: () => ({
      path: stored,
      readWrite: false,
      disposable: false,
      timeout: lockWait,
      attachments: sources,
      views: [],
    }),
    abandoned: "stop",
  });
  const reader = yield* start({ database: scratch, abandoned: "stop" });
  const exporter = yield* start({ database: scratch, abandoned: "stop" });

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
    selectionSources: (names) => session.call("selection-sources", { names }),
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
      const [asked] = memory ? splitStatements(sql, "sqlite") : [];
      const mode = asked && sharingMode(asked);
      if (mode !== undefined) {
        // SQLite answers with the mode that holds now, and a cell reads the one it asked.
        return driver.execute(
          "SELECT '" + mode.value + "' AS " + quote(mode.name),
          revision,
        );
      }
      const { statementKind, writes } = analyzeCell(sql, "sqlite");
      const reads = statementKind === "select";
      const run = (request: Calls["execute"]["request"]) =>
        Effect.suspend(() => {
          const [statement] = splitStatements(sql, "sqlite");
          running = reads
            ? null
            : {
                control: statement ? transactionControl(statement) : null,
                wrote: writes,
                setting: statement ? sessionSetting(statement, "sqlite") : null,
              };
          return session.call("execute", request);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              running = null;
            }),
          ),
        );
      if (revision === undefined) {
        return run({ sql, reads });
      }
      const release = settled(() => files.release(revision));
      return settled(() => files.create(revision)).pipe(
        Effect.flatMap((path) =>
          run({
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
      views = [];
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

  if (commits === undefined) {
    return driver;
  }

  const watcher = yield* start({
    database: () => ({ ...scratch(), path, timeout: lockWait }),
    abandoned: "stop",
  });
  /** Every table of the file, with those the session's cells made. */
  const tables = () =>
    db
      .prepare(
        "SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
      )
      .all()
      .map((row) => String(row.name));
  const sampling = yield* Semaphore.make(1);
  const hashes = new Map<string, string>();
  const hash = (names: ReadonlyArray<string>) =>
    Effect.map(
      watcher.call("hash", { names }),
      (taken) => new Map(Object.entries(taken)),
    );
  /** The session's data version, or undefined when it cannot tell whose commits it saw. */
  const seen = Effect.suspend(() =>
    session.active() && !commits.inTransaction()
      ? session.call("data-version", null)
      : Effect.succeed(undefined),
  );

  return {
    ...driver,
    external: {
      observe: (name) =>
        Effect.gen(function* () {
          if (!hashes.has(name)) {
            for (const [table, value] of yield* hash([name])) {
              hashes.set(table, value);
            }
          }
        }).pipe(sampling.withPermits(1)),
      changes: (borrow) =>
        Effect.gen(function* () {
          const since = commits.count();
          const version = yield* sync(commits.version);
          if (version === commits.sampled()) {
            commits.sample(version, since);
            return [];
          }
          const own = commits.own();
          if (own !== undefined || running !== null) {
            const names = yield* sync(() =>
              tables().filter((name) => own?.has(qualified(["main", name]))),
            );
            const taken = yield* hash(names);
            // Asked last, so no commit of another program is in the hashes unnoticed.
            const session = yield* borrow(seen);
            if (Option.isNone(session)) {
              return [];
            }
            if (commits.alone(session.value)) {
              for (const name of names) {
                hashes.delete(name);
              }
              for (const [table, value] of taken) {
                hashes.set(table, value);
              }
              commits.sample(version, since);
              return [];
            }
          }
          const names = yield* sync(tables);
          const taken = yield* hash(names);
          const changed = [...new Set([...names, ...hashes.keys()])].flatMap(
            (table) => {
              const value = taken.get(table);
              return value === "over-budget" || value !== hashes.get(table)
                ? [{ table, certain: value !== "over-budget" }]
                : [];
            },
          );
          hashes.clear();
          for (const [table, value] of taken) {
            hashes.set(table, value);
          }
          commits.sample(version, since);
          commits.compare(Option.getOrUndefined(yield* borrow(seen)));
          return changed;
        }).pipe(sampling.withPermits(1)),
    },
  };
});

/**
 * Tells the session's commits to a database file from those of other programs.
 *
 * `PRAGMA data_version` on a connection changes with every commit but its own. The
 * analysis connection never commits, so its version changes with all of them, and the
 * session's with the others' alone. The two are comparable from a moment when the
 * analysis connection had sampled every commit.
 */
function watchCommits(db: DatabaseSync) {
  const version = () => {
    const row = db.prepare("PRAGMA data_version").get();
    if (!row) {
      throw new Error("SQLite did not report its data version");
    }
    return Number(row.data_version);
  };
  let sampled = version();
  /** The session's version as of `sampled`, or undefined while nobody knows. */
  let baseline: DataVersion | undefined;
  /** What the session wrote since `sampled`, or undefined when it committed nothing. */
  let own: ReadonlySet<string> | undefined;
  let count = 0;
  let open: Array<string> | null = null;

  const compare = (session: DataVersion | undefined) => {
    baseline = version() === sampled ? session : undefined;
  };

  return {
    version,
    sampled: () => sampled,
    own: () => own,
    /** How often the session committed, so a check notices a commit beside it. */
    count: () => count,
    inTransaction: () => open !== null,
    /** Whether the session saw no commit of another program since `sampled`. */
    alone: (session: DataVersion | undefined) =>
      baseline !== undefined && session === baseline,
    compare,
    opened: compare,
    closed: () => {
      baseline = undefined;
      open = null;
    },
    settled: ({ state, wrote }: Omit<Settled, "control">) => {
      if (state !== "none") {
        open = [...(open ?? []), ...wrote];
        return;
      }
      own = new Set([...(own ?? []), ...(open ?? []), ...wrote]);
      open = null;
      count += 1;
    },
    sample: (at: number, since: number) => {
      sampled = at;
      if (count === since) {
        own = undefined;
      }
    },
  };
}
