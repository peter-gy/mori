/** Reads a live catalog relation or a retained notebook result. @module */
import { Command, Query } from "effect/ui";
import * as Relations from "@mori/protocol/Relations";
import * as InlineRelation from "@mori/relations/Inline";
import { Effect, Layer, Schema, Stream } from "effect";
import * as Clients from "./Clients.ts";
import * as Gateway from "./Gateway.ts";
import { Target } from "./Notebook.ts";
import type * as Snapshot from "./Snapshot.ts";

const Source = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("host"),
    execution: Schema.String,
    revision: Schema.String,
    /** What the notebook writes this table as. */
    exports: Schema.Array(Relations.ExportFormat),
  }),
  Schema.Struct({
    kind: Schema.Literal("catalog"),
    reference: Schema.String,
    revision: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("inline"),
    media: Schema.Struct({ mimetype: Schema.String, data: Schema.String }),
  }),
]);

/** The grid's schema and read address. A live catalog relation starts with an unknown row count. */
export const Data = Schema.Struct({
  ...Relations.Descriptor.fields,
  rows: Schema.NullOr(Relations.Descriptor.fields.rows),
  source: Source,
});
export type Data = typeof Data.Type;

/**
 * Prefer the retained relation when the notebook advertises queries for it. It exports
 * as what the table's descriptor lists when the notebook advertises exports.
 */
export function source(
  media: Snapshot.Media | null,
  operations: ReadonlyArray<string>,
): Data | null {
  if (media === null) {
    return null;
  }
  const relation = media.relation;
  if (relation && operations.includes("mori.relation.query")) {
    return {
      revision: relation.revision,
      columns: relation.columns,
      rows: relation.rows,
      ...(relation.truncated && { truncated: relation.truncated }),
      ...(relation.since_run && { since_run: relation.since_run }),
      source: {
        kind: "host",
        execution: relation.execution_id,
        revision: relation.revision,
        exports: operations.includes("mori.relation.export")
          ? (relation.export ?? [])
          : [],
      },
    };
  }
  const inline = InlineRelation.decode(media);
  return inline === null
    ? null
    : {
        revision: inline.revision,
        columns: inline.columns,
        rows: inline.rows,
        source: { kind: "inline", media },
      };
}

/** A failed page, profile, or export. */
export class Unavailable extends Schema.TaggedError<Unavailable>()(
  "@mori/view/RelationUnavailable",
  {
    message: Schema.String,
    stale: Schema.optionalKey(Schema.Boolean),
  },
) {}

function failure(cause: unknown) {
  if (Schema.is(Unavailable)(cause)) {
    return cause;
  }
  if (typeof cause === "object" && cause !== null) {
    if ("status" in cause && cause.status === 412) {
      return new Unavailable({
        message: "The table changed. Refresh the database schema or rerun the cell.",
        stale: true,
      });
    }
    if ("detail" in cause && typeof cause.detail === "string" && cause.detail.length) {
      return new Unavailable({ message: cause.detail });
    }
  }
  return new Unavailable({
    message: cause instanceof Error ? cause.message : "Could not read the table.",
  });
}

const Address = Schema.Struct({ target: Target, source: Source });
const ReadArgs = Schema.Struct({
  ...Address.fields,
  query: Relations.Query,
  attempt: Schema.optionalKey(Schema.Number),
  /** Changes when rows may differ under the same source, so the read runs again. */
  revision: Schema.optionalKey(Schema.String),
});
type ReadArgs = typeof ReadArgs.Type;
type Address = typeof Address.Type;

/** A page request describes the columns, order, and filter used for export as well as display. */
export const PageQuery = Relations.Query.members[0];
export type PageQuery = typeof PageQuery.Type;

/**
 * A host table's page as JSON, in the parameters `data_query` (`table`) takes: the execution
 * and revision it reads, and the search, filters, sort and columns it applies.
 *
 * A table writes it to its root as `data-relation-query`, from which the web app
 * reports the tables a person sees.
 */
export const Shown = Schema.fromJsonString(
  Schema.Struct({
    execution_id: Schema.String,
    revision: Schema.String,
    query: PageQuery,
  }),
);
export type Shown = typeof Shown.Type;

function read(
  gateway: Gateway.Interface,
  { source: address, target, query }: ReadArgs,
) {
  if (address.kind === "inline") {
    return Effect.try({
      try: () => {
        const inline = InlineRelation.decode(address.media);
        if (inline === null) {
          throw new Error("The inline table is unavailable.");
        }
        return inline.query(query);
      },
      catch: failure,
    });
  }
  const notebook = Clients.of(gateway, target.host).notebook(target.notebook);
  return (
    address.kind === "catalog"
      ? notebook.querySqlCatalog({
          reference: address.reference,
          revision: address.revision,
          query,
        })
      : notebook.queryRelation(address.execution, address.revision, query)
  ).pipe(Effect.mapError(failure));
}

const badPage = () =>
  new Unavailable({ message: "The host returned an inconsistent result page." });

function batch(
  gateway: Gateway.Interface,
  address: Address,
  query: PageQuery,
): Effect.Effect<Relations.Page, Unavailable> {
  return read(gateway, { ...address, query }).pipe(
    Effect.flatMap((page) => {
      if (
        page.kind === "page" &&
        query.encoding === "json" &&
        page.encoding === undefined
      ) {
        return Effect.fail(
          new Unavailable({
            message: "Typed JSON export requires a host that provides JSON rows.",
          }),
        );
      }
      if (
        page.kind !== "page" ||
        page.offset !== query.offset ||
        page.encoding !== query.encoding ||
        page.rows.length > query.limit ||
        page.rows.length > Math.max(0, page.total - page.offset) ||
        (page.rows.length === 0 && page.offset < page.total) ||
        (query.columns && page.rows.some((row) => row.length !== query.columns?.length))
      ) {
        return Effect.fail(badPage());
      }
      return Effect.succeed(page);
    }),
  );
}

function readWindow(gateway: Gateway.Interface, address: Address, query: PageQuery) {
  return Effect.gen(function* () {
    const first = yield* batch(gateway, address, query);
    const length = Math.min(query.limit, first.total - query.offset);
    if (first.rows.length >= length) {
      return first;
    }
    const rows = [...first.rows];
    while (rows.length < length) {
      const page = yield* batch(gateway, address, {
        ...query,
        offset: query.offset + rows.length,
        limit: Math.min(first.rows.length, length - rows.length),
      });
      if (page.total !== first.total) {
        return yield* badPage();
      }
      rows.push(...page.rows);
    }
    return { ...first, rows };
  });
}

/** Reads a page or a profile for the specific source and selection in its arguments. */
export class Read extends Query.StreamService<Read>()("@mori/view/Table/Read", {
  args: ReadArgs,
  success: Relations.Result,
  error: Unavailable,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return (args) =>
        Stream.fromEffect<Relations.Result, Unavailable, never>(
          args.query.kind === "page"
            ? readWindow(gateway, args, args.query)
            : read(gateway, args).pipe(
                Effect.flatMap((profile) =>
                  profile.kind === "profile" &&
                  args.query.kind === "profile" &&
                  profile.column === args.query.column
                    ? Effect.succeed(profile)
                    : Effect.fail(
                        new Unavailable({
                          message: "The host returned an inconsistent column summary.",
                        }),
                      ),
                ),
              ),
        ).pipe(Stream.concat(Stream.never));
    }),
  );
}

/** Export formats for the current filter, projection, and sort. */
export const ExportFormat = Schema.Literals(["csv", "tsv", "json", "parquet"]);
export type ExportFormat = typeof ExportFormat.Type;

function quote(value: string | null, separator: string) {
  if (value === null) {
    return "";
  }
  return value === "" || value.includes(separator) || /["\r\n]/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"'
    : value;
}

function delimitedRow(row: ReadonlyArray<string | null>, separator: string) {
  return row.map((cell) => quote(cell, separator)).join(separator);
}

type FileOutput = {
  write(chunk: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
};

interface SavePicker {
  (options: {
    suggestedName: string;
  }): Promise<{ createWritable(): Promise<FileOutput> }>;
}

function pickFile(filename: string) {
  const browser = globalThis as typeof globalThis & { showSaveFilePicker?: SavePicker };
  if (!browser.showSaveFilePicker || !browser.navigator?.userActivation?.isActive) {
    return Effect.succeed(undefined);
  }
  const picker = browser.showSaveFilePicker;
  return Effect.tryPromise({
    try: () => picker.call(browser, { suggestedName: filename }),
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) => {
      if (error instanceof DOMException && error.name === "SecurityError") {
        return Effect.succeed(undefined);
      }
      return Effect.fail(
        error instanceof DOMException && error.name === "AbortError"
          ? new Unavailable({ message: "Export cancelled." })
          : failure(error),
      );
    }),
  );
}

const downloadLimit = 64 * 1024 * 1024;
const downloadTooLarge = () =>
  new Unavailable({
    message:
      "The export exceeds the 64 MiB browser download limit. Filter the rows or use a browser with a save picker.",
  });

const outputSink = Effect.fnUntraced(function* (filename: string, type: string) {
  const handle = yield* pickFile(filename);
  let committed = false;
  const file = handle
    ? yield* Effect.acquireRelease(
        Effect.tryPromise({ try: () => handle.createWritable(), catch: failure }),
        (output) =>
          committed
            ? Effect.void
            : Effect.promise(() => output.abort().catch(() => undefined)),
      )
    : undefined;
  const chunks: Array<BlobPart> = [];
  const encoder = new TextEncoder();
  let size = 0;
  let buffer: Uint8Array<ArrayBuffer> | undefined;
  let bufferedBytes = 0;

  return {
    buffered: file === undefined,
    write(chunk: string | Uint8Array<ArrayBuffer>) {
      if (file) {
        return file.write(chunk);
      }
      const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk;
      size += bytes.byteLength;
      if (size > downloadLimit) {
        throw downloadTooLarge();
      }
      // Pack small pages together to bound the number of retained chunks.
      for (let offset = 0; offset < bytes.length;) {
        buffer ??= new Uint8Array(64 * 1024);
        const length = Math.min(buffer.length - bufferedBytes, bytes.length - offset);
        buffer.set(bytes.subarray(offset, offset + length), bufferedBytes);
        bufferedBytes += length;
        offset += length;
        if (bufferedBytes === buffer.length) {
          chunks.push(buffer);
          buffer = undefined;
          bufferedBytes = 0;
        }
      }
    },
    finish: file
      ? Effect.tryPromise({
          try: async () => {
            await file.close();
            committed = true;
            return null;
          },
          catch: failure,
        }).pipe(Effect.uninterruptible)
      : Effect.try({
          try: () => {
            if (buffer) {
              chunks.push(buffer.subarray(0, bufferedBytes));
            }
            return new File(chunks, filename, { type });
          },
          catch: failure,
        }),
  };
});

/** Why the host did not export a table. */
const refusal = (response: Response) =>
  Effect.gen(function* () {
    const problem: unknown = yield* Effect.promise(() =>
      response.json().catch(() => undefined),
    );
    const detail =
      typeof problem === "object" && problem !== null && "detail" in problem
        ? problem.detail
        : `The export returned HTTP ${response.status}.`;

    return yield* failure({ status: response.status, detail });
  });

const deliverParquet = Effect.fnUntraced(function* (
  gateway: Gateway.Interface,
  { target, source }: Address,
  selection: Relations.ExportSelection,
  filename: string,
) {
  if (source.kind !== "host" || !source.exports.includes("parquet")) {
    return yield* new Unavailable({
      message: "This table cannot be exported as Parquet.",
    });
  }

  const sink = yield* outputSink(filename, Relations.exportMediaTypes.parquet);
  const response = yield* Clients.of(gateway, target.host)
    .notebook(target.notebook)
    .exportRelation(source.execution, source.revision, "parquet", selection)
    .pipe(Effect.mapError(failure));
  if (response.status !== 200) {
    return yield* refusal(response);
  }

  const size = Number(response.headers.get("content-length"));
  if (
    !response.body ||
    response.headers.get("content-type") !== Relations.exportMediaTypes.parquet ||
    !Number.isSafeInteger(size) ||
    size < 12
  ) {
    yield* Effect.promise(
      () => response.body?.cancel().catch(() => undefined) ?? Promise.resolve(),
    );
    return yield* new Unavailable({
      message: "The host returned an invalid Parquet download.",
    });
  }

  if (sink.buffered && size > downloadLimit) {
    yield* Effect.promise(
      () => response.body?.cancel().catch(() => undefined) ?? Promise.resolve(),
    );
    return yield* downloadTooLarge();
  }

  const body = response.body;
  let received = 0;
  yield* Effect.tryPromise({
    try: (signal) =>
      body.pipeTo(
        new WritableStream({
          write(chunk) {
            received += chunk.byteLength;
            if (received > size) {
              throw new Error("The Parquet download exceeded its declared size.");
            }
            return sink.write(chunk);
          },
        }),
        { signal },
      ),
    catch: failure,
  });
  if (received !== size) {
    return yield* new Unavailable({
      message: "The Parquet download ended before the file was complete.",
    });
  }

  return yield* sink.finish;
});

/** Exports the selected rows and returns the download file, or null after saving it. */
export class Deliver extends Command.Service<Deliver>()("@mori/view/Table/Deliver", {
  args: {
    ...Address.fields,
    columns: Schema.Array(Relations.Column),
    query: PageQuery,
    label: Schema.String,
    format: ExportFormat,
  },
  success: Schema.NullOr(Schema.File),
  error: Unavailable,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ target, source, columns, query, label, format }) =>
        Effect.scoped(
          Effect.gen(function* () {
            if (source.kind === "catalog") {
              return yield* new Unavailable({
                message: "Run a query cell to export a catalog relation.",
              });
            }
            const filename =
              (label.replaceAll(/[^\p{L}\p{N}_.-]+/gu, "-").slice(0, 80) || "result") +
              "." +
              format;
            const {
              kind,
              offset: _offset,
              limit: _limit,
              encoding: _encoding,
              ...selection
            } = query;
            if (format === "parquet") {
              return yield* deliverParquet(
                gateway,
                { target, source },
                selection,
                filename,
              );
            }
            const fields = (query.columns ?? columns.map((_, i) => i)).map(
              (i) => columns[i],
            );
            const names = fields.map(({ name }) => name);
            const separator = format === "tsv" ? "\t" : ",";
            const mime =
              format === "json"
                ? "application/json"
                : format === "tsv"
                  ? "text/tab-separated-values"
                  : "text/csv";
            const sink = yield* outputSink(filename, mime + ";charset=utf-8");
            const write = (part: string) =>
              Effect.tryPromise({
                try: () => Promise.resolve(sink.write(part)),
                catch: failure,
              });

            yield* write(
              format === "json"
                ? '{"columns":' + JSON.stringify(fields) + ',"rows":['
                : delimitedRow(names, separator) + "\r\n",
            );
            let offset = 0;
            let limit = 256;
            let total: number | undefined;
            do {
              const page = yield* batch(
                gateway,
                { target, source },
                {
                  kind,
                  ...selection,
                  offset,
                  limit,
                  ...(format === "json" && { encoding: "json" as const }),
                },
              );
              if (
                (total !== undefined && page.total !== total) ||
                (!query.columns && page.rows.some((row) => row.length !== names.length))
              ) {
                return yield* badPage();
              }
              total = page.total;
              if (page.rows.length === 0) {
                break;
              }
              limit = Math.min(limit, page.rows.length);
              if (format === "json") {
                const tokens = yield* Effect.try({
                  try: () =>
                    page.rows
                      .map(
                        (row) =>
                          "[" +
                          row
                            .map((token) => {
                              if (token === null) {
                                return "null";
                              }
                              JSON.parse(token);
                              return token;
                            })
                            .join(",") +
                          "]",
                      )
                      .join(","),
                  catch: badPage,
                });
                yield* write((offset === 0 ? "" : ",") + tokens);
              } else {
                yield* write(
                  page.rows
                    .map((row) => delimitedRow(row, separator) + "\r\n")
                    .join(""),
                );
              }
              offset += page.rows.length;
            } while (offset < total);

            if (format === "json") {
              yield* write("]}");
            }
            return yield* sink.finish;
          }),
        );
    }),
  );
}

/** Copies the selected value or the selected visible rows as TSV with a header. */
export class Copy extends Command.Service<Copy>()("@mori/view/Table/Copy", {
  args: { value: Schema.String },
  success: Schema.Void,
  error: Unavailable,
}) {
  static readonly layer = this.toLayer(({ value }) =>
    Effect.tryPromise({
      try: () => navigator.clipboard.writeText(value),
      catch: failure,
    }),
  );
}

/** Serializes selected rows in projection order with a TSV header. */
export function selectedRows(
  names: ReadonlyArray<string>,
  rows: Relations.Page["rows"],
) {
  return [
    delimitedRow(names, "\t"),
    ...rows.map((row) => delimitedRow(row, "\t")),
  ].join("\r\n");
}

/** The SQL of the current selection, for a table that exports as `sql`. */
export class SelectionSql extends Query.Service<SelectionSql>()(
  "@mori/view/Table/SelectionSql",
  {
    args: {
      target: Target,
      execution: Schema.String,
      revision: Schema.String,
      selection: Relations.ExportSelection,
    },
    success: Schema.String,
    error: Unavailable,
    staleTime: 0,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ target, execution, revision, selection }) =>
        Clients.of(gateway, target.host)
          .notebook(target.notebook)
          .exportRelation(execution, revision, "sql", selection)
          .pipe(
            Effect.mapError(failure),
            Effect.flatMap((response) =>
              response.status === 200
                ? Effect.tryPromise({ try: () => response.text(), catch: failure })
                : refusal(response),
            ),
          );
    }),
  );
}

/** Services used by the shared relation viewer. */
export const layer = Layer.mergeAll(
  Read.layer,
  Deliver.layer,
  Copy.layer,
  SelectionSql.layer,
);
