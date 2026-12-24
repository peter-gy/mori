/**
 * The `mori.sql` and `mori.files` host API extensions that SQL hosts serve.
 *
 * {@link sql} serves catalog reads, draft previews, Selection SQL, and project joins.
 * {@link files} serves file import. Pass both to `Host.make` with `features`, offer
 * their operations, and give each notebook's backend a {@link SqlEngine} in its
 * `services` and each project its {@link SqlProject} and {@link FileImport}. A
 * notebook lists a `mori.sql.*` operation only when its engine implements it, so a
 * composite engine that forwards Selection SQL alone lists `mori.sql.selection`.
 *
 * @example
 * ```ts
 * import { Context } from "effect";
 * import * as Host from "@mori/core/Host";
 * import { Features } from "@mori/sql";
 *
 * const host = Host.make({
 *   operations: [...Host.operations, "mori.sql.selection"],
 *   features: [Features.sql],
 * });
 *
 * const backend = {
 *   ...engine,
 *   services: Context.make(Features.SqlEngine, { selection: compileSelection }),
 * };
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import type * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Feature from "@mori/core/Feature";
import * as Host from "@mori/core/Host";
import type * as Notebook from "@mori/core/Notebook";
import * as Protocol from "@mori/core/Protocol";
import { FilesApi, SqlApi } from "@mori/protocol";
import type * as Files from "@mori/protocol/Files";
import { maxUploadBytes } from "@mori/protocol/Files";
import * as Relations from "@mori/protocol/Relations";
import type * as Sql from "@mori/protocol/Sql";
import { Context, Effect, Layer, Option, Stream } from "effect";
import type { HttpServerRequest } from "effect/http";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

/** What a notebook's SQL engine offers the `mori.sql` extension. Each part it omits is unserved. */
export class SqlEngine extends Context.Service<
  SqlEngine,
  {
    /** Reads catalog metadata, including before a runtime starts. */
    readonly catalog?:
      | ((document: Document.State) => Effect.Effect<Sql.Catalog, Backend.BackendError>)
      | undefined;
    /** Reads a bounded page or a column profile from a named live relation. */
    readonly queryCatalog?:
      | ((
          request: Sql.CatalogQuery,
        ) => Effect.Effect<
          Relations.Result,
          | Backend.BackendError
          | Protocol.Problems.NotFoundProblem
          | Protocol.Problems.InvalidRequestProblem
          | Sql.StaleCatalogRelationProblem
        >)
      | undefined;
    /**
     * Evaluates an editor draft in a protected session without changing the notebook.
     * A draft reads each parameter as the document's parameter cell declares it.
     */
    readonly preview?:
      | ((
          document: Document.State,
          code: string,
        ) => Effect.Effect<
          Protocol.Media,
          Protocol.Problems.InvalidRequestProblem | Protocol.Problems.ConflictProblem
        >)
      | undefined;
    /**
     * Compiles a selection of an execution's retained table against its source, or
     * answers null when the table is gone.
     */
    readonly selection?:
      | ((
          document: Document.State,
          executionId: Protocol.ExecutionId,
          revision: string,
          selection: Relations.ExportSelection,
        ) => Effect.Effect<Sql.SelectionQuery | null, Backend.BackendError>)
      | undefined;
  }
>()("@mori/sql/SqlEngine") {}

/** What a SQL project offers for `mori.sql.sources` and `mori.sql.join`. */
export class SqlProject extends Context.Service<
  SqlProject,
  {
    /** The project's data notebooks that a join can attach. */
    readonly sources: Effect.Effect<ReadonlyArray<Sql.Source>>;
    /** Opens a notebook over two sources and answers its record. */
    readonly join: (
      selection: Sql.Join,
      key: string,
    ) => Effect.Effect<
      Protocol.NotebookRecord,
      | Host.StoreProblem
      | Protocol.Problems.ForbiddenProblem
      | Protocol.Problems.NotFoundProblem
    >;
  }
>()("@mori/sql/SqlProject") {}

/** A file a project has agreed to import. */
export interface Upload {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly key: string;
}

/** What a project offers for `mori.files.import` and `mori.files.formats`. */
export class FileImport extends Context.Service<
  FileImport,
  {
    /** The file types the project imports. */
    readonly formats: ReadonlyArray<Files.Format>;
    /** Imports a file and publishes its notebook. */
    readonly import: (
      upload: Upload,
    ) => Effect.Effect<
      Protocol.NotebookRecord,
      Host.StoreProblem | Protocol.Problems.NotFoundProblem
    >;
  }
>()("@mori/sql/FileImport") {}

const engine = (services: Context.Context<never>) =>
  Option.getOrUndefined(Context.getOption(services, SqlEngine));

const unsupported = (detail: string) =>
  new Protocol.Problems.UnsupportedOperationProblem({ detail });

const internal = (error: Backend.BackendError) =>
  new Protocol.Problems.InternalProblem({ detail: error.message });

/**
 * Compiles a selection of the table an execution displays at `revision` into SQL
 * through the notebook's {@link SqlEngine}, as `mori.sql.selection` does.
 */
export const selectionQuery = (
  notebook: Notebook.Interface,
  executionId: Protocol.ExecutionId,
  revision: string,
  selection: Relations.ExportSelection,
) =>
  notebook.relation(executionId, revision, (relation) =>
    Effect.gen(function* () {
      if (!Relations.admits(relation.columns.length, selection)) {
        return yield* new Protocol.Problems.InvalidRequestProblem({
          detail: "Expected a SQL selection with valid column ordinals",
        });
      }
      return yield* notebook.use(SqlEngine, (engine) =>
        Effect.gen(function* () {
          if (engine.selection === undefined) {
            return yield* unsupported(
              "This engine cannot generate SQL for retained tables",
            );
          }
          const document = yield* notebook.document;
          return yield* engine
            .selection(document, executionId, revision, selection)
            .pipe(Effect.mapError(internal));
        }),
      );
    }),
  );

/**
 * The `mori.sql` extension. A notebook serves each `mori.sql.*` notebook operation its
 * {@link SqlEngine} implements, and a project serves joins through its
 * {@link SqlProject}.
 */
export const sql = Feature.make(SqlApi, {
  handlers: Layer.mergeAll(
    HttpApiBuilder.group(SqlApi, "mori.sql.projects", (handlers) =>
      Effect.gen(function* () {
        const host = yield* Host.Service;

        return handlers
          .handle("sources", ({ params }) =>
            host
              .project(params.projectId, "mori.sql.sources", SqlProject)
              .pipe(Effect.flatMap((project) => project.sources)),
          )
          .handle("join", ({ params, payload, headers }) =>
            host.mutate(
              {
                operation: "mori.sql.join",
                notebookId: null,
                key: headers.idempotencyKey,
                payload: { projectId: params.projectId, selection: payload },
              },
              host
                .project(params.projectId, "mori.sql.join", SqlProject)
                .pipe(
                  Effect.flatMap((project) =>
                    project.join(payload, headers.idempotencyKey),
                  ),
                ),
              { stands: ({ id }) => Effect.sync(() => host.record(id) !== undefined) },
            ),
          );
      }),
    ),
    HttpApiBuilder.group(SqlApi, "mori.sql", (handlers) =>
      Effect.gen(function* () {
        const host = yield* Host.Service;

        return handlers
          .handle("catalog", ({ params }) =>
            Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
              notebook.use(SqlEngine, ({ catalog }) =>
                Effect.gen(function* () {
                  if (catalog === undefined) {
                    return yield* unsupported("The document has no SQL catalog");
                  }
                  const document = yield* notebook.document;
                  return yield* catalog(document).pipe(Effect.mapError(internal));
                }),
              ),
            ),
          )
          .handle("queryCatalog", ({ params, payload }) =>
            Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
              notebook.use(SqlEngine, ({ queryCatalog }) =>
                Effect.gen(function* () {
                  if (queryCatalog === undefined) {
                    return yield* unsupported(
                      "This engine cannot query live catalog relations",
                    );
                  }
                  return yield* queryCatalog(payload).pipe(
                    Effect.catchTag("@mori/core/BackendError", (error) =>
                      Effect.fail(internal(error)),
                    ),
                  );
                }),
              ),
            ),
          )
          .handle("preview", ({ params, payload }) =>
            Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
              notebook.use(SqlEngine, ({ preview }) =>
                Effect.gen(function* () {
                  if (preview === undefined) {
                    return yield* unsupported(
                      "This engine has no protected SQL draft preview",
                    );
                  }
                  const document = yield* notebook.document;
                  return yield* preview(document, payload.code);
                }),
              ),
            ).pipe(Effect.interruptible),
          )
          .handle("selection", ({ params, payload }) =>
            Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
              selectionQuery(
                notebook,
                params.executionId,
                payload.revision,
                payload.selection,
              ),
            ),
          );
      }),
    ),
  ),
  operations: {
    "mori.sql.catalog": (services) => engine(services)?.catalog !== undefined,
    "mori.sql.catalog.query": (services) =>
      engine(services)?.queryCatalog !== undefined,
    "mori.sql.preview": (services) => engine(services)?.preview !== undefined,
    "mori.sql.selection": (services) => engine(services)?.selection !== undefined,
  },
});

const tooLarge = () =>
  HttpServerResponse.text(
    JSON.stringify({
      type: "about:blank",
      title: "Payload Too Large",
      status: 413,
      detail: `The request body exceeds ${maxUploadBytes} bytes`,
    }),
    {
      status: 413,
      contentType: "application/problem+json",
      headers: { connection: "close" },
    },
  );

/** Reads an upload, or fails with `too-large` once it grows past the import limit. */
const readUpload = (request: HttpServerRequest.HttpServerRequest) =>
  Stream.runFoldEffect(
    request.stream.pipe(
      Stream.mapError(
        () =>
          new Protocol.Problems.InvalidRequestProblem({
            detail: "Could not read the upload",
          }),
      ),
    ),
    () => ({ size: 0, chunks: new Array<Uint8Array>() }),
    (upload, chunk) => {
      upload.size += chunk.byteLength;
      if (upload.size > maxUploadBytes) {
        return Effect.fail("too-large" as const);
      }
      upload.chunks.push(chunk);
      return Effect.succeed(upload);
    },
  );

/**
 * The `mori.files` extension. A project that offers a {@link FileImport} lists its
 * formats when it grants `mori.files.formats`, and imports uploads of up to 16 MiB when
 * it grants `mori.files.import`.
 *
 * The project's permission is checked before the body is read, and the upload's
 * digest is part of its idempotency fingerprint, so a retry with other bytes under
 * the same key is refused.
 */
export const files = Feature.make(FilesApi, {
  handlers: HttpApiBuilder.group(FilesApi, "mori.files.projects", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      const importer = (projectId: string, operation: string) =>
        host.project(projectId, operation, FileImport);

      return handlers
        .handle("formats", ({ params }) =>
          importer(params.projectId, "mori.files.formats").pipe(
            Effect.map((files) => ({
              formats: files.formats,
              max_bytes: maxUploadBytes,
            })),
          ),
        )
        .handleRaw("import", ({ params, query, headers, request }) =>
          Effect.gen(function* () {
            const files = yield* importer(params.projectId, "mori.files.import");

            if (
              request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
              "application/octet-stream"
            ) {
              return yield* new Protocol.Problems.InvalidRequestProblem({
                detail: "Send the file as application/octet-stream",
              });
            }
            if (Number(request.headers["content-length"]) > maxUploadBytes) {
              return tooLarge();
            }
            const upload = yield* readUpload(request).pipe(Effect.result);
            if (upload._tag === "Failure") {
              if (upload.failure === "too-large") {
                return tooLarge();
              }
              return yield* upload.failure;
            }
            const bytes = Buffer.concat(upload.success.chunks, upload.success.size);
            if (bytes.byteLength === 0) {
              return yield* new Protocol.Problems.InvalidRequestProblem({
                detail: `The file must contain between 1 and ${maxUploadBytes} bytes`,
              });
            }

            return yield* host.mutate(
              {
                operation: "mori.files.import",
                notebookId: null,
                key: headers.idempotencyKey,
                payload: {
                  projectId: params.projectId,
                  filename: query.filename,
                  digest: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
                },
              },
              files.import({
                filename: query.filename,
                bytes,
                key: headers.idempotencyKey,
              }),
              { stands: ({ id }) => Effect.sync(() => host.record(id) !== undefined) },
            );
          }),
        );
    }),
  ),
});
