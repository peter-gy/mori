/**
 * What the agent last read of each notebook, so its edits only replace what it saw.
 *
 * marimo's pair agents track the cell versions they read and refuse to overwrite a
 * cell they have not seen. {@link Service} does the same with the protocol's etags: a
 * read records each cell's etag, the order etag, and the app config etag, an accepted
 * edit records what it wrote, and an edit that names no `base_etag` takes the one
 * recorded here. The host's `412` still decides whether the read is current.
 *
 * The service also remembers which guide sections the agent was given, so a later
 * read gives only the guidance it has not seen. {@link memory} keeps both for one
 * session, and `Local.reads` in a file that separate `mori agent` calls share.
 *
 * @module
 */
import { Context, Effect, Hash, Layer, Schema } from "effect";

/** The etags an agent read of one notebook. */
export interface Read {
  readonly cells: Readonly<Record<string, string>>;
  readonly order: string | null;
  readonly appConfig: string | null;
}

/** Reads by notebook, keyed by host URL and notebook id. */
export interface Interface {
  readonly get: (notebook: string) => Effect.Effect<Read>;
  /** Records etags over what was recorded before. A null cell etag forgets the cell. */
  readonly record: (
    notebook: string,
    read: {
      readonly cells?: Readonly<Record<string, string | null>> | undefined;
      readonly order?: string | undefined;
      readonly appConfig?: string | undefined;
    },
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

const empty: Read = { cells: {}, order: null, appConfig: null };

const Stored = Schema.Struct({
  notebooks: Schema.Record(
    Schema.String,
    Schema.Struct({
      cells: Schema.Record(Schema.String, Schema.String),
      order: Schema.NullOr(Schema.String),
      appConfig: Schema.NullOr(Schema.String),
    }),
  ),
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

/** Builds the service from what was read before, calling `persist` after each change. */
export const make = (initial: Stored, persist: (all: Stored) => void) => {
  const reads = new Map<string, Read>(Object.entries(initial.notebooks));
  const guides = new Set(initial.guides);
  const save = () =>
    persist({ notebooks: Object.fromEntries(reads), guides: [...guides] });
  return Service.of({
    get: (notebook) => Effect.sync(() => reads.get(notebook) ?? empty),
    record: (notebook, read) =>
      Effect.sync(() => {
        const before = reads.get(notebook) ?? empty;
        const cells = new Map(Object.entries(before.cells));
        for (const [id, etag] of Object.entries(read.cells ?? {})) {
          if (etag === null) {
            cells.delete(id);
          } else {
            cells.set(id, etag);
          }
        }
        reads.set(notebook, {
          cells: Object.fromEntries(cells),
          order: read.order ?? before.order,
          appConfig: read.appConfig ?? before.appConfig,
        });
        save();
      }),
    forget: (notebook) =>
      Effect.sync(() => {
        if (reads.delete(notebook)) {
          save();
        }
      }),
    seen: Effect.sync(() => new Set(guides)),
    see: (sections) =>
      Effect.sync(() => {
        const before = guides.size;
        for (const section of sections) {
          guides.add(section);
        }
        if (guides.size !== before) {
          save();
        }
      }),
  });
};

/** Nothing read yet. */
export const nothing: Stored = { notebooks: {}, guides: [] };

/** Reads kept for the life of the process, as one MCP session keeps them. */
export const memory = Layer.sync(Service, () => make(nothing, () => {}));
