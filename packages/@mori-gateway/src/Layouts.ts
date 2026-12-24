/**
 * Answers `/api/hosts/<id>/layouts/canvas`, the canvas of a notebook whose host keeps no
 * mori app config, from the `LayoutFile` beside the notebook.
 *
 * The host's catalog names the project directory and the notebook's path, so only a host
 * that runs on this machine may name them: one this program manages or one that
 * published a private discovery record. A host someone registered by URL can run
 * anywhere, and its paths say nothing about this disk.
 *
 * @module
 */
import * as LayoutFile from "@mori/core/LayoutFile";
import type * as LocalHosts from "@mori/core/LocalHosts";
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Schema } from "effect";
import * as Connections from "./Connections.ts";

/** The notebook a request names. */
export interface Target {
  readonly host: string;
  readonly notebook: string;
}

/** The request asks for something this notebook or its host does not allow. */
class LayoutRefused extends Schema.TaggedError<LayoutRefused>()(
  "@mori/gateway/LayoutRefused",
  {
    status: Schema.Number,
    code: Schema.String,
    message: Schema.String,
  },
) {}

const decodeWrite = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ base: Schema.String, canvas: Canvas.Canvas })),
);

/** Where the notebook's canvas file is, and why it may not change, or null when it may. */
const locate = Effect.fnUntraced(function* (
  connections: Connections.Interface,
  target: Target,
) {
  const host = yield* connections.resolve(target.host);
  const catalog = yield* connections.catalog(host);
  const record = catalog.notebooks.get(target.notebook);

  if (record === undefined) {
    // A host still indexing a project may list the notebook later.
    return yield* [...catalog.projects.values()].some(
      ({ status }) => status === "indexing",
    )
      ? new LayoutRefused({
          status: 503,
          code: "host-indexing",
          message: "The document's host is still indexing its project.",
        })
      : new LayoutRefused({
          status: 404,
          code: "notebook-unavailable",
          message: "The host lists no such document.",
        });
  }
  if (record.operations.includes("mori.notebook.configure")) {
    return yield* new LayoutRefused({
      status: 409,
      code: "layout-in-notebook",
      message: "The document keeps its canvas in its app config.",
    });
  }
  if (host.summary.source === "manual") {
    return yield* new LayoutRefused({
      status: 403,
      code: "layout-not-shared",
      message: `${host.summary.name} was added by its URL, so mori keeps no canvas file beside its documents.`,
    });
  }
  const root = catalog.projects.get(record.project_id)?.root ?? null;

  if (root === null || record.path === null) {
    return yield* new LayoutRefused({
      status: 404,
      code: "layout-unavailable",
      message: "The document has no file to keep a canvas beside.",
    });
  }

  return {
    root,
    path: record.path,
    readOnly: record.operations.includes("notebook.edit")
      ? null
      : "The document does not permit edits.",
  };
});

type Failure =
  | LocalHosts.Refusal
  | Connections.CatalogUnavailable
  | LayoutRefused
  | LayoutFile.LayoutUnreadable
  | LayoutFile.LayoutStale
  | LayoutFile.LayoutUnwritable;

function failed(error: Failure): Connections.Answer {
  const answer = (status: number, code: string): Connections.Answer => ({
    status,
    body: { code, error: error.message },
  });

  switch (error._tag) {
    case "@mori/gateway/LayoutRefused":
      return answer(error.status, error.code);
    case "@mori/core/LayoutUnreadable":
      return answer(422, "layout-unreadable");
    case "@mori/core/LayoutStale":
      return answer(412, "layout-stale");
    case "@mori/core/LayoutUnwritable":
      return answer(500, "layout-unwritable");
    default:
      return Connections.refused(error);
  }
}

/** The refusals that say a notebook keeps its canvas in no file on this machine. */
const nowhere = new Set(["layout-not-shared", "layout-unavailable"]);

const answered = (
  layout: LayoutFile.Layout,
  readOnly: string | null,
): Connections.Answer => ({
  status: 200,
  body: { canvas: layout.canvas, etag: layout.etag, readOnly },
});

/** Answers the canvas, its etag, and why it may not change. */
export const read = (
  connections: Connections.Interface,
  target: Target,
): Effect.Effect<Connections.Answer> =>
  locate(connections, target).pipe(
    Effect.flatMap(({ root, path, readOnly }) =>
      Effect.map(LayoutFile.read(root, path), (layout) => answered(layout, readOnly)),
    ),
    Effect.catch((error) => Effect.succeed(failed(error))),
  );

/**
 * The canvas a render of the notebook draws: the one its file holds, or null when the
 * notebook has no file on this machine to keep one beside.
 */
export const canvas = (
  connections: Connections.Interface,
  target: Target,
): Effect.Effect<Canvas.Canvas | null, Failure> =>
  locate(connections, target).pipe(
    Effect.flatMap(({ root, path }) => LayoutFile.read(root, path)),
    Effect.map((layout) => layout.canvas),
    Effect.catchTag("@mori/gateway/LayoutRefused", (refusal) =>
      nowhere.has(refusal.code) ? Effect.succeed(null) : Effect.fail(refusal),
    ),
  );

/** Replaces the canvas with the one `body` holds while it is still the revision it names. */
export const write = (
  connections: Connections.Interface,
  target: Target,
  body: string,
): Effect.Effect<Connections.Answer> =>
  Effect.gen(function* () {
    const { base, canvas } = yield* decodeWrite(body).pipe(
      Effect.mapError(
        () =>
          new LayoutRefused({
            status: 400,
            code: "layout-invalid",
            message: "Send { base, canvas } with a valid canvas.",
          }),
      ),
    );
    const { root, path, readOnly } = yield* locate(connections, target);

    if (readOnly !== null) {
      return yield* new LayoutRefused({
        status: 403,
        code: "layout-read-only",
        message: readOnly,
      });
    }

    return answered(yield* LayoutFile.write(root, path, base, canvas), null);
  }).pipe(Effect.catch((error) => Effect.succeed(failed(error))));
