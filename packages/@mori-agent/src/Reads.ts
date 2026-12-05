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
 * read gives only the guidance it has not seen.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import { Context, Effect, Layer, Schema } from "effect";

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
type Stored = typeof Stored.Type;
const StoredJson = Schema.fromJsonString(Stored);

/** What a guide section is remembered by: its source, title, and body. */
export const sectionKey = (section: {
  readonly source: string;
  readonly title: string;
  readonly body: string;
}) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([section.source, section.title, section.body]))
    .digest("hex")
    .slice(0, 16);

const make = (initial: Stored, persist: (all: Stored) => void) => {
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

const nothing: Stored = { notebooks: {}, guides: [] };

/** Reads kept for the life of the process, as one MCP session keeps them. */
export const memory = Layer.sync(Service, () => make(nothing, () => {}));

/**
 * Reads kept in a private file, so separate `mori agent` calls share them.
 *
 * The file holds etags and guide section keys, never notebook content, and is
 * written with mode `0600`.
 */
export const file = (path: string) =>
  Layer.sync(Service, () => {
    let initial = nothing;
    try {
      initial = Schema.decodeUnknownSync(StoredJson)(NodeFs.readFileSync(path, "utf8"));
    } catch {
      // A missing or unreadable file starts with nothing read.
    }
    return make(initial, (all) => {
      NodeFs.mkdirSync(NodePath.dirname(path), { recursive: true, mode: 0o700 });
      NodeFs.writeFileSync(path, JSON.stringify(all), {
        mode: 0o600,
      });
    });
  });
