/** Registers SQL databases as reactive notebooks in a core host. @module */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as DocumentFile from "@mori/core/DocumentFile";
import * as Files from "@mori/core/Files";
import * as FileStore from "@mori/core/FileStore";
import * as Host from "@mori/core/Host";
import * as Ids from "@mori/core/Ids";
import * as Engine from "@mori/core/Engine";
import { engine } from "./index.ts";
import * as Protocol from "@mori/core/Protocol";
import type * as Sql from "@mori/protocol/Sql";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Predicate,
  Scope,
  Semaphore,
} from "effect";
import * as DuckDb from "./DuckDbBackend.ts";
import * as Features from "./Features.ts";
import * as Sqlite from "./SqliteBackend.ts";
import { fingerprint, formatMarkdownCell, formatSqlCell, syntax } from "./SqlCell.ts";
import { markdownLiteral, reference } from "./Render.ts";
import { fileIdentity, sameFile } from "./internal/attachment.ts";
import type { Attachment } from "./internal/attachment.ts";
import { quote } from "@mori/sql-language/Lexer";
import { attempt } from "./internal/driver.ts";
import type { Driver } from "./internal/driver.ts";
import type { Options as RuntimeOptions } from "./internal/session.ts";
import { makeRuntime, seed } from "./internal/runtime.ts";
import * as DataFile from "./internal/dataFile.ts";
import * as Scratch from "./internal/scratch.ts";
import * as Sidecar from "./internal/sidecar.ts";
import type { Dialect } from "@mori/sql-language/Lexer";

/** Paths and execution settings for a SQL host. */
export interface Options extends RuntimeOptions {
  /** Local database and tabular files to register. */
  files?: ReadonlyArray<string>;
  /** Discovers databases and tabular files directly inside this directory. */
  directory?: string;
  /** Engine for new scratch notebooks, each with its own database. Defaults to DuckDB. */
  scratchEngine?: Dialect | undefined;
  /** Engine that serves tabular files. Defaults to the scratch engine. */
  dataEngine?: Dialect | undefined;
  /** Accepts browser uploads into the project's directory. Defaults to false. */
  allowImport?: boolean | undefined;
}

/** Operations available through the core HTTP service. */
const operations = [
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
  "runtime.execute",
  "mori.sql.catalog",
  "mori.sql.preview",
  "mori.sql.catalog.query",
  "mori.sql.selection",
  "runtime.interrupt",
  "runtime.cancel",
  "mori.value.read",
  "mori.relation.query",
  "mori.relation.export",
  "mori.output.read",
] as const;
const sqlOperations = ["mori.sql.sources", "mori.sql.join"];
const importOperations = ["mori.files.import", "mori.files.formats"];

/** The operations a host built with `options` offers. */
export const operationsOf = ({ allowImport }: Pick<Options, "allowImport">) => [
  ...operations,
  ...sqlOperations,
  ...(allowImport === true ? importOperations : []),
];

const supported = /\.(sqlite3?|db|duckdb)$/i;
const uploads = ".mori-imports";
const indexedDirectory = (name: string) =>
  name !== "node_modules" && !name.startsWith(".");

const codeOf = (cause: unknown) =>
  Predicate.hasProperty(cause, "code") ? cause.code : undefined;
const storageError = () =>
  new Protocol.Problems.InternalProblem({
    detail: "Could not store the file in the SQL project.",
  });
const writeUpload = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error }).pipe(
    // The client learns that the upload was not stored, and the log says why.
    Effect.tapError((error) =>
      Effect.logWarning("mori.sql.upload_failed", Cause.fail(error)),
    ),
    Effect.mapError(() => storageError()),
  );

async function uploadDirectory(root: string, create: boolean) {
  const path = Path.join(root, uploads);
  if (create) {
    await Fs.mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
      if (codeOf(error) !== "EEXIST") {
        throw error;
      }
    });
  }
  const stat = await Fs.lstat(path).catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") {
      return null;
    }
    throw error;
  });
  if (stat !== null && !stat.isDirectory()) {
    throw new Error("The project's import directory must be a directory");
  }
  return stat === null ? null : path;
}

/** The data files and databases a project imports. */
const importFormats = [
  { extension: ".csv", label: "CSV" },
  { extension: ".tsv", label: "TSV" },
  { extension: ".json", label: "JSON" },
  { extension: ".ndjson", label: "NDJSON" },
  { extension: ".jsonl", label: "JSON Lines" },
  { extension: ".parquet", label: "Parquet" },
  { extension: ".duckdb", label: "DuckDB" },
  { extension: ".sqlite", label: "SQLite" },
  { extension: ".sqlite3", label: "SQLite" },
  { extension: ".db", label: "SQLite" },
];

const uploadName = (name: string) =>
  Buffer.byteLength(name) <= 200 &&
  !name.startsWith(".") &&
  !name.toLowerCase().endsWith(".mori.json") &&
  name.trim() === name &&
  !Array.from(name).some(
    (char) =>
      char.charCodeAt(0) < 32 ||
      char.charCodeAt(0) === 127 ||
      String.raw`/\:*?"<>|`.includes(char),
  ) &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name) &&
  (supported.test(name) || DataFile.format(name) !== undefined);

async function publishUpload(source: string, path: string) {
  for (const suffix of [".mori.json", ".wal", "-wal", "-shm", "-journal"]) {
    const existing = await Fs.lstat(path + suffix).catch((error: unknown) => {
      if (codeOf(error) === "ENOENT") {
        return null;
      }
      throw error;
    });
    if (existing !== null) {
      throw Object.assign(new Error("A companion file already exists"), {
        code: "EEXIST",
      });
    }
  }
  await Fs.link(source, path);
}

const open = (
  engine: Dialect,
  path: string,
  readWrite: boolean,
  attachments?: ReadonlyArray<Attachment>,
) =>
  engine === "sqlite"
    ? Sqlite.open(path, readWrite, attachments)
    : DuckDb.open(path, readWrite, attachments);

async function fileKind(path: string, scratchOnly = false) {
  const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = Fs.constants;
  const file = await Fs.open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);

  try {
    if (!(await file.stat()).isFile()) {
      throw new Error("Expected a regular data file");
    }
    const header = Buffer.alloc(32);
    const { bytesRead } = await file.read(header, 0, header.length, 0);

    if (DocumentFile.isSigned(Scratch.signature, header.toString("utf8"))) {
      return "scratch";
    }

    if (scratchOnly) {
      return undefined;
    }

    if (header.subarray(0, 16).toString("latin1") === "SQLite format 3\0") {
      return "sqlite";
    }

    if (header.subarray(8, 12).toString("latin1") === "DUCK") {
      return "duckdb";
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
export const make = Effect.fnUntraced(function* (options: Options = {}) {
  const owner = yield* Scope.Scope;
  const { directory } = options;
  const root = directory ? yield* attempt(() => Fs.realpath(directory)) : null;
  const importRoot = options.allowImport === true ? root : null;
  if (options.allowImport === true && importRoot === null) {
    return yield* new Protocol.Problems.InvalidRequestProblem({
      detail: "File import requires a SQL project directory.",
    });
  }
  const projectOperations = [
    ...sqlOperations,
    "notebook.create",
    ...(importRoot === null ? [] : importOperations),
  ];
  const host = yield* Host.make({
    features: [Features.sql, Features.files],
    guides: [Engine.hostGuide(engine) ?? []].flat(),
    operations: operationsOf(options),
  });
  const projectId = Protocol.Schemas.ProjectId.make("sql");

  const controls = new Map<
    string,
    {
      check: () => Effect.Effect<void, Backend.BackendError>;
      copy: ((path: string) => Effect.Effect<void, Backend.BackendError>) | undefined;
      engine: Dialect;
    }
  >();

  const sources = new Map<
    string,
    {
      record: Sql.Source;
      file: Omit<Attachment, "alias">;
    }
  >();

  const backend = (
    driver: Driver,
    access: boolean,
    save?: Backend.Backend["save"],
    joined = false,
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
        copy: joined ? undefined : runtime.copy,
        engine: driver.catalog.engine,
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          controls.delete(ctx.notebookId);
        }),
      );

      return { ...runtime.backend, syntax };
    });

  const scratch = options.scratchEngine ?? "duckdb";
  const dataEngine = options.dataEngine ?? scratch;
  const scratchName = scratch === "sqlite" ? "SQLite" : "DuckDB";
  const ephemeralOperations = operations.filter(
    (operation) => operation !== "notebook.create" && operation !== "notebook.save",
  );

  const project: Protocol.Project = {
    id: projectId,
    name: scratchName + " scratch documents",
    root,
    status: "indexed",
    message: null,
    operations: projectOperations,
  };

  const changes = yield* Semaphore.make(1);
  const cells = [
    {
      id: Protocol.Schemas.CellId.make("overview"),
      name: "overview",
      code: formatMarkdownCell("# " + scratchName + " scratch database"),
    },
  ];
  const store =
    root === null
      ? undefined
      : yield* FileStore.make({
          host,
          root,
          cells,
          format: {
            encode: (content) => DocumentFile.encode(Scratch.signature, content),
            decode: (text) => DocumentFile.decode(Scratch.signature, text),
          },
        });

  const scratchBackend: Backend.Make = Effect.fnUntraced(function* (ctx) {
    const db = yield* open(scratch, ":memory:", true);

    return yield* backend(db, true, store?.save(ctx.notebookId))(ctx);
  });

  const scratchPath = Effect.fnUntraced(function* (path: string) {
    if (root === null) {
      return yield* new Protocol.Problems.InvalidRequestProblem({
        detail: "Provide a name for an in-memory SQL document.",
      });
    }

    const full = yield* Effect.tryPromise({
      try: () => Files.target(root, path),
      catch: (cause) =>
        new Protocol.Problems.InvalidRequestProblem({ detail: String(cause) }),
    });
    const relative = Path.relative(root, full);

    if (relative === uploads || relative.startsWith(uploads + Path.sep)) {
      return yield* new Protocol.Problems.InvalidRequestProblem({
        detail: "The import directory is reserved for data files.",
      });
    }

    if (
      relative.endsWith(".mori.json") ||
      !relative.split(Path.sep).slice(0, -1).every(indexedDirectory)
    ) {
      return yield* new Protocol.Problems.InvalidRequestProblem({
        detail:
          "Choose a document path in an indexed directory outside document sidecars.",
      });
    }

    return relative;
  });

  const sourceOf = (id: string) =>
    host.record(id)?.project_id === projectId ? sources.get(id) : undefined;

  const joinSources = Effect.fnUntraced(
    function* (selection: Sql.Join, key: string) {
      const left = sourceOf(selection.left);
      const right = sourceOf(selection.right);
      if (!left || !right) {
        return yield* new Protocol.Problems.ForbiddenProblem({
          detail: "Choose data documents from this project's SQL sources.",
        });
      }
      if (sameFile(left.file.identity, right.file.identity)) {
        return yield* new Protocol.Problems.InvalidRequestProblem({
          detail: "Choose two different data files.",
        });
      }
      const engine = left.record.dialect;
      if (right.record.dialect !== engine) {
        return yield* new Protocol.Problems.InvalidRequestProblem({
          detail: "Choose two sources served by the same SQL engine.",
        });
      }
      const attachments = [
        { alias: "source_1", ...left.file },
        { alias: "source_2", ...right.file },
      ];
      const lifetime = yield* Scope.fork(owner);
      return yield* Effect.gen(function* () {
        const driver = yield* open(engine, ":memory:", true, attachments);
        const { relations } = yield* driver.inspect;
        const examples = attachments.map(({ alias }) =>
          relations.find(
            (relation) => (relation.database ?? relation.schema) === alias,
          ),
        );
        const [a, b] = examples;
        if (!a || !b) {
          return yield* new Protocol.Problems.InvalidRequestProblem({
            detail: "Each source needs a table or view for the join document.",
          });
        }
        const column = a.columns.find(
          ({ name, type }) =>
            name !== "" &&
            b.columns.some((field) => field.name === name && field.type === type),
        );
        const format = (relation: typeof a) => reference(relation).map(quote).join(".");
        const query = [
          "SELECT *",
          "FROM " + format(a) + " AS l",
          (column ? "JOIN " : "CROSS JOIN ") + format(b) + " AS r",
          ...(column ? ["  USING (" + quote(column.name) + ")"] : []),
          "LIMIT 100;",
        ].join("\n");
        const overview = [
          "# Join data",
          ...[left.record, right.record].map((source, i) => {
            const name = markdownLiteral(source.name);
            const mode = source.mode === "snapshot" ? "tabular snapshot" : "database";
            return (
              "- `" + attachments[i].alias + "` · " + name + " (read-only " + mode + ")"
            );
          }),
          "Open the Database pane to browse tables. Run the example and edit the join to match your data.",
        ].join("\n\n");
        const notebook = yield* host.registerNotebook({
          projectId,
          requestId: key,
          name: left.record.name + " + " + right.record.name,
          saved: false,
          operations: ephemeralOperations,
          fingerprint: (code) => fingerprint(code, engine),
          cells: [
            {
              id: Protocol.Schemas.CellId.make("overview"),
              name: "overview",
              code: formatMarkdownCell(overview),
            },
            {
              id: Protocol.Schemas.CellId.make("join"),
              name: "joined",
              code: formatSqlCell(query, "joined", options.cellFormat),
            },
          ],
          backend: Effect.fnUntraced(function* (ctx) {
            yield* Effect.addFinalizer(() => Scope.close(lifetime, Exit.void));
            return yield* backend(driver, true, undefined, true)(ctx);
          }),
        });
        const record = host.record(notebook.id);
        if (!record) {
          return yield* new Protocol.Problems.InternalProblem({
            detail: "Could not register the join document.",
          });
        }
        return record;
      }).pipe(
        Scope.provide(lifetime),
        Effect.onError(() => Scope.close(lifetime, Exit.void)),
        Effect.catchTag("@mori/core/BackendError", (error) =>
          Effect.fail(new Protocol.Problems.ConflictProblem({ detail: error.message })),
        ),
      );
    },
    Effect.uninterruptible,
    changes.withPermits(1),
  );

  const joins = Context.make(Features.SqlProject, {
    sources: Effect.sync(() =>
      [...sources.keys()].flatMap((id) => {
        const source = sourceOf(id);
        return source ? [source.record] : [];
      }),
    ),
    join: joinSources,
  });
  const projectOptions: Host.ProjectOptions = {
    services:
      importRoot === null
        ? joins
        : Context.add(joins, Features.FileImport, {
            formats: importFormats,
            import: (file) => importFile(importRoot, file),
          }),
    fingerprint: (code) => fingerprint(code, scratch),
    backend: scratchBackend,
    create: Effect.fnUntraced(function* ({ id, name, path }) {
      if (path === undefined && name) {
        return {
          path: null,
          name,
          cells,
          saved: false,
          operations: ephemeralOperations,
        };
      }
      if (path === undefined || store === undefined) {
        return yield* new Protocol.Problems.InvalidRequestProblem({
          detail: root
            ? "Provide a document path or name."
            : "Provide a name for an in-memory SQL document.",
        });
      }

      return yield* store.create({ id, path: yield* scratchPath(path), name });
    }),
    update: (notebook, { name, path }) =>
      Effect.gen(function* () {
        if (path === undefined) {
          return { path: notebook.path, name: name ?? notebook.name };
        }

        if (store === undefined || notebook.path === null) {
          return yield* new Protocol.Problems.ConflictProblem({
            detail: "This document has no file to move.",
          });
        }

        return yield* store.update(notebook, { path: yield* scratchPath(path), name });
      }),
    delete: store?.delete,
  };

  const register = Effect.fnUntraced(function* (
    path: string,
    engine: Dialect,
    {
      access,
      name,
      copy,
      format,
      requestId,
    }: {
      access: boolean;
      name: string;
      format?: ReturnType<typeof DataFile.format>;
      requestId?: string;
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
      } else if (format !== undefined) {
        const dir = yield* Effect.acquireRelease(
          attempt(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-data-"))),
          (d) => Effect.promise(() => Fs.rm(d, { recursive: true, force: true })),
        );
        actual = yield* attempt(() =>
          DataFile.materialize(path, format, dir, engine),
        ).pipe(Effect.uninterruptible);
      }

      const sourcePath = copy
        ? null
        : format
          ? yield* attempt(() => Fs.realpath(actual))
          : actual;
      const identity =
        sourcePath === null ? null : yield* attempt(() => fileIdentity(sourcePath));
      const driver = yield* open(engine, actual, access);
      const db = format ? { ...driver, catalog: { ...driver.catalog, path } } : driver;
      const original = seed(db.catalog, options.cellFormat);

      const documentStore = copy
        ? {
            cells: [...copy.doc.cells.values()].map(Document.cellInput),
            appConfig: copy.doc.appConfig,
            save: undefined,
          }
        : yield* Sidecar.open(path + ".mori.json", original.cells);

      const relative = root && !copy ? Path.relative(root, path) : null;

      const notebook = yield* host.registerNotebook({
        projectId,
        requestId,
        name,
        path:
          relative === ".." || relative?.startsWith(".." + Path.sep) ? null : relative,
        saved: !copy,
        operations: copy
          ? ephemeralOperations
          : operations.filter(
              (operation) =>
                operation !== "notebook.create" &&
                operation !== "notebook.update" &&
                operation !== "notebook.delete",
            ),
        cells: documentStore.cells,
        appConfig: documentStore.appConfig,
        fingerprint: (code) => fingerprint(code, engine),
        backend: Effect.fnUntraced(function* (ctx) {
          yield* Effect.addFinalizer(() => Scope.close(lifetime, Exit.void));

          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              sources.delete(ctx.notebookId);
            }),
          );
          return yield* backend(db, access, documentStore.save)(ctx);
        }),
      });
      const record = host.record(notebook.id);
      // A DuckDB instance that attaches the file never sees this notebook's commits.
      if (sourcePath && identity && record && !(engine === "duckdb" && access)) {
        sources.set(notebook.id, {
          record: {
            id: notebook.id,
            name,
            path: record.path,
            dialect: engine,
            mode: format ? "snapshot" : "database",
          },
          file: { path: sourcePath, identity },
        });
      }
      return notebook;
    }).pipe(
      Scope.provide(lifetime),
      Effect.onError(() => Scope.close(lifetime, Exit.void)),
    );
  });

  const importFile = Effect.fnUntraced(
    function* (root: string, file: Features.Upload) {
      if (!uploadName(file.filename)) {
        return yield* new Protocol.Problems.InvalidRequestProblem({
          detail: "Enter a filename with a supported data extension and no path.",
        });
      }
      const parent = yield* writeUpload(() => uploadDirectory(root, true));
      if (parent === null) {
        return yield* storageError();
      }
      const format = DataFile.format(file.filename);

      return yield* Effect.acquireUseRelease(
        writeUpload(() => Fs.mkdtemp(Path.join(parent, ".staging-"))),
        (stage) =>
          Effect.gen(function* () {
            const staged = Path.join(stage, file.filename);
            const identity = yield* writeUpload(async () => {
              const handle = await Fs.open(staged, "wx", 0o600);
              try {
                await handle.writeFile(file.bytes);
                await handle.sync();
                return await Files.identity(handle);
              } finally {
                await handle.close();
              }
            });

            let engine = dataEngine;
            if (format === undefined) {
              // A header nobody recognizes is the client's to correct, and a file the
              // disk could not read back is not.
              const kind = yield* writeUpload(() =>
                fileKind(staged).catch((error: unknown) => {
                  if (codeOf(error) !== undefined) {
                    throw error;
                  }
                  return undefined;
                }),
              );
              if (
                (kind !== "duckdb" && kind !== "sqlite") ||
                (/\.duckdb$/i.test(file.filename) && kind !== "duckdb") ||
                (/\.sqlite3?$/i.test(file.filename) && kind !== "sqlite")
              ) {
                return yield* new Protocol.Problems.InvalidRequestProblem({
                  detail: "The file's database header does not match its extension.",
                });
              }
              engine = kind;
            }

            const path = Path.join(parent, file.filename);
            yield* Effect.tryPromise({
              try: () => publishUpload(staged, path),
              catch: (cause) =>
                codeOf(cause) === "EEXIST"
                  ? new Protocol.Problems.ConflictProblem({
                      detail:
                        "A file named " +
                        file.filename +
                        " already exists in this project.",
                    })
                  : storageError(),
            });

            const notebook = yield* register(path, engine, {
              access: false,
              name: file.filename,
              format,
              requestId: file.key,
            }).pipe(
              Effect.onError(() =>
                writeUpload(() =>
                  Files.remove(root, Path.relative(root, path), { file: identity }),
                ).pipe(Effect.ignore),
              ),
              Effect.catchTag("@mori/core/BackendError", (error) =>
                Effect.fail(
                  new Protocol.Problems.InvalidRequestProblem({
                    detail: "Could not open " + file.filename + ": " + error.message,
                  }),
                ),
              ),
            );
            const record = host.record(notebook.id);
            if (record === undefined) {
              return yield* storageError();
            }
            return record;
          }),
        (stage) =>
          writeUpload(() => Fs.rm(stage, { recursive: true, force: true })).pipe(
            Effect.ignore,
          ),
      );
    },
    Effect.uninterruptible,
    changes.withPermits(1),
  );

  yield* host.addProject(project, projectOptions);

  const registered = new Set<string>();

  const load = Effect.fnUntraced(function* (
    file: string,
    discovered: boolean,
    fromImportDirectory: boolean = false,
    scratchOnly: boolean = false,
  ) {
    const path = yield* attempt(() => Fs.realpath(file));
    const uploaded =
      fromImportDirectory ||
      (root !== null && Path.dirname(path) === Path.join(root, uploads));

    if (registered.has(path)) {
      return;
    }
    const kind = yield* attempt(() => fileKind(path, scratchOnly));
    if (scratchOnly && kind !== "scratch") {
      return;
    }
    const format = DataFile.format(path);

    if (kind === "scratch" && root && store && !uploaded) {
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

      const id = Ids.notebook();

      store.own(id, { path: relative, ...found });
      yield* host.registerNotebook({
        projectId,
        id,
        name: Path.basename(path),
        path: relative,
        saved: true,
        ...doc,
        fingerprint: projectOptions.fingerprint,
        backend: scratchBackend,
      });
    } else if (format !== undefined && (kind === undefined || uploaded)) {
      yield* register(path, dataEngine, {
        access: false,
        name: Path.basename(path),
        format,
      });
    } else if (kind === "sqlite" || kind === "duckdb") {
      yield* register(path, kind, {
        access: options.readWrite === true && !uploaded,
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
    const scan = (
      directory: string,
      uploaded: boolean,
      nested = false,
    ): Effect.Effect<void, Backend.BackendError> =>
      Effect.gen(function* () {
        const entries = yield* attempt(() =>
          Fs.readdir(directory, { withFileTypes: true }),
        );
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
          const path = Path.join(directory, entry.name);

          if (Files.reserved(entry.name)) {
            continue;
          }
          if (entry.isDirectory() && !uploaded && indexedDirectory(entry.name)) {
            const scanned = yield* scan(path, false, true).pipe(Effect.result);
            if (scanned._tag === "Failure") {
              errors.push(path + ": " + scanned.failure.message);
            }
            continue;
          }
          if (
            !entry.isFile() ||
            entry.name.endsWith(".mori.json") ||
            (uploaded && !uploadName(entry.name))
          ) {
            continue;
          }
          const result = yield* load(path, true, uploaded, nested).pipe(Effect.result);

          if (result._tag === "Failure") {
            errors.push(path + ": " + result.failure.message);
          }
        }
      });
    yield* scan(root, false);
    const imported = yield* attempt(() => uploadDirectory(root, false)).pipe(
      Effect.result,
    );
    if (imported._tag === "Failure") {
      errors.push(imported.failure.message);
    } else if (imported.success !== null) {
      yield* scan(imported.success, true);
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
        detail: "No SQL document " + notebookId,
      });
    }
    if (!control.copy) {
      return yield* new Protocol.Problems.ConflictProblem({
        detail: "Open a new join document using the project sources.",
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
          detail: "No SQL document " + notebookId,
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
export class Service extends Context.Service<
  Service,
  Effect.Success<ReturnType<typeof make>>
>()("@mori/sql/Workspace") {}

/** Provides a core host suitable for Http.toWebHandler. */
export const layer = (options: Options = {}) =>
  Layer.effect(Host.Service, Service.pipe(Effect.map((sql) => sql.host))).pipe(
    Layer.provideMerge(Layer.effect(Service, make(options))),
  );
