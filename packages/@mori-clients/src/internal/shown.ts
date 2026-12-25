/**
 * What a client's streams have shown of a notebook, for a request sent again.
 *
 * A host answers a repeated request with its first answer. When the caller had already
 * been shown that the work was since replaced or had finished, it asks for that work
 * anew, and the old answer would be wrong. Versions only grow while a host runs, so a
 * later document that holds another version of a cell shows that the cell was replaced.
 *
 * @module
 */
import type { NotebookStreamEvent } from "../Client.ts";
import type { DocumentOutput, RuntimeOutput } from "@mori/protocol/Schemas";
import type { Owned } from "./owned.ts";

/** What a stream or a reply says of the document. */
type Document = Pick<
  DocumentOutput,
  "version" | "order_etag" | "app_config_etag" | "saved_etag"
>;

/** What an edit, a save or a configuration answers. */
interface Edited {
  readonly document: Document;
  readonly cells: Readonly<Record<string, { readonly version: number } | null>>;
}

type Runtime = Pick<RuntimeOutput, "id" | "created_at" | "state">;

/** The latest records of one notebook stream. */
export interface Shown {
  /** Whether they are whole, which they are from `ready` until the next snapshot. */
  readonly complete: boolean;
  readonly document: Document | null;
  /** The version of each cell, by id. */
  readonly cells: ReadonlyMap<string, number>;
  readonly runs: ReadonlySet<string>;
  readonly runtime: Runtime | null;
}

/** The records of a stream that is still read, in a map and a set its reader writes. */
export interface Seen extends Shown {
  readonly cells: Map<string, number>;
  readonly runs: Set<string>;
}

export const empty = (): Seen => ({
  complete: false,
  document: null,
  cells: new Map(),
  runs: new Set(),
  runtime: null,
});

/** Takes in one event of the stream, writing into what `maps` still owns. */
export const see = (shown: Seen, event: NotebookStreamEvent, maps: Owned): Seen => {
  switch (event.event) {
    case "reset":
      return empty();
    case "ready":
      return { ...shown, complete: true };
    case "document":
      return { ...shown, document: event.data.document };
    case "cell": {
      const { id, version } = event.data.cell;
      return { ...shown, cells: maps.own(shown.cells).set(id, version) };
    }
    case "cell.removed":
      return { ...shown, cells: maps.drop(shown.cells, event.data.id) };
    case "run":
      return shown.runs.has(event.data.run.id)
        ? shown
        : { ...shown, runs: maps.ownSet(shown.runs).add(event.data.run.id) };
    case "run.removed": {
      const runs = maps.ownSet(shown.runs);
      runs.delete(event.data.id);
      return { ...shown, runs };
    }
    case "runtime":
      return { ...shown, runtime: event.data.runtime };
    default:
      return shown;
  }
};

/** The document shown, when it is later than the one an edit answered with. */
const later = ({ complete, document }: Shown, reply: Edited) =>
  complete && document !== null && document.version > reply.document.version
    ? document
    : null;

/** Whether a later document no longer holds what an edit made of its cells or their order. */
export const replacedEdit =
  (ordered: boolean) =>
  (shown: Shown, reply: Edited): boolean => {
    const document = later(shown, reply);
    return (
      document !== null &&
      ((ordered && document.order_etag !== reply.document.order_etag) ||
        Object.entries(reply.cells).some(
          ([id, cell]) => (shown.cells.get(id) ?? null) !== (cell?.version ?? null),
        ))
    );
  };

/** Whether a later document holds another app config than the one a request made. */
export const replacedConfig = (shown: Shown, reply: Edited): boolean => {
  const document = later(shown, reply);
  return (
    document !== null && document.app_config_etag !== reply.document.app_config_etag
  );
};

/** Whether a later document is not the one a save stored. */
export const replacedSave = (shown: Shown, reply: Edited): boolean => {
  const document = later(shown, reply);
  return document !== null && document.saved_etag !== reply.document.saved_etag;
};

/** Whether the run a request made was on show, so that asking again means another. */
export const knownRun = (shown: Shown, reply: { readonly id: string }): boolean =>
  shown.runs.has(reply.id);

/** Whether the runtime a start made has ended, or another took its place. */
export const endedRuntime = ({ runtime }: Shown, reply: Runtime): boolean =>
  runtime !== null &&
  (runtime.id === reply.id
    ? runtime.state.status === "ended"
    : Date.parse(runtime.created_at) > Date.parse(reply.created_at));
