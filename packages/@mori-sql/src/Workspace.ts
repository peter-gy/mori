/** Registers SQL databases as reactive notebooks in a core host. @module */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as DocumentFile from "@mori/core/DocumentFile";
import * as Files from "@mori/core/Files";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import { Context, Effect, Exit, Layer, Scope, Semaphore } from "effect";
import * as DuckDb from "./DuckDbBackend.ts";
import * as Sqlite from "./SqliteBackend.ts";
import { fingerprint, formatMarkdownCell } from "./SqlCell.ts";
import { attempt } from "./internal/session.ts";
import type { Options as RuntimeOptions, Driver } from "./internal/session.ts";
import { makeRuntime, seed } from "./internal/runtime.ts";
import * as Scratch from "./internal/scratch.ts";
import * as Sidecar from "./internal/sidecar.ts";
import type { Dialect } from "./internal/lexer.ts";

/** Paths and execution settings for a SQL host. */
export interface Options extends RuntimeOptions {
  /** Existing database files to register. */
  files?: ReadonlyArray<string>;
  /** Discover databases directly inside this directory. */
  directory?: string;
  /** Engine used by notebook.create. Defaults to DuckDB. */
  scratchEngine?: Dialect;
}

/** Operations available through the core HTTP service. */
export const operations = [
  "notebook.create",
  "notebook.delete",
  "notebook.update",
  "notebook.edit",
  "notebook.emit",
  "notebook.save",
  "runtime.start",
  "runtime.stop",
  "runtime.restart",
  "runtime.run",
  "runtime.interrupt",
  "runtime.cancel",
  "mori.value.read",
] as const;

const supported = /\.(sqlite3?|db|duckdb)$/i;

const open = (engine: Dialect, path: string, readWrite: boolean) =>
  engine === "sqlite" ? Sqlite.open(path, readWrite) : DuckDb.open(path, readWrite);

async function fileKind(path: string) {
  const file = await Fs.open(path, "r");

  try {
    const header = Buffer.alloc(32);
    const { bytesRead } = await file.read(header, 0, header.length, 0);

    if (header.subarray(0, 16).toString("latin1") === "SQLite format 3\0") {
      return "sqlite";
    }

    if (header.subarray(8, 12).toString("latin1") === "DUCK") {
      return "duckdb";
    }

    if (DocumentFile.isSigned(Scratch.signature, header.toString("utf8"))) {
      return "scratch";
    }

    if (bytesRead === 0 && supported.test(path)) {
      return /\.duckdb$/i.test(path) ? "duckdb" : "sqlite";
    }

    if (supported.test(path)) {
      throw new Error("Unrecognized database header");
    }

    return undefined;
  } finally {
    await file.close();
  }
}

/** Builds a SQL catalog and owns its notebooks until the enclosing scope closes. */
export const createSqlHost = Effect.fnUntraced(function* (options: Options = {}) {
  const owner = yield* Scope.Scope;
  const host = yield* Host.make({ operations });
  const projectId = Protocol.Schemas.ProjectId.make("sql");

  const controls = new Map<
    string,
    {
      check: () => Effect.Effect<void, Backend.BackendError>;
      copy: (path: string) => Effect.Effect<void, Backend.BackendError>;
      engine: Dialect;
    }
  >();

  const backend = (
    driver: Driver,
    access: boolean,
    save?: Backend.Backend["save"],
  ): Backend.Make =>
    Effect.fnUntraced(function* (ctx) {
      const { relations } = seed(driver.catalog, options.cellFormat);

      const runtime = yield* makeRuntime(
        driver,
        ctx,
        relations,
        { ...options, readWrite: access },
        save,
      );

      controls.set(ctx.notebookId, {
        check: runtime.checkExternalChanges,
        copy: runtime.copy,
        engine: driver.catalog.engine,
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          controls.delete(ctx.notebookId);
        }),
      );

      return runtime.backend;
    });

  const scratch = options.scratchEngine ?? "duckdb";
  const { directory } = options;
  const root = directory ? yield* attempt(() => Fs.realpath(directory)) : null;

  const project: Protocol.Project = {
    id: projectId,
    name: "SQL",
    root,
    status: "indexed",
    message: null,
    operations: ["notebook.create"],
  };

  /** Orders the creation and deletion of scratch files. */
  const changes = yield* Semaphore.make(1);
  /** The scratch file the store gave each notebook, and the deletions it still owes. */
  const ledger = Files.ledger();

  const scratchBackend: Backend.Make = Effect.fnUntraced(function* (ctx) {
    const db = yield* open(scratch, ":memory:", true);

    return yield* backend(db, true, (doc) =>
      attempt(async () => {
        const path = host.record(ctx.notebookId)?.path;

        if (path && root) {
          const file = await Files.replace(
            root,
            path,
            DocumentFile.encode(Scratch.signature, {
              cells: [...doc.cells.values()].map(Document.cellInput),
              appConfig: doc.appConfig,
            }),
          );
          // The save replaces the file, so the store records the new one.
          ledger.refresh(path, file);
        }
      }).pipe(changes.withPermits(1)),
    )(ctx);
  });

  const projectOptions: Host.ProjectOptions = {
    fingerprint: (code) => fingerprint(code, scratch),
    backend: scratchBackend,
    create: Effect.fnUntraced(function* ({ name, path }) {
      const cells = [
        {
          id: Protocol.Schemas.CellId.make("overview"),
          name: "overview",
          code: formatMarkdownCell(
            "# " + (scratch === "sqlite" ? "SQLite" : "DuckDB") + " scratch database",
          ),
        },
      ];

      if (path === undefined && name) {
        return { path: null, name, cells };
      }

      if (path === undefined || !root) {
        return yield* new Protocol.Problems.InvalidRequestProblem({
          detail: root
            ? "Provide a notebook path or name."
            : "Provide a name for an in-memory SQL notebook.",
        });
      }

      const full = yield* Effect.tryPromise({
        try: () => Files.target(root, path),
        catch: (cause) =>
          new Protocol.Problems.InvalidRequestProblem({ detail: String(cause) }),
      });

      const relative = Path.relative(root, full);

      yield* Effect.tryPromise({
        try: () =>
          Files.create(
            root,
            relative,
            DocumentFile.encode(Scratch.signature, { cells }),
          ),
        catch: (cause) =>
          cause instanceof Error && "code" in cause && cause.code === "EEXIST"
            ? new Protocol.Problems.ConflictProblem({
                detail: "Notebook path already exists: " + path,
              })
            : new Protocol.Problems.InternalProblem({ detail: String(cause) }),
      }).pipe(
        Effect.map((file) => ledger.own(relative, file)),
        changes.withPermits(1),
      );

      return { path: relative, name: name ?? Path.basename(path), cells };
    }),
    delete: ({ id, path }) =>
      Effect.tryPromise({
        try: async () => {
          if (root) {
            await ledger.delete(root, id, host.record(id) === undefined ? null : path);
          }
        },
        catch: (cause) =>
          new Protocol.Problems.InternalProblem({ detail: String(cause) }),
      }).pipe(changes.withPermits(1)),
  };

  yield* host.addProject(project, projectOptions);

  const register = Effect.fnUntraced(function* (
    path: string,
    engine: Dialect,
    {
      access,
      name,
      copy,
    }: {
      access: boolean;
      name: string;
      copy?: {
        doc: Document.State;
        from: (target: string) => Effect.Effect<void, Backend.BackendError>;
      };
    },
  ) {
    const lifetime = yield* Scope.fork(owner);

    return yield* Effect.gen(function* () {
      let actual = path;

      if (copy) {
        const dir = yield* Effect.acquireRelease(
          attempt(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-"))),
          (d) => Effect.promise(() => Fs.rm(d, { recursive: true, force: true })),
        );

        actual = Path.join(dir, Path.basename(path));
        yield* copy.from(actual);
      }

      const db = yield* open(engine, actual, access);
      const original = seed(db.catalog, options.cellFormat);

      const store = copy
        ? {
            cells: [...copy.doc.cells.values()].map(Document.cellInput),
            appConfig: copy.doc.appConfig,
            save: undefined,
          }
        : yield* Sidecar.open(actual + ".mori.json", original.cells);

      return yield* host.registerNotebook({
        projectId,
        name,
        path: root && !copy ? Path.relative(root, path) : null,
        saved: !copy,
        cells: store.cells,
        appConfig: store.appConfig,
        fingerprint: (code) => fingerprint(code, engine),
        backend: Effect.fnUntraced(function* (ctx) {
          yield* Effect.addFinalizer(() => Scope.close(lifetime, Exit.void));

          return yield* backend(db, access, store.save)(ctx);
        }),
      });
    }).pipe(
      Scope.provide(lifetime),
      Effect.onError(() => Scope.close(lifetime, Exit.void)),
    );
  });

  const registered = new Set<string>();

  const load = Effect.fnUntraced(function* (file: string, discovered: boolean) {
    const path = yield* attempt(() => Fs.realpath(file));

    if (registered.has(path)) {
      return;
    }
    const kind = yield* attempt(() => fileKind(path));

    if (kind === "scratch" && root) {
      const relative = Path.relative(root, path);
      const found = yield* attempt(async () => {
        const read = await Files.read(root, relative);

        if (read === null) {
          throw new Error(relative + ": the file is gone");
        }

        return read;
      });
      const doc = yield* attempt(async () =>
        DocumentFile.decode(Scratch.signature, found.text),
      );

      yield* host.registerNotebook({
        projectId,
        name: Path.basename(path),
        path: relative,
        saved: true,
        ...doc,
        fingerprint: projectOptions.fingerprint,
        backend: scratchBackend,
      });
      ledger.own(relative, found.file);
    } else if (kind === "sqlite" || kind === "duckdb") {
      yield* register(path, kind, {
        access: options.readWrite === true,
        name: Path.basename(path),
      });
    } else if (!discovered) {
      return yield* new Protocol.Problems.InvalidRequestProblem({
        detail: "Unrecognized SQL workspace: " + file,
      });
    }
    registered.add(path);
  });

  for (const path of options.files ?? []) {
    yield* load(path, false);
  }

  if (root) {
    const errors: Array<string> = [];
    const entries = yield* attempt(() => Fs.readdir(root, { withFileTypes: true }));

    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || entry.name.endsWith(".mori.json")) {
        continue;
      }
      const result = yield* load(Path.join(root, entry.name), true).pipe(Effect.result);

      if (result._tag === "Failure") {
        errors.push(entry.name + ": " + result.failure.message);
      }
    }

    if (errors.length) {
      yield* host.addProject(
        { ...project, status: "partial", message: errors.join("\n") },
        projectOptions,
      );
    }
  }

  const forkDatabase = Effect.fnUntraced(function* (notebookId: string) {
    const source = yield* host.notebook(notebookId);

    const record = host.record(notebookId),
      control = controls.get(notebookId);

    if (!record || !control) {
      return yield* new Protocol.Problems.NotFoundProblem({
        detail: "No SQL notebook " + notebookId,
      });
    }
    const doc = yield* source.document;
    const name = record.name + " (fork)";

    return yield* register("fork." + control.engine, control.engine, {
      access: true,
      name,
      copy: {
        doc,
        from: control.copy,
      },
    });
  });

  const checkExternalChanges = Effect.fnUntraced(function* (notebookId?: string) {
    if (notebookId !== undefined) {
      const control = controls.get(notebookId);

      if (!control) {
        return yield* new Protocol.Problems.NotFoundProblem({
          detail: "No SQL notebook " + notebookId,
        });
      }
      yield* control.check();
    } else {
      for (const c of controls.values()) {
        yield* c.check();
      }
    }
  });

  return { host, projectId, forkDatabase, checkExternalChanges };
});

/** Scoped SQL workspace service, including database forking and manual freshness checks. */
export class SqlHost extends Context.Service<
  SqlHost,
  Effect.Success<ReturnType<typeof createSqlHost>>
>()("@mori/sql/SqlHost") {}

/** Provides a core host suitable for Http.toWebHandler. */
export const sqlHostLayer = (options: Options = {}) =>
  Layer.effect(Host.Service, SqlHost.pipe(Effect.map((sql) => sql.host))).pipe(
    Layer.provideMerge(Layer.effect(SqlHost, createSqlHost(options))),
  );
