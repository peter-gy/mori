/**
 * What the agent last read of each notebook, so its edits only replace what it saw.
 *
 * marimo's pair agents track the cell versions they read and refuse to overwrite a
 * cell they have not seen. {@link Service} does the same with the protocol's etags: a
 * read records the etags of what it showed, and an edit names the ones recorded here, so
 * the host's `412` decides whether the read is current. {@link after} says what an
 * accepted edit adds to them.
 *
 * The service also remembers which guide sections the agent was given, so a later
 * read gives only the guidance it has not seen. {@link memory} keeps both for one
 * session, and `Local.reads` in a file that separate `mori agent` calls share.
 *
 * @module
 */
import * as Edit from "@mori/clients/Edit";
import type { NotebookState } from "@mori/clients/Session";
import type { Change, DocumentOutput } from "@mori/protocol/Schemas";
import { Context, Effect, Hash, Layer, Schema } from "effect";

/** What the agent read of one notebook. */
export const Read = Schema.Struct({
  ...Edit.Read.fields,
  /**
   * The etag of each cell whose source parameters the agent saw without its code, which
   * lets it set one of them and not replace the cell.
   */
  parameters: Schema.Record(Schema.String, Schema.String),
});
export type Read = typeof Read.Type;

const empty: Read = { cells: {}, parameters: {}, order: null, appConfig: null };

/** Reads by notebook, keyed by host URL and notebook id. */
export interface Interface {
  readonly get: (notebook: string) => Effect.Effect<Read>;
  /** Replaces what is recorded for a notebook. */
  readonly update: (
    notebook: string,
    change: (read: Read) => Read,
  ) => Effect.Effect<void>;
  /** Forgets every etag recorded for a notebook, as after its stream reset. */
  readonly forget: (notebook: string) => Effect.Effect<void>;
  /** The guide sections the agent was given, by {@link sectionKey}. */
  readonly seen: Effect.Effect<ReadonlySet<string>>;
  /** Records guide sections as given. */
  readonly see: (sections: Iterable<string>) => Effect.Effect<void>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/agent/Reads",
) {}

const Stored = Schema.Struct({
  notebooks: Schema.Record(Schema.String, Read),
  guides: Schema.Array(Schema.String),
});
export type Stored = typeof Stored.Type;

/** What a reads file holds, as JSON. */
export const StoredJson = Schema.fromJsonString(Stored);

/** What a guide section is remembered by: its source, title, and body. */
export const sectionKey = (section: {
  readonly source: string;
  readonly title: string;
  readonly body: string;
}) =>
  (Hash.string(JSON.stringify([section.source, section.title, section.body])) >>> 0)
    .toString(16)
    .padStart(8, "0");

const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** The document order `changes` leave when nobody else changes it. */
const reordered = (before: ReadonlyArray<string>, changes: ReadonlyArray<Change>) => {
  let order = [...before];
  for (const change of changes) {
    if (change.kind === "create_cell") {
      order.push(change.cell.id);
    } else if (change.kind === "delete_cell") {
      order = order.filter((id) => id !== change.id);
    } else if (change.kind === "set_order") {
      order = [...change.order];
    }
  }
  return order;
};

/** An edit the host accepted, with the notebook as the agent's stream showed it before. */
export interface Accepted {
  readonly state: Pick<NotebookState, "cells" | "document">;
  readonly changes: ReadonlyArray<Edit.Change>;
  readonly sent: ReadonlyArray<Change>;
  readonly response: {
    readonly cells: Readonly<Record<string, { readonly etag: string } | null>>;
    readonly document: Pick<DocumentOutput, "order" | "order_etag">;
  };
}

/**
 * What the agent knows after its own edit.
 *
 * The response names the etags of the whole document, which other people change too, so
 * one is recorded only when the agent knows what it stands for: a cell whose code it
 * wrote, or had read right before the edit, and an order that is the one it had read
 * with nothing but its own changes. The app config is not part of an edit, so its etag
 * stays as read.
 */
export function after(read: Read, { state, changes, sent, response }: Accepted): Read {
  const cells = new Map(Object.entries(read.cells));
  const parameters = new Map(Object.entries(read.parameters));
  const { document } = state;

  for (const [index, change] of sent.entries()) {
    const id =
      change.kind === "set_order"
        ? undefined
        : change.kind === "delete_cell"
          ? change.id
          : change.cell.id;
    if (id === undefined) {
      continue;
    }
    const asked = changes[index];
    const wrote =
      asked?.kind === "create_cell" ||
      (asked?.kind === "replace_cell" && asked.cell.code !== undefined);
    const before = state.cells.get(id)?.etag;
    const etag = response.cells[id]?.etag;
    const known = wrote || (before !== undefined && cells.get(id) === before);
    const listed = before !== undefined && parameters.get(id) === before;
    cells.delete(id);
    parameters.delete(id);
    if (etag !== undefined && known) {
      cells.set(id, etag);
    } else if (etag !== undefined && listed) {
      parameters.set(id, etag);
    }
  }

  const ordered =
    changes.some((change) => change.kind === "set_order") ||
    (document !== null &&
      read.order === document.order_etag &&
      same(response.document.order, reordered(document.order, sent)));

  return {
    ...read,
    cells: Object.fromEntries(cells),
    parameters: Object.fromEntries(parameters),
    order: ordered ? response.document.order_etag : read.order,
  };
}

/** Where reads are kept. */
interface Store {
  /** What is kept now, which another process may have changed since the last load. */
  readonly load: () => Stored;
  readonly save: (all: Stored) => void;
}

/** Builds the service over a store it loads before every use. */
export const make = ({ load, save }: Store) =>
  Service.of({
    get: (notebook) => Effect.sync(() => load().notebooks[notebook] ?? empty),
    update: (notebook, change) =>
      Effect.sync(() => {
        const all = load();
        save({
          ...all,
          notebooks: {
            ...all.notebooks,
            [notebook]: change(all.notebooks[notebook] ?? empty),
          },
        });
      }),
    forget: (notebook) =>
      Effect.sync(() => {
        const { [notebook]: known, ...notebooks } = load().notebooks;
        if (known !== undefined) {
          save({ ...load(), notebooks });
        }
      }),
    seen: Effect.sync(() => new Set(load().guides)),
    see: (sections) =>
      Effect.sync(() => {
        const all = load();
        const guides = new Set([...all.guides, ...sections]);
        if (guides.size !== all.guides.length) {
          save({ ...all, guides: [...guides] });
        }
      }),
  });

/** Nothing read yet. */
export const nothing: Stored = { notebooks: {}, guides: [] };

/** Reads kept for the life of the process, as one MCP session keeps them. */
export const memory = Layer.sync(Service, () => {
  let kept = nothing;
  return make({
    load: () => kept,
    save: (all) => {
      kept = all;
    },
  });
});
