/**
 * Answers `/api/hosts/<id>/catalog`, what a host's catalog stream says, folded into one
 * JSON value.
 *
 * Each request reads the host's stream up to its live point, so an answer is as fresh as
 * the stream, also right after a change.
 *
 * @module
 */
import type { Catalog, Notebook } from "@mori/clients/Catalog";
import * as Session from "@mori/clients/Session";
import { DateTime, Effect, Option } from "effect";
import type * as Connections from "./Connections.ts";

const millis = (iso: string | null) =>
  iso === null
    ? null
    : DateTime.make(iso).pipe(Option.map(DateTime.toEpochMillis), Option.getOrNull);

/** Folds a catalog's records, with notebooks in name order. */
function fold(state: Session.CatalogState): Catalog {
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

/** The catalog of the host with an id, or the answer that says why there is none. */
export const read = (connections: Connections.Interface, id: string) =>
  connections.resolve(id).pipe(
    Effect.flatMap(connections.catalog),
    Effect.map((state): Connections.Answer => ({ status: 200, body: fold(state) })),
  );
