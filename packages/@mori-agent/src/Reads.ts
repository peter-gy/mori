/**
 * What the agent last read of each notebook, so its edits only replace what it saw.
 *
 * marimo's pair agents track the cell versions they read and refuse to overwrite a
 * cell they have not seen. {@link Service} does the same with the protocol's etags: a
 * read records the etags of what it showed, and an edit names the ones recorded here, so
 * the host's `412` decides whether the read is current. {@link after} says what an
 * accepted edit adds to them.
 *
 * A canvas and the breakpoints have no etag for each part, so a read keeps a digest of
 * every part it showed instead. {@link canvasConflict} finds the parts of a patch that
 * hold something else now.
 *
 * The service also remembers which guide sections the agent was given, so a later
 * read gives only the guidance it has not seen. {@link memory} keeps both for one
 * session, `Local.reads` in a file that one agent's separate `mori agent` calls share,
 * and {@link unnamed} nowhere, for a call that does not say whose it is.
 *
 * @module
 */
import * as Edit from "@mori/clients/Edit";
import type { NotebookState } from "@mori/clients/Session";
import * as Canvas from "@mori/protocol/Canvas";
import type { Change, DocumentOutput } from "@mori/protocol/Schemas";
import { Cause, Context, Effect, Hash, Layer, Schema } from "effect";

/** What the agent read of one notebook. */
export const Read = Schema.Struct({
  ...Edit.Read.fields,
  /**
   * The etag of each cell whose source parameters the agent saw without its code, which
   * lets it set one of them and not replace the cell.
   */
  parameters: Schema.Record(Schema.String, Schema.String),
  /** A digest of each part of the canvas, or null before the canvas was read. */
  canvas: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
  /** A digest of the breakpoints, or null before they were read. */
  breakpoints: Schema.NullOr(Schema.String),
});
export type Read = typeof Read.Type;

const empty: Read = {
  cells: {},
  parameters: {},
  order: null,
  appConfig: null,
  canvas: null,
  breakpoints: null,
};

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
  /**
   * What to do when nothing the agent reads is recorded, or null while it is. A read
   * that was not recorded only makes a later edit ask for it again, so
   * {@link Interface.update}, {@link Interface.forget} and {@link Interface.see} never
   * fail a call that did its work.
   */
  readonly unkept: Effect.Effect<string | null>;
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

const isObject = (value: Schema.Json): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A digest of `value`, the same whatever order its keys come in. */
export const digest = (value: Schema.Json) =>
  (
    Hash.string(
      JSON.stringify(value, (_, nested: Schema.Json) =>
        isObject(nested)
          ? Object.fromEntries(
              Object.entries(nested).toSorted(([a], [b]) => (a < b ? -1 : 1)),
            )
          : nested,
      ),
    ) >>> 0
  ).toString(16);

const json = Schema.decodeUnknownSync(Schema.Json);

/**
 * The parts of a canvas that a patch changes one by one. The arrangement every canvas
 * starts with is no part, so a canvas nobody arranged holds nothing to lose.
 */
const partsOf = ({ arrangement, positions, frames }: Canvas.Canvas) =>
  new Map<string, Schema.Json>([
    ...(arrangement === Canvas.empty.arrangement
      ? []
      : [["arrangement", arrangement] as const]),
    ...Object.entries(positions).map(
      ([node, place]) => [`place ${node}`, json(place)] as const,
    ),
    ...frames.map((frame) => [`frame ${frame.id}`, json(frame)] as const),
  ]);

/** What an agent that was shown `canvas` knows of it. */
export const canvasSeen = (canvas: Canvas.Canvas): Read["canvas"] =>
  Object.fromEntries(
    [...partsOf(canvas)].map(([part, value]) => [part, digest(value)]),
  );

/**
 * The parts of the canvas `now` that `patch` would change and that are not as the agent
 * last saw them, with what each holds, or null when there are none. A part that is gone
 * holds null.
 */
export function canvasConflict(
  seen: Read["canvas"],
  now: Canvas.Canvas,
  {
    arrangement,
    positions = {},
    frames = [],
    remove_frames: removed = [],
  }: Canvas.Patch,
): Schema.JsonObject | null {
  const parts = partsOf(now);
  const changed = (part: string) => {
    const value = parts.get(part);
    return (value === undefined ? undefined : digest(value)) !== seen?.[part];
  };
  const held = (kind: "place" | "frame", names: Iterable<string>) => {
    const found = [...new Set(names)].filter((name) => changed(`${kind} ${name}`));
    return found.length === 0
      ? undefined
      : Object.fromEntries(
          found.map((name) => [name, parts.get(`${kind} ${name}`) ?? null]),
        );
  };
  const places = held("place", [
    ...Object.keys(positions),
    ...removed.map((id) => Canvas.nodeOf(id)),
  ]);
  const views = held("frame", [...frames.map(({ id }) => id), ...removed]);
  const conflict = {
    ...(arrangement !== undefined &&
      changed("arrangement") && { arrangement: now.arrangement }),
    ...(places !== undefined && { positions: places }),
    ...(views !== undefined && { frames: views }),
  };
  return Object.keys(conflict).length === 0 ? null : conflict;
}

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
    // The reply to a parameter's change holds the cell's code as it was, as its undo.
    const wrote =
      asked?.kind === "create_cell" ||
      asked?.kind === "set_parameter" ||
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

/** Nothing read yet. */
export const nothing: Stored = { notebooks: {}, guides: [] };

/** Where reads are kept. */
interface Store {
  /**
   * What is kept now, which another process may have changed since the last load. Throws
   * when it does not read, and `change` then starts from {@link nothing}.
   */
  readonly load: () => Stored;
  /** Puts what `change` makes of what is kept in its place, as one step. */
  readonly change: (change: (all: Stored) => Stored) => void;
  /** What to do when `change` throws `error`. */
  readonly explain: (error: unknown) => string;
}

/** Builds the service over a store it loads before every use. */
export const make = ({ load, change, explain }: Store) => {
  const attempt = (step: (all: Stored) => Stored) =>
    Effect.try({ try: () => change(step), catch: (error) => error });
  /** Records what `step` adds, and logs a failure, which {@link Interface.unkept} explains. */
  const record = (step: (all: Stored) => Stored) =>
    Effect.catch(attempt(step), (error) =>
      Effect.logWarning("mori.agent.read_unrecorded", Cause.fail(error)),
    );
  /** What is kept, which is nothing when it does not read. */
  const kept = Effect.catch(
    Effect.try({ try: load, catch: (error) => error }),
    (error) =>
      Effect.as(
        Effect.logWarning("mori.agent.reads_unreadable", Cause.fail(error)),
        nothing,
      ),
  );
  return Service.of({
    get: (notebook) => Effect.map(kept, (all) => all.notebooks[notebook] ?? empty),
    update: (notebook, next) =>
      record((all) => ({
        ...all,
        notebooks: {
          ...all.notebooks,
          [notebook]: next(all.notebooks[notebook] ?? empty),
        },
      })),
    forget: (notebook) =>
      record((all) => {
        const { [notebook]: _, ...notebooks } = all.notebooks;
        return { ...all, notebooks };
      }),
    seen: Effect.map(kept, (all) => new Set(all.guides)),
    see: (sections) =>
      record((all) => ({
        ...all,
        guides: [...new Set([...all.guides, ...sections])],
      })),
    unkept: Effect.match(
      attempt((all) => all),
      { onSuccess: () => null, onFailure: explain },
    ),
  });
};

/** Reads kept for the life of the process, as one MCP session keeps them. */
export const memory = Layer.sync(Service, () => {
  let kept = nothing;
  return make({
    load: () => kept,
    change: (step) => {
      kept = step(kept);
    },
    explain: String,
  });
});

/**
 * Records nothing, for a `mori agent` call without a name. Two agents would share what
 * such calls record, and one would replace what only the other had read.
 */
export const unnamed = Layer.succeed(
  Service,
  Service.of({
    get: () => Effect.succeed(empty),
    update: () => Effect.void,
    forget: () => Effect.void,
    seen: Effect.succeed(new Set<string>()),
    see: () => Effect.void,
    unkept: Effect.succeed(
      "mori agent keeps what you read under your name, and this call has none. Choose one no other agent uses, such as `--name <task>-<4 random letters>`. Read again as `mori agent --name <name> notebook_read …`, then retry, and pass the same --name on every call.",
    ),
  }),
);
