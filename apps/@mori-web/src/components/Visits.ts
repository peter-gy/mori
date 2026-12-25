/**
 * What the launcher remembers for this browser: the documents opened last, and the hosts
 * whose lists are folded.
 *
 * A host gets a new id when it starts again and a document gets one with it, so both are
 * kept by their names. Without storage nothing is remembered and everything works.
 *
 * @module
 */
import * as TabStorage from "@mori/view/TabStorage";
import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import { SharedStorage } from "./SharedStorage.ts";

/** A document by the names a person knows. */
export const Visit = Schema.Struct({
  host: Schema.String,
  /** Its id, which outlasts a new name but not a restart of its host. */
  id: Schema.String,
  /** Its path, or its name when it has no file. */
  document: Schema.String,
});
export type Visit = typeof Visit.Type;

/** What the launcher starts from. */
export const Kept = Schema.Struct({
  /** The documents opened last, the latest first. */
  visits: Schema.Array(Visit),
  /** The names of the hosts whose documents are folded away. */
  folded: Schema.Array(Schema.String),
});
export type Kept = typeof Kept.Type;

/** A browser that has opened nothing. */
export const nothing: Kept = { visits: [], folded: [] };

/** More than the launcher shows, so a document that is gone doesn't leave a gap. */
const most = 12;

const slot = TabStorage.slot("mori/launcher", Kept);

const sharing = <A>(effect: Effect.Effect<A>) =>
  Effect.flatMap(SharedStorage, (storage) =>
    Effect.provideService(effect, TabStorage.TabStorage, storage),
  );

const read = Effect.map(slot.read, (kept) => kept ?? nothing);

const change = (next: (kept: Kept) => Kept) =>
  read.pipe(
    Effect.flatMap((kept) => slot.write(next(kept))),
    sharing,
    Effect.as(Component.noop),
  );

/** Whether two visits led to one document, which may have got a new name in between. */
const same = (a: Visit, b: Visit) =>
  a.host === b.host && (a.id === b.id || a.document === b.document);

/** Whether a visit still says what the document is called. */
export const isCurrent = (visit: Visit | null, now: Visit) =>
  visit !== null &&
  visit.host === now.host &&
  visit.id === now.id &&
  visit.document === now.document;

interface Document {
  readonly id: string;
  readonly name: string;
  readonly path: string | null;
}

/** A document of a host as a {@link Visit}. */
export const visitOf = (host: string, { id, name, path }: Document): Visit => ({
  host,
  id,
  document: path ?? name,
});

/** The document a visit led to, among those its host serves now. */
export const find = <D extends Document>(visit: Visit, served: ReadonlyArray<D>) =>
  served.find(({ id }) => id === visit.id) ??
  served.find(({ name, path }) => (path ?? name) === visit.document);

/** Reads what the launcher remembers. */
export const ReadKept = Command.make("ReadKept", { args: {} }, () => sharing(read));

/** Remembers that a document was opened, or got a new name since. */
export const KeepVisit = Command.make(
  "KeepVisit",
  { args: { visit: Visit } },
  ({ visit }) =>
    change(({ folded, visits }) => ({
      folded,
      visits: [visit, ...visits.filter((other) => !same(other, visit))].slice(0, most),
    })),
);

/** Remembers which hosts are folded. */
export const KeepFolded = Command.make(
  "KeepFolded",
  { args: { folded: Schema.Array(Schema.String) } },
  ({ folded }) => change(({ visits }) => ({ folded, visits })),
);
