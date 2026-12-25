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
import { SharedStorage } from "../views/notebook/DraftTabs.ts";

/** A document by the names a person knows. */
export const Visit = Schema.Struct({
  host: Schema.String,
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

const same = (a: Visit, b: Visit) => a.host === b.host && a.document === b.document;

/** The document `notebook` of a host as a {@link Visit}. */
export const visitOf = (
  host: string,
  notebook: { readonly name: string; readonly path: string | null },
): Visit => ({ host, document: notebook.path ?? notebook.name });

/** Reads what the launcher remembers. */
export const ReadKept = Command.make("ReadKept", { args: {} }, () => sharing(read));

/** Remembers that a document was opened. */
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
