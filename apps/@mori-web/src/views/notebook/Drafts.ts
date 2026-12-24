/**
 * The code people typed into cells and have not sent, by notebook.
 *
 * {@link Drafts} is hosted by the app, so a draft outlives the view it was typed in:
 * changing a pane's view, closing the pane or opening another notebook keeps it, and
 * two panes on one notebook show the same text. A draft goes once its code is on the
 * host or someone discards it. The draft of a cell another client deleted stays until
 * the person adds it back as a new cell or discards it.
 *
 * The provider stores every change in the tab's session storage and starts from what is
 * there, so a reload or a crash of the tab brings the drafts back, and each tab has its
 * own. The router saves none of them with its history entries, whose copy would bring
 * back a draft that was sent or discarded since. While the browser refuses to store
 * them, closing the page asks first.
 *
 * A draft also outlives the process that served its notebook. A host that starts again
 * gives the notebook a new id, so a notebook's drafts are kept under the source locator
 * of its file, which {@link DraftsMessage} `PlacedNotebook` names, and under its host
 * and id only while it has none. Cells without a name can get new ids too, so
 * `ReopenedNotebook` finds each earlier draft's cell again by what the cell held, as
 * `DraftEdits.ts` decides.
 *
 * @module
 */
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import * as EditPlan from "@mori/clients/Edit";
import * as Notebook from "@mori/view/Notebook";
import { Context, Effect, Option, Schema, Stream } from "effect";
import * as DraftEdits from "./DraftEdits.ts";

/** Code typed into a cell and not sent yet. */
export const Draft = Schema.Struct({
  code: Schema.String,
  /** The code the draft was typed over, or null when the host withheld it. */
  from: Schema.NullOr(Schema.String),
  /** The cell's etag when the draft began, or the one the host held as it refused it. */
  base: Schema.String,
  /** Set when another client's change made the draft's edit fail. */
  conflict: Schema.Boolean,
  /** The cell when the draft began, whose name and settings it gets when it is added back. */
  was: EditPlan.NewCell,
  /** How the cell was labelled, to name the draft once the cell is gone. */
  label: Schema.String,
  /** The cell above this one, below which it goes when it is added back. */
  after: Schema.NullOr(Schema.String),
});
export type Draft = typeof Draft.Type;

/** One notebook's drafts by cell id. A `Map`, so an id such as `constructor` is just a key. */
export type CellDrafts = ReadonlyMap<string, Draft>;

/** Where a person finds a notebook: at a host under an id, or at its source locator. */
export const Address = Schema.Union([
  Notebook.Target,
  Schema.Struct({ source: Schema.String }),
]);
export type Address = typeof Address.Type;

/** A draft with the notebook it was typed in, as {@link keyOf} names it. */
const Kept = Schema.Struct({ ...Draft.fields, typedIn: Schema.String });

/** The drafts of every notebook, as the tab stores them. */
export const Stored = Schema.Struct({
  /** Drafts by the locator of their notebook, or by its target while it has none. */
  notebooks: Schema.ReadonlyMap(Schema.String, Schema.ReadonlyMap(Schema.String, Kept)),
  /** The locator of each open notebook's file, by target. */
  sources: Schema.ReadonlyMap(Schema.String, Schema.String),
});
/** What {@link Drafts} shares. Read it with {@link of} and {@link at}. */
export type Shared = typeof Stored.Type;

const none: Shared = { notebooks: new Map(), sources: new Map() };

/** The storage that outlives the page but not the tab, or undefined where it is blocked. */
export const TabStorage = Context.Reference<
  Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined
>("web/notebook/TabStorage", {
  defaultValue: () => {
    try {
      return globalThis.sessionStorage;
    } catch {
      return undefined;
    }
  },
});

const storageKey = "mori-web-drafts";
const StoredJson = Schema.fromJsonString(Schema.toCodecJson(Stored));

/** The drafts the tab stored before the page loaded. */
export const stored = Effect.map(TabStorage, (storage): Shared => {
  try {
    return Option.getOrElse(
      Schema.decodeUnknownOption(StoredJson)(storage?.getItem(storageKey)),
      () => none,
    );
  } catch {
    return none;
  }
});

/** Stores the drafts for the tab, and answers whether the browser took them. */
export class StoreDrafts extends Command.Service<StoreDrafts>()(
  "web/notebook/StoreDrafts",
  { args: { drafts: Stored }, success: Schema.Boolean },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      TabStorage,
      (storage) =>
        ({ drafts }) =>
          Effect.sync(() => {
            try {
              if (drafts.notebooks.size === 0) {
                storage?.removeItem(storageKey);
              } else {
                storage?.setItem(storageKey, Schema.encodeSync(StoredJson)(drafts));
              }
              return drafts.notebooks.size === 0 || storage !== undefined;
            } catch {
              return false;
            }
          }),
    ),
  );
}

const ask = (event: BeforeUnloadEvent) => event.preventDefault();

/** Makes the browser ask before the page goes, for as long as it runs. */
const askBeforeUnload = Subscription.make(
  "ask-before-unload",
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => globalThis.addEventListener("beforeunload", ask)),
      () => Effect.sync(() => globalThis.removeEventListener("beforeunload", ask)),
    ),
  ),
);

const keyOf = ({ host, notebook }: Notebook.Target) => JSON.stringify([host, notebook]);

const placeOf = ({ sources }: Shared, target: Notebook.Target) =>
  sources.get(keyOf(target)) ?? keyOf(target);

/** A cell of a reopened notebook, as much as it takes to know it again. */
const Seen = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  etag: Schema.String,
});

export const DraftsMessage = UiSchema.TaggedEnum({
  /** Someone typed `draft` into a cell, or its edit was refused and it was rebased. */
  KeptDraft: { target: Notebook.Target, cell: Schema.String, draft: Draft },
  /** The host has a cell's code, or someone discarded it. */
  DroppedDrafts: { target: Notebook.Target, cells: Schema.Array(Schema.String) },
  /** The gateway named the source locator of a notebook. */
  PlacedNotebook: { target: Notebook.Target, source: Schema.String },
  /** A notebook's cells arrived, so drafts typed before its host restarted find theirs. */
  ReopenedNotebook: { target: Notebook.Target, cells: Schema.Array(Seen) },
  /** The browser took the drafts to store, or refused them. */
  StoredDrafts: { stored: Schema.Boolean },
});
type DraftsMessage = typeof DraftsMessage.Type;

/**
 * Gives the drafts typed in an earlier notebook at this place to the cells of the one
 * `typedIn` names. A draft whose cell is gone gets an id of its own, so it never
 * replaces a cell that took the old one.
 */
const reopened = (
  drafts: ReadonlyMap<string, typeof Kept.Type>,
  typedIn: string,
  cells: ReadonlyArray<typeof Seen.Type>,
) => {
  const next = new Map([...drafts].filter(([, draft]) => draft.typedIn === typedIn));
  const earlier = [...drafts].filter(([, draft]) => draft.typedIn !== typedIn);
  const homes = DraftEdits.homes(
    new Map(
      earlier.map(([id, { base, was }]) => [id, { base, name: was.name ?? "_" }]),
    ),
    cells,
    new Set(next.keys()),
  );
  for (const [id, draft] of earlier) {
    next.set(homes.get(id) ?? EditPlan.cellId(), { ...draft, typedIn });
  }

  return next;
};

/**
 * `drafts` with `draft` under `cell`. A draft from before the host restarted that still
 * waits under this id moves to an id of its own, since the two may be different cells.
 */
const put = (
  drafts: ReadonlyMap<string, typeof Kept.Type> | undefined,
  cell: string,
  draft: typeof Kept.Type,
) => {
  const next = new Map(drafts);
  const waiting = next.get(cell);
  if (waiting !== undefined && waiting.typedIn !== draft.typedIn) {
    next.set(EditPlan.cellId(), waiting);
  }

  return next.set(cell, draft);
};

/** What a reload needs: every draft, and the places that have one. */
const toStore = ({ notebooks, sources }: Shared): Shared => ({
  notebooks,
  sources: new Map([...sources].filter(([, source]) => notebooks.has(source))),
});

const DraftsDef = Component.define({
  name: "Drafts",
  props: Schema.Struct({
    /** The drafts the tab stored before the page loaded. */
    initial: Schema.optional(Stored),
  }),
  model: Schema.Struct({
    ...Stored.fields,
    /** Whether the browser took the latest drafts to store. */
    stored: Schema.Boolean,
  }),
  message: DraftsMessage,
  restore: false,
  shares: {
    value: ({ model: { notebooks, sources } }): Shared => ({ notebooks, sources }),
    receives: ["KeptDraft", "DroppedDrafts", "PlacedNotebook", "ReopenedNotebook"],
  },
});

/** The drafts after a message, apart from storing them. */
const next = (
  { notebooks, sources }: Shared,
  message: Exclude<DraftsMessage, { readonly _tag: "StoredDrafts" }>,
): Shared => {
  const { target } = message;
  const key = keyOf(target);
  const place = placeOf({ notebooks, sources }, target);
  const drafts = notebooks.get(place);
  const withDrafts = (
    at: string,
    kept: ReadonlyMap<string, typeof Kept.Type>,
    from = notebooks,
  ) => {
    const changed = new Map(from);
    if (kept.size === 0) {
      changed.delete(at);
    } else {
      changed.set(at, kept);
    }
    return changed;
  };

  switch (message._tag) {
    case "KeptDraft":
      return {
        sources,
        notebooks: withDrafts(
          place,
          put(drafts, message.cell, { ...message.draft, typedIn: key }),
        ),
      };
    case "DroppedDrafts": {
      const dropped = new Set(message.cells);
      return {
        sources,
        notebooks: withDrafts(
          place,
          new Map(
            [...(drafts ?? [])].filter(
              ([cell, draft]) => draft.typedIn !== key || !dropped.has(cell),
            ),
          ),
        ),
      };
    }
    case "PlacedNotebook": {
      const { source } = message;
      const typed = notebooks.get(key);
      const placed = new Map(sources).set(key, source);
      if (typed === undefined) {
        return { notebooks, sources: placed };
      }
      const moved = new Map(notebooks);
      moved.delete(key);
      return {
        sources: placed,
        notebooks: withDrafts(
          source,
          [...typed].reduce<ReadonlyMap<string, typeof Kept.Type>>(
            (kept, [cell, draft]) => put(kept, cell, draft),
            notebooks.get(source) ?? new Map(),
          ),
          moved,
        ),
      };
    }
    case "ReopenedNotebook":
      return drafts?.values().some((draft) => draft.typedIn !== key) === true
        ? {
            sources,
            notebooks: withDrafts(place, reopened(drafts, key, message.cells)),
          }
        : { notebooks, sources };
  }
};

/** Holds every notebook's drafts for the views below the app. */
export const Drafts = DraftsDef.make({
  init: ($) => ({ ...($.props.initial ?? none), stored: true }),
  update: ($, message) => {
    if (message._tag === "StoredDrafts") {
      return $.evolve({ stored: message.stored });
    }
    const { notebooks, stored } = $.model;
    const drafts = next($.model, message);
    const step = $.evolve(drafts);

    return drafts.notebooks === notebooks
      ? step
      : step.run(
          StoreDrafts.make({ drafts: toStore(drafts) }).pipe(
            Command.map((taken) =>
              taken === stored
                ? Component.noop
                : DraftsMessage.StoredDrafts({ stored: taken }),
            ),
          ),
        );
  },
  subscriptions: ({ model }) => [
    !model.stored && model.notebooks.size > 0 && askBeforeUnload,
  ],
});

/**
 * The drafts for the cells of `target`.
 *
 * It leaves out drafts typed before the notebook's host restarted, until its cells
 * arrive and each draft finds its own.
 */
export const of = (shared: Shared, target: Notebook.Target): CellDrafts =>
  new Map(
    [...(shared.notebooks.get(placeOf(shared, target)) ?? [])].filter(
      ([, draft]) => draft.typedIn === keyOf(target),
    ),
  );

/** Every draft of the notebook at `address`, whichever of its hosts it was typed on. */
export const at = (shared: Shared, address: Address): CellDrafts =>
  shared.notebooks.get(
    "source" in address ? address.source : placeOf(shared, address),
  ) ?? new Map();
