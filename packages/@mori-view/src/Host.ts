/**
 * Reads the catalog of one host: its notebooks, their runtimes, and who is attached.
 *
 * {@link Notebooks} is a query keyed by the host's gateway id. Every component that
 * shows the same host shares one cache entry, refetched every few seconds while any
 * of them is mounted.
 *
 * @example
 * ```ts
 * import * as Host from "@mori/view/Host";
 *
 * const HostCard = Html.component({
 *   name: "HostCard",
 *   props: Schema.Struct({ host: Schema.String }),
 *   model: Schema.Struct({}),
 *   message: Schema.Never,
 *   queries: { catalog: { query: Host.Notebooks, args: ({ props }) => ({ host: props.host }) } },
 * });
 * ```
 *
 * @module
 */
import { Command, Query, UiSchema } from "effect/ui";
import { EventUnreadable, StreamRefused } from "@mori/clients/Client";
import type { Client, NotebookClient, Result as Reply } from "@mori/clients/Client";
import * as EditPlan from "@mori/clients/Edit";
import * as Session from "@mori/clients/Session";
import * as Files from "@mori/protocol/Files";
import { Schemas } from "@mori/protocol/Schemas";
import * as Sql from "@mori/protocol/Sql";
import { DateTime, Deferred, Effect, Option, Result, Schema, Semaphore } from "effect";
import * as Gateway from "./Gateway.ts";
import { Attachment, Runtime } from "./Presence.ts";
import * as Transient from "./Transient.ts";

/** A notebook as the host's catalog describes it. */
export const Notebook = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  path: Schema.NullOr(Schema.String),
  project: Schema.String,
  operations: Schema.Array(Schema.String),
  engines: Schema.Array(Schema.String),
  /** The runtime's status, or null while the notebook has none. */
  runtime: Schema.NullOr(Runtime),
  attachments: Schema.Array(Attachment),
  modifiedAt: Schema.NullOr(Schema.Number),
});
export type Notebook = typeof Notebook.Type;

/** A project, the unit a host indexes notebooks in. */
export const Project = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  root: Schema.NullOr(Schema.String),
  status: Schema.Literals(["indexing", "indexed", "partial"]),
  /** The operations the host grants for this project. */
  operations: Schema.Array(Schema.String),
});
export type Project = typeof Project.Type;

/** What a host's catalog says, with notebooks in name order. */
export const Catalog = Schema.Struct({
  phase: Schema.Literals(["snapshot", "replay", "live"]),
  connection: Schema.Literals(["connecting", "connected", "closed"]),
  operations: Schema.Array(Schema.String),
  projects: Schema.Array(Project),
  notebooks: Schema.Array(Notebook),
});
export type Catalog = typeof Catalog.Type;

/** Projects where this client may create a notebook. */
export const creatable = (catalog: Catalog): ReadonlyArray<Project> =>
  catalog.operations.includes("notebook.create")
    ? catalog.projects.filter((project) =>
        project.operations.includes("notebook.create"),
      )
    : [];

const importOperations = ["mori.files.import", "mori.files.formats"];

/** Rooted projects that accept data files from this client and list their file types. */
export const importable = (catalog: Catalog): ReadonlyArray<Project> =>
  importOperations.every((operation) => catalog.operations.includes(operation))
    ? catalog.projects.filter(
        (project) =>
          project.root !== null &&
          importOperations.every((operation) => project.operations.includes(operation)),
      )
    : [];

const CatalogTag = Query.Tag("@mori/view/Host/catalog");

/** The host did not send its catalog. */
export class Disconnected extends Schema.TaggedError<Disconnected>()(
  "@mori/view/CatalogDisconnected",
  {
    message: Schema.String,
  },
) {}

const millis = (iso: string | null) =>
  iso === null
    ? null
    : DateTime.make(iso).pipe(Option.map(DateTime.toEpochMillis), Option.getOrNull);

/** Folds a `@mori/clients` catalog state into a {@link Catalog}. */
export function fromState(state: Session.CatalogState): Catalog {
  const runtimes = Session.runtimesByNotebook(state);
  const attachments = Session.attachmentsByNotebook(state);

  return {
    phase: state.phase,
    connection: state.status,
    operations: state.host?.operations ?? [],
    projects: [...state.projects.values()].map((project) => ({
      id: project.id,
      name: project.name,
      root: project.root,
      status: project.status,
      operations: project.operations,
    })),
    notebooks: [...state.notebooks.values()]
      .map((notebook): Notebook => {
        const runtime = runtimes.get(notebook.id);

        return {
          id: notebook.id,
          name: notebook.name,
          path: notebook.path,
          project: notebook.project_id,
          operations: notebook.operations,
          engines: Object.keys(state.composites.get(notebook.id)?.engines ?? {}),
          runtime:
            runtime === undefined
              ? null
              : {
                  id: runtime.id,
                  status: runtime.state.status,
                  message:
                    runtime.state.status === "starting" ? runtime.state.message : null,
                  failed:
                    runtime.state.status === "ended" &&
                    runtime.state.outcome.kind === "failed",
                },
          attachments: (attachments.get(notebook.id) ?? []).map((attachment) => ({
            id: attachment.id,
            kind: attachment.kind,
            name: attachment.name,
            identity: attachment.identity,
            createdAt: millis(attachment.created_at) ?? 0,
          })),
          modifiedAt: millis(notebook.modified_at),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/**
 * The catalog of one host, read once per fetch and refetched every few seconds.
 *
 * Each read opens the catalog stream, takes its snapshot, and closes it, so a page
 * that lists many hosts keeps no stream open per host. A browser allows six
 * connections to the gateway's origin, and a notebook's own stream needs one, so
 * reads share four. A read fails as soon as the stream is refused, since the next
 * refetch is the retry. Hosts whose last read failed retry through one of the four
 * connections, so a batch of slow hosts never holds back the hosts that answer.
 */
export class Notebooks extends Query.Service<Notebooks>()("@mori/view/Host/Notebooks", {
  args: { host: Schema.String },
  success: Catalog,
  error: Disconnected,
  staleTime: "2 seconds",
  refetchInterval: "5 seconds",
  tags: [CatalogTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const answering = yield* Semaphore.make(3);
      const retrying = yield* Semaphore.make(1);
      const failing = new Set<string>();

      const read = (host: string) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const refused = Deferred.makeUnsafe<never, Disconnected>();
            const session = new Session.HostSession(
              gateway.observed(host, (response) => {
                if (!response.ok) {
                  Deferred.doneUnsafe(
                    refused,
                    Effect.fail(
                      new Disconnected({
                        message: `The host did not answer (HTTP ${response.status}).`,
                      }),
                    ),
                  );
                }
              }),
            );

            return { session, refused };
          }),
          ({ session, refused }) =>
            Effect.raceFirst(
              Effect.tryPromise({
                try: () => session.waitFor((state) => state.phase === "live", 4000),
                catch: (cause) =>
                  new Disconnected({
                    message: Schema.is(EventUnreadable)(cause)
                      ? `The host sent a "${cause.event}" event that this version of Mori cannot read.`
                      : "The host did not answer.",
                  }),
              }),
              Deferred.await(refused),
            ).pipe(Effect.map(fromState)),
          ({ session }) => Effect.sync(() => session.close()),
        );

      return ({ host }) =>
        read(host).pipe(
          (failing.has(host) ? retrying : answering).withPermits(1),
          Effect.tap(() => Effect.sync(() => failing.delete(host))),
          Effect.tapError(() => Effect.sync(() => failing.add(host))),
        );
    }),
  );
}

/** A file chosen in the browser or an HTTP URL the browser reads. */
export const ImportSource = UiSchema.TaggedEnum({
  File: { file: Schema.File },
  Url: { url: Schema.String, filename: Schema.String },
});

const tooLarge = () =>
  new Gateway.Rejected({ message: "The file exceeds the 16 MiB upload limit." });

const sourceBytes = (source: typeof ImportSource.Type) =>
  Effect.tryPromise({
    try: async (signal) => {
      if (source._tag === "File") {
        if (source.file.size > Files.maxUploadBytes) {
          throw tooLarge();
        }
        return {
          filename: source.file.name,
          bytes: new Uint8Array(await source.file.arrayBuffer()),
        };
      }

      const url = URL.parse(source.url);
      if (
        url === null ||
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
      ) {
        throw new Gateway.Rejected({
          message: "Enter an HTTP or HTTPS URL for the file.",
        });
      }
      const response = await fetch(url, {
        credentials: "omit",
        mode: "cors",
        referrerPolicy: "no-referrer",
        signal,
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Gateway.Rejected({
          message: `The URL returned HTTP ${response.status}.`,
        });
      }
      if (Number(response.headers.get("content-length")) > Files.maxUploadBytes) {
        await response.body.cancel();
        throw tooLarge();
      }
      const name =
        source.filename ||
        new URL(response.url || url).pathname.split("/").at(-1) ||
        "";
      let filename: string;
      try {
        filename = source.filename || decodeURIComponent(name);
      } catch {
        filename = "";
      }
      if (!filename) {
        await response.body.cancel();
        throw new Gateway.Rejected({
          message: "Enter a filename with the data file's extension.",
        });
      }

      const reader = response.body.getReader();
      const chunks: Array<Uint8Array> = [];
      let size = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) {
            break;
          }
          size += chunk.value.byteLength;
          if (size > Files.maxUploadBytes) {
            await reader.cancel();
            throw tooLarge();
          }
          chunks.push(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return { filename, bytes };
    },
    catch: (cause) =>
      Schema.is(Gateway.Rejected)(cause)
        ? cause
        : new Gateway.Rejected({
            message:
              source._tag === "File"
                ? "The browser could not read this file."
                : "The browser could not read this URL. Check its address and cross-origin access.",
          }),
  });

/** Imports a browser file into a project and returns the registered notebook id. */
export class ImportFile extends Command.Service<ImportFile>()(
  "@mori/view/Host/ImportFile",
  {
    args: {
      host: Schema.String,
      project: Schema.String,
      source: ImportSource,
    },
    success: Schema.String,
    error: Schema.Union([Gateway.Rejected, Gateway.Unreachable]),
    invalidates: ({ host, project }) => [
      Notebooks.entry({ host }),
      SqlSources.entry({ host, project }),
    ],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ host, project, source }) =>
        Effect.gen(function* () {
          const { filename, bytes } = yield* sourceBytes(source);
          const reply = yield* Effect.tryPromise({
            try: (signal) =>
              gateway.client(host).importFile(project, filename, bytes, { signal }),
            catch: () =>
              new Gateway.Unreachable({
                message:
                  "The host did not confirm the import. Import the same file again to check, which imports it only once.",
              }),
          });
          if (!reply.ok) {
            return yield* new Gateway.Rejected({
              message: reply.problem.detail ?? reply.problem.title,
            });
          }
          return reply.data.id;
        });
    }),
  );
}

const Location = Schema.Struct({
  project: Schema.String,
  path: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
});

/** Standard host operations for managing a notebook in the catalog. */
export const NotebookAction = UiSchema.TaggedEnum({
  Create: { location: Location },
  Rename: {
    notebook: Schema.String,
    path: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
  },
  Duplicate: { notebook: Schema.String, location: Location },
  Delete: { notebook: Schema.String },
});
export type NotebookAction = typeof NotebookAction.Type;

/** A failed catalog operation. A partial copy carries the id of its destination. */
export class NotebookActionFailed extends Schema.TaggedError<NotebookActionFailed>()(
  "@mori/view/NotebookActionFailed",
  {
    message: Schema.String,
    status: Schema.Number,
    draft: Schema.NullOr(Schema.String),
  },
) {}

const refused = (message: string, status = 409, draft: string | null = null) =>
  new NotebookActionFailed({ message, status, draft });

const settle = <A>(result: Reply<A>) =>
  result.ok
    ? Effect.succeed(result.data)
    : Effect.fail(
        refused(result.problem.detail ?? result.problem.title, result.status),
      );

/** Sends a mutation. A status of 0 says that nobody knows whether the host did it. */
const send = <A>(request: (signal: AbortSignal) => Promise<Reply<A>>) =>
  Effect.tryPromise({
    try: request,
    catch: () =>
      refused(
        "The host did not confirm this, so it may already be done. Trying again is safe.",
        0,
      ),
  }).pipe(Effect.flatMap(settle));

/** Sends a read that changes nothing on the host, again after a transient failure. */
const read = <A>(request: (signal: AbortSignal) => Promise<Reply<A>>) =>
  Transient.retry(request).pipe(
    Effect.mapError(() => refused("The host could not be reached.", 0)),
    Effect.flatMap(settle),
  );

/** Lists SQL projects offering source selection and join notebooks. */
export const joinable = (catalog: Catalog): ReadonlyArray<Project> =>
  catalog.projects.filter((project) =>
    ["mori.sql.sources", "mori.sql.join"].every(
      (operation) =>
        catalog.operations.includes(operation) &&
        project.operations.includes(operation),
    ),
  );

/** Reads the file types a project imports. */
export class FileFormats extends Query.Service<FileFormats>()(
  "@mori/view/Host/FileFormats",
  {
    args: { host: Schema.String, project: Schema.String },
    success: Files.Formats,
    staleTime: 0,
    error: NotebookActionFailed,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ host, project }) =>
        read((signal) => gateway.client(host).fileFormats(project, { signal }));
    }),
  );
}

/** Reads the data notebooks the project can attach. */
export class SqlSources extends Query.Service<SqlSources>()(
  "@mori/view/Host/SqlSources",
  {
    args: { host: Schema.String, project: Schema.String },
    success: Schema.Array(Sql.Source),
    staleTime: 0,
    error: NotebookActionFailed,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ host, project }) =>
        read((signal) => gateway.client(host).sqlSources(project, { signal }));
    }),
  );
}

/** Creates a scratch notebook with two project data sources. */
export class JoinSources extends Command.Service<JoinSources>()(
  "@mori/view/Host/JoinSources",
  {
    args: {
      host: Schema.String,
      project: Schema.String,
      left: Schema.String,
      right: Schema.String,
    },
    success: Schema.String,
    error: NotebookActionFailed,
    invalidates: ({ host }) => [Notebooks.entry({ host })],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ host, project, left, right }) =>
        send((signal) =>
          gateway.client(host).sqlJoin(project, left, right, { signal }),
        ).pipe(Effect.map((record) => record.id));
    }),
  );
}

const documentOf = (client: NotebookClient) =>
  Effect.acquireUseRelease(
    Effect.sync(
      () =>
        new Session.NotebookSession(client, {
          kinds: ["notebook", "cell", "document"],
        }),
    ),
    (session) =>
      Effect.tryPromise({
        try: () => session.ready,
        catch: (cause) =>
          Schema.is(StreamRefused)(cause)
            ? refused(cause.message, cause.status)
            : refused("The host did not send the document.", 0),
      }).pipe(
        Effect.flatMap((state) => {
          const { document } = state;
          const cells = Session.cells(state);

          return document === null ||
            cells.length !== document.order.length ||
            cells.some((cell, index) => cell.id !== document.order[index])
            ? Effect.fail(refused("The host did not send a complete document."))
            : Effect.succeed({ document, cells, notebook: state.notebook });
        }),
      ),
    (session) => Effect.sync(() => session.close()),
  );

const fields = ({ path, name }: Pick<typeof Location.Type, "path" | "name">) => {
  if (path === undefined) {
    return name === undefined ? {} : { name };
  }
  return name === undefined ? { path } : { path, name };
};

const create = (client: Client, location: typeof Location.Type) =>
  send((signal) =>
    client.createNotebook(
      { project_id: location.project, ...fields(location) },
      { signal },
    ),
  );

const sameConfig = Schema.toEquivalence(Schemas.CellConfig);

const duplicate = Effect.fnUntraced(function* (
  client: Client,
  { notebook, location }: Extract<NotebookAction, { _tag: "Duplicate" }>,
) {
  const source = yield* documentOf(client.notebook(notebook));
  const cells: Array<typeof Schemas.CellInput.Encoded> = [];

  if (source.notebook?.project_id !== location.project) {
    return yield* refused("Choose a destination in the source document’s project.");
  }
  if (Object.keys(source.document.app_config).length !== 0) {
    return yield* refused(
      "This document has app settings that the host protocol cannot copy.",
    );
  }
  for (const { id, code, name, config } of source.cells) {
    if (code === null) {
      return yield* refused("This host withholds source for one or more cells.");
    }
    cells.push({ id, code, name, config });
  }

  const created = yield* create(client, location);
  const target = client.notebook(created.id);

  return yield* Effect.gen(function* () {
    if (!created.operations.includes("notebook.edit")) {
      return yield* refused("The host did not grant editing on the new document.", 403);
    }
    const initial = yield* documentOf(target);

    if (Object.keys(initial.document.app_config).length !== 0) {
      return yield* refused("The new document has different app settings.");
    }

    const incoming = new Set(cells.map((cell) => cell.id));
    const present = new Set(initial.cells.map((cell) => cell.id));
    const observed = {
      cells: new Map(initial.cells.map((cell) => [cell.id, cell])),
      document: initial.document,
      syntax: null,
      analysis: null,
    };
    const planned = EditPlan.plan(observed, EditPlan.read(observed), [
      ...initial.cells.flatMap((cell): Array<EditPlan.Change> =>
        incoming.has(cell.id) ? [] : [{ kind: "delete_cell", id: cell.id }],
      ),
      ...cells.map((cell): EditPlan.Change =>
        present.has(cell.id)
          ? { kind: "replace_cell", cell }
          : { kind: "create_cell", cell },
      ),
      { kind: "set_order", order: source.document.order },
    ]);
    if (Result.isFailure(planned)) {
      return yield* refused(planned.failure.message);
    }
    const changes = planned.success.changes;

    const edited = yield* send((signal) => target.edit(changes, { signal }));
    const canSave = created.operations.includes("notebook.save");
    const persistent =
      created.path !== null || canSave || initial.document.saved_etag !== null;

    if (persistent && edited.document.saved_etag !== edited.document.etag) {
      if (!canSave) {
        return yield* refused(
          "The host did not save the copy or grant a save operation.",
          403,
        );
      }
      yield* send((signal) =>
        target.save({ signal, ifMatch: `"${edited.document.etag}"` }),
      );
    }

    const copy = yield* documentOf(target);
    const matches =
      copy.cells.length === source.cells.length &&
      copy.cells.every((cell, index) => {
        const original = source.cells[index];

        return (
          original !== undefined &&
          original.id === cell.id &&
          original.code === cell.code &&
          original.name === cell.name &&
          sameConfig(original.config, cell.config)
        );
      });

    if (
      !matches ||
      Object.keys(copy.document.app_config).length !== 0 ||
      (persistent && copy.document.saved_etag !== copy.document.etag)
    ) {
      return yield* refused(
        "The host did not return an exact, complete copy of the document.",
      );
    }

    return created.id;
  }).pipe(
    Effect.mapError(({ message, status }) => refused(message, status, created.id)),
  );
});

/** Creates, renames, duplicates, or deletes a notebook and refreshes its host catalog. */
export class ManageNotebook extends Command.Service<ManageNotebook>()(
  "@mori/view/Host/ManageNotebook",
  {
    args: { host: Schema.String, action: NotebookAction },
    success: Schema.String,
    error: NotebookActionFailed,
    invalidates: ({ host }) => [Notebooks.entry({ host })],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      return ({ host, action }) => {
        const client = gateway.client(host);

        switch (action._tag) {
          case "Create":
            return create(client, action.location).pipe(
              Effect.map((record) => record.id),
            );
          case "Rename":
            return send((signal) =>
              client.notebook(action.notebook).update(fields(action), { signal }),
            ).pipe(Effect.map((record) => record.id));
          case "Duplicate":
            return duplicate(client, action);
          case "Delete":
            return send((signal) =>
              client.notebook(action.notebook).delete({ signal }),
            ).pipe(Effect.as(action.notebook));
        }
      };
    }),
  );
}
