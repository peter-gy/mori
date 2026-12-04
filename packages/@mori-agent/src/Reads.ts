/**
 * What the agent last read of each notebook, so its edits only replace what it saw.
 *
 * marimo's pair agents track the cell versions they read and refuse to overwrite a
 * cell they have not seen. {@link Service} does the same with the protocol's etags: a
 * read records each cell's etag, the order etag, and the app config etag, an accepted
 * edit records what it wrote, and an edit that names no `base_etag` takes the one
 * recorded here. The host's `412` still decides whether the read is current.
 *
 * @module
 */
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
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/agent/Reads",
) {}

const empty: Read = { cells: {}, order: null, appConfig: null };

const Stored = Schema.Record(
  Schema.String,
  Schema.Struct({
    cells: Schema.Record(Schema.String, Schema.String),
    order: Schema.NullOr(Schema.String),
    appConfig: Schema.NullOr(Schema.String),
  }),
);
const StoredJson = Schema.fromJsonString(Stored);

const make = (
  reads: Map<string, Read>,
  persist: (all: ReadonlyMap<string, Read>) => void,
) =>
  Service.of({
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
        persist(reads);
      }),
  });

/** Reads kept for the life of the process, as one MCP session keeps them. */
export const memory = Layer.sync(Service, () => make(new Map(), () => {}));

/**
 * Reads kept in a private file, so separate `mori agent` calls share them.
 *
 * The file holds etags, never notebook content, and is written with mode `0600`.
 */
export const file = (path: string) =>
  Layer.sync(Service, () => {
    let initial = new Map<string, Read>();
    try {
      initial = new Map(
        Object.entries(
          Schema.decodeUnknownSync(StoredJson)(NodeFs.readFileSync(path, "utf8")),
        ),
      );
    } catch {
      // A missing or unreadable file starts with nothing read.
    }
    return make(initial, (all) => {
      NodeFs.mkdirSync(NodePath.dirname(path), { recursive: true, mode: 0o700 });
      NodeFs.writeFileSync(path, JSON.stringify(Object.fromEntries(all)), {
        mode: 0o600,
      });
    });
  });
