/** Opens SQLite notebooks with interruptible execution and table-level change detection. @module */
import * as Child from "node:child_process";
import { DatabaseSync, backup } from "node:sqlite";
import { Effect, Semaphore } from "effect";
import type { Reply, Request } from "./internal/sqliteWorker.ts";
import type { Destination } from "./internal/sqliteRelations.ts";
import { attempt, backendError } from "./internal/session.ts";
import type { Driver } from "./internal/session.ts";
import { analyzeCell } from "./SqlAnalysis.ts";
import { tokenize } from "./internal/lexer.ts";
import * as RelationFiles from "./internal/relationFiles.ts";
import { attach, authorize, inspect } from "./internal/sqliteCatalog.ts";
import { encodeAttachment } from "./internal/attachment.ts";
import type { Attachment } from "./internal/attachment.ts";

const node = process.versions.bun ? "node" : process.execPath;

/** Checks that the SQLite worker's Node.js supports database serialization. */
export function checkSqliteNode(): void {
  const required = "SQLite requires Node.js 24.16+ on the 24.x line or Node.js 26+.";
  let version: string;

  try {
    version = process.versions.bun
      ? Child.execFileSync(node, ["--version"], {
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

/** Each channel accepts one outstanding request, serialized by the notebook permit. */
class Worker {
  child: Child.ChildProcess | undefined;
  closed: Promise<void> = Promise.resolve();
  views: Array<string> = [];
  image: string | undefined;
  pending: { resolve: (reply: Reply) => void; reject: (e: Error) => void } | undefined;
  async request(request: Request) {
    const child = this.child;

    if (!child?.connected) {
      throw new Error("SQLite worker disconnected");
    }

    return new Promise<Reply>((resolve, reject) => {
      this.pending = { resolve, reject };
      child.send(request, (error) => {
        if (error) {
          reject(error);
        }
      });
    });
  }
  async call(
    connection: {
      path: string;
      readWrite: boolean;
      attachments?: ReadonlyArray<Attachment>;
    },
    request: Request,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();

    if (!this.child) {
      const child = Child.fork(
        new URL("./internal/sqliteWorker.ts", import.meta.url),
        [],
        {
          execPath: node,
          execArgv: [],
          // Bun and Node.js share only the JSON wire format.
          serialization: "json",
          stdio: ["ignore", "ignore", "inherit", "ipc"],
        },
      );

      this.child = child;
      this.closed = new Promise((resolve) => {
        child.once("close", () => {
          this.child = undefined;
          this.pending?.reject(new Error("SQLite execution interrupted"));
          this.pending = undefined;
          resolve();
        });
      });
      child.on("error", (e) => this.pending?.reject(e));
      child.on("message", (reply: Reply) => {
        const pending = this.pending;
        this.pending = undefined;

        if (reply.error !== undefined) {
          pending?.reject(new Error(reply.error));
        } else {
          pending?.resolve(reply);
        }
      });

      try {
        const open: Extract<Request, { op: "open" }> = {
          op: "open",
          ...connection,
          attachments: (connection.attachments ?? []).map(encodeAttachment),
          views: this.views,
        };
        if (this.image) {
          open.image = this.image;
        }
        await this.request(open);
      } catch (error) {
        await this.stop();
        throw error;
      }
    }

    signal?.throwIfAborted();
    const reply = await this.request(request);

    if (reply.views) {
      this.views = reply.views;
    }

    if (reply.image) {
      this.image = reply.image;
    }

    return reply;
  }
  async stop() {
    this.child?.kill("SIGKILL");
    await this.closed;
  }
}

/**
 * Opens a scoped SQLite database with an independent read-only analysis connection. A
 * retained result keeps the leading rows within `retain`.
 */
export const open = Effect.fnUntraced(function* (
  path: string,
  readWrite: boolean = false,
  attachments: ReadonlyArray<Attachment> = [],
  retain: RelationFiles.Retention = RelationFiles.retention,
) {
  yield* Effect.try({ try: checkSqliteNode, catch: backendError });
  const memory = path === ":memory:";

  const db = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new DatabaseSync(path, { readOnly: !memory }),
      catch: backendError,
    }),
    (db) => Effect.sync(() => db.close()),
  );

  yield* attempt(() => attach(db, attachments));
  const schemas = ["main", ...attachments.map(({ alias }) => alias)];
  const relations = yield* Effect.try({ try: () => inspect(db), catch: backendError });

  const row = db.prepare("SELECT sqlite_version() AS version").get();
  if (!row) {
    throw new Error("SQLite did not report its version");
  }
  const version = String(row.version);

  const files = yield* RelationFiles.open();
  const worker = new Worker(),
    watcher = new Worker(),
    reader = new Worker(),
    catalogReader = new Worker();

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      await Promise.all([
        worker.stop(),
        watcher.stop(),
        reader.stop(),
        catalogReader.stop(),
      ]);
    }),
  );
  const names = relations.filter((r) => r.kind === "table").map((r) => r.name);

  const versionOfData = () => {
    const row = db.prepare("PRAGMA data_version").get();
    if (!row) {
      throw new Error("SQLite did not report its data version");
    }
    return Number(row.data_version);
  };

  let previousVersion = versionOfData();
  const sampling = yield* Semaphore.make(1);

  const sample = <A>(work: () => Promise<A>) =>
    Effect.runPromise(sampling.withPermits(1)(attempt(work)));

  const connection = { path, readWrite, attachments };

  const hash = async (tables: Array<string>) => {
    const reply = await watcher.call(
      { path, readWrite: false },
      { op: "hash", names: tables },
    );
    if (!reply.hashes) {
      throw new Error("Missing SQLite hash reply");
    }
    return reply.hashes;
  };

  let previous: Record<string, string> = {};
  Object.setPrototypeOf(previous, null);

  const observe = async (name: string) => {
    if (!Object.hasOwn(previous, name)) {
      Object.assign(previous, await hash([name]));
    }
  };

  const changes = async () => {
    const version = versionOfData();

    if (version === previousVersion) {
      return [];
    }
    const current = await hash(names);

    const changed = names.filter(
      (n) => current[n] === "over-budget" || current[n] !== previous[n],
    );

    previous = current;
    previousVersion = version;

    return changed;
  };

  db.setAuthorizer(authorize);

  const abortRead = () => {
    void reader.stop();
  };
  async function readSnapshot(
    request: Extract<Request, { op: "query" | "export" }>,
    signal: AbortSignal,
  ) {
    signal.addEventListener("abort", abortRead, { once: true });
    try {
      return await reader.call({ path: ":memory:", readWrite: false }, request, signal);
    } finally {
      signal.removeEventListener("abort", abortRead);
      if (signal.aborted) {
        await reader.stop();
      }
    }
  }

  // The catalog reader holds a copy of the in-memory main database so a cancelled read can stop it.
  let replica: string | null = null;
  async function replicate(signal: AbortSignal) {
    const reply = await worker.call(
      connection,
      { op: "replica", since: replica },
      signal,
    );
    if (!reply.replica) {
      throw new Error("Missing SQLite replica reply");
    }
    if (reply.replica.image !== undefined) {
      await catalogReader.stop();
      catalogReader.image = reply.replica.image;
    }
    replica = reply.replica.token;
  }

  const driver: Driver = {
    catalog: { engine: "sqlite", path, version, relations },
    async inspect() {
      db.exec("BEGIN");
      try {
        return { relations: schemas.flatMap((schema) => inspect(db, schema)), schemas };
      } finally {
        db.exec("ROLLBACK");
      }
    },
    async inspectTemporary() {
      if (!worker.child?.connected) {
        return [];
      }
      const reply = await worker.call(connection, { op: "temporary-catalog" });
      return reply.temporaryCatalog ?? [];
    },
    async selectionSources(signal) {
      const reply = await worker.call(connection, { op: "selection-sources" }, signal);
      return reply.selectionSources ?? [];
    },
    async readTable(name, signal) {
      const { arrow } = await worker.call(connection, { op: "read", name }, signal);
      if (!arrow) {
        throw new Error("Missing SQLite Arrow stream");
      }
      return {
        encoding: "arrow",
        mode: "sample",
        capturedAt: arrow.capturedAt,
        chunks: arrow.chunks.map((chunk) => Buffer.from(chunk, "base64")),
      };
    },
    async execute(sql, signal, revision) {
      const snapshot = analyzeCell(sql, "sqlite").statementKind !== "select";
      const execute = async (destination?: Destination) => {
        const reply = await worker.call(
          connection,
          {
            op: "execute",
            sql,
            snapshot,
            ...(destination && { destination }),
          },
          signal,
        );
        if (reply.image) {
          // SQLite implements deserialization by attaching the supplied in-memory image.
          db.setAuthorizer(null);
          try {
            db.deserialize(Buffer.from(reply.image, "base64"));
          } finally {
            db.setAuthorizer(authorize);
          }
        }
        if (!reply.result) {
          throw new Error("Missing SQLite execution result");
        }
        return reply.result;
      };
      if (revision === undefined) {
        return execute();
      }
      return files.capture(revision, async (path) => {
        const result = await execute({ path, revision, ...retain });
        if (!result.relation) {
          await files.release(revision);
        }
        return result;
      });
    },
    async queryCatalog(relation, query, signal) {
      const shared = relation.schema === "temp";
      const channel = shared ? worker : catalogReader;
      if (memory && relation.schema === "main") {
        await replicate(signal);
      }
      const abort = () => {
        void channel.stop();
      };
      // A cancelled temp read drains on the session worker so it can keep its temp tables.
      if (!shared) {
        signal.addEventListener("abort", abort, { once: true });
      }
      try {
        const { queryResult } = await channel.call(
          { ...connection, readWrite: shared && readWrite },
          { op: "catalog-query", relation, query },
          signal,
        );
        if (!queryResult) {
          throw new Error("Missing SQLite catalog query result");
        }
        return queryResult;
      } finally {
        signal.removeEventListener("abort", abort);
        if (!shared && signal.aborted) {
          await channel.stop();
        }
      }
    },
    async queryRelation(relation, query, signal) {
      const { queryResult } = await readSnapshot(
        { op: "query", path: files.path(relation.revision), relation, query },
        signal,
      );
      if (!queryResult) {
        throw new Error("Missing SQLite relation result");
      }
      return queryResult;
    },
    async exportRelation(relation, selection, destination, signal) {
      await readSnapshot(
        {
          op: "export",
          path: files.path(relation.revision),
          relation,
          selection,
          destination,
        },
        signal,
      );
    },
    releaseRelation: files.release,
    async bind(name, sql, signal) {
      await worker.call(connection, { op: "bind", name, sql }, signal);
    },
    async discard(name) {
      await worker.call(connection, { op: "discard", name });
    },
    interrupt: () => {
      void worker.stop();
    },
    async reset() {
      await worker.stop();
      worker.views = [];
    },
    async validate(sql) {
      try {
        db.prepare(sql);

        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const token = /near "([^"]+)": syntax error/.exec(message);

        const at = token
          ? tokenize(sql, "sqlite").tokens.find((t) => t.value === token[1])?.start
          : undefined;

        const issue = {
          kind: /no such table/i.test(message)
            ? "missing-table"
            : /no such column/i.test(message)
              ? "missing-column"
              : /not authorized/i.test(message)
                ? "authorization"
                : /syntax error|incomplete input|unrecognized token/i.test(message)
                  ? "syntax"
                  : "sqlite",
          message,
        };
        return at === undefined ? issue : { ...issue, offset: at };
      }
    },
    async copy(target) {
      await backup(db, target);
    },
  };

  if (!memory) {
    driver.changes = () => sample(changes);
    driver.observe = (name) => sample(() => observe(name));
  }
  return driver;
});
