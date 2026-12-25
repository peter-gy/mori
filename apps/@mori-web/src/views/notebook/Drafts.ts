/**
 * The code people typed into cells and have not sent, by notebook.
 *
 * {@link Drafts} is hosted by the app, so a draft outlives the view it was typed in:
 * changing a pane's view, closing the pane or opening another notebook keeps it, and
 * two panes on one notebook show the same text. A draft goes once its code is on the
 * host or someone discards it. The draft of a cell another client deleted stays until
 * the person adds it back as a new cell or discards it.
 *
 * The provider keeps every change with `DraftTabs.ts` and starts from what the tab kept, so
 * a reload or a crash of the tab brings the drafts back, and each tab has its own. The
 * drafts of a tab that closed are offered in the next one that opens their notebook. The
 * router saves none of them with its history entries, whose copy would bring back a draft
 * that was sent or discarded since. While closing the page would lose them, the browser
 * asks first.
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
import { Command, Component, UiSchema } from "effect/ui";
import * as EditPlan from "@mori/clients/Edit";
import * as Notebook from "@mori/view/Notebook";
import * as TabStorage from "@mori/view/TabStorage";
import { Effect, Schema } from "effect";
import { askBeforeUnload } from "../../components/BeforeUnload.ts";
import { Draft, Offer, Stored, none } from "./Draft.ts";
import type { Kept } from "./Draft.ts";
import * as DraftEdits from "./DraftEdits.ts";
import { DraftTabs } from "./DraftTabs.ts";

export { Draft, Stored } from "./Draft.ts";

/** One notebook's drafts by cell id. A `Map`, so an id such as `constructor` is just a key. */
export type CellDrafts = ReadonlyMap<string, Draft>;

/** Where a person finds a notebook: at a host under an id, or at its source locator. */
export const Address = Schema.Union([
  Notebook.Target,
  Schema.Struct({ source: Schema.String }),
]);
export type Address = typeof Address.Type;

/** What {@link Drafts} shares. Read it with {@link of} and {@link at}. */
export interface Shared extends Stored {
  /** Drafts of closed tabs that this one offers to bring back. */
  readonly offers: ReadonlyArray<Offer>;
}

/** Keeps the drafts for the tab, and answers whether they outlive it. */
export class StoreDrafts extends Command.Service<StoreDrafts>()(
  "web/notebook/StoreDrafts",
  { args: { drafts: Stored }, success: Schema.Boolean },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      DraftTabs,
      (tabs) =>
        ({ drafts }) =>
          tabs.keep(drafts),
    ),
  );
}

/** Takes over the drafts that closed tabs left at a notebook's places. */
export class TakeOffers extends Command.Service<TakeOffers>()(
  "web/notebook/TakeOffers",
  { args: { places: Schema.Array(Schema.String) }, success: Schema.Array(Offer) },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      DraftTabs,
      (tabs) =>
        ({ places }) =>
          tabs.take(places),
    ),
  );
}

/** Drops the offers someone dealt with. */
export class SettleOffers extends Command.Service<SettleOffers>()(
  "web/notebook/SettleOffers",
  { args: { ids: Schema.Array(Schema.String) } },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      DraftTabs,
      (tabs) =>
        ({ ids }) =>
          tabs.settle(ids),
    ),
  );
}

const keyOf = ({ host, notebook }: Notebook.Target) => JSON.stringify([host, notebook]);

const placeOf = ({ sources }: Stored, target: Notebook.Target) =>
  sources.get(keyOf(target)) ?? keyOf(target);

/** A cell of an open notebook, as much as it takes to know it again. */
export const Seen = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  etag: Schema.String,
  code: Schema.NullOr(Schema.String),
});
type Seen = typeof Seen.Type;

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
  /** A notebook that opens no more shows what is left of it. */
  LookedForOffers: { address: Address },
  /** What closed tabs left at a notebook's places is here. */
  TookOffers: {
    places: Schema.Array(Schema.String),
    offers: Schema.Array(Offer),
    /** The code the notebook's cells hold, which nobody needs to bring back. */
    codes: Schema.Array(Schema.String),
  },
  /** Someone wants a closed tab's draft back in its cell. */
  RestoredOffer: {
    target: Notebook.Target,
    offer: Schema.String,
    cells: Schema.Array(Seen),
  },
  DiscardedOffer: { offer: Schema.String },
});
type DraftsMessage = typeof DraftsMessage.Type;

/**
 * Gives the drafts typed in an earlier notebook at this place to the cells of the one
 * `typedIn` names. A draft whose cell is gone gets an id of its own, so it never
 * replaces a cell that took the old one.
 */
const reopened = (
  drafts: ReadonlyMap<string, Kept>,
  typedIn: string,
  cells: ReadonlyArray<Seen>,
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
  drafts: ReadonlyMap<string, Kept> | undefined,
  cell: string,
  draft: Kept,
) => {
  const next = new Map(drafts);
  const waiting = next.get(cell);
  if (waiting !== undefined && waiting.typedIn !== draft.typedIn) {
    next.set(EditPlan.cellId(), waiting);
  }

  return next.set(cell, draft);
};

/** What a reload needs: every draft, and the places that have one. */
const toStore = ({ notebooks, sources }: Stored): Stored => ({
  notebooks,
  sources: new Map([...sources].filter(([, source]) => notebooks.has(source))),
});

const DraftsDef = Component.define({
  name: "Drafts",
  props: Schema.Struct({
    /** Reads the drafts the tab keeps, which the provider starts from. */
    stored: Schema.optional(TabStorage.Reader<Stored>()),
  }),
  model: Schema.Struct({
    ...Stored.fields,
    offers: Schema.Array(Offer),
    /** Whether the latest drafts outlive the tab. */
    stored: Schema.Boolean,
  }),
  message: DraftsMessage,
  restore: false,
  shares: {
    value: ({ model: { notebooks, sources, offers } }): Shared => ({
      notebooks,
      sources,
      offers,
    }),
    receives: [
      "KeptDraft",
      "DroppedDrafts",
      "PlacedNotebook",
      "ReopenedNotebook",
      "LookedForOffers",
      "RestoredOffer",
      "DiscardedOffer",
    ],
  },
});

/** The drafts after a message, apart from storing them. */
const next = (
  { notebooks, sources }: Stored,
  message: Extract<
    DraftsMessage,
    {
      readonly _tag:
        | "KeptDraft"
        | "DroppedDrafts"
        | "PlacedNotebook"
        | "ReopenedNotebook";
    }
  >,
): Stored => {
  const { target } = message;
  const key = keyOf(target);
  const place = placeOf({ notebooks, sources }, target);
  const drafts = notebooks.get(place);
  const withDrafts = (
    at: string,
    kept: ReadonlyMap<string, Kept>,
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
          [...typed].reduce<ReadonlyMap<string, Kept>>(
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

/** The cell of an open notebook that an offer was typed in, if it is there. */
const homeOf = (target: Notebook.Target, offer: Offer, cells: ReadonlyArray<Seen>) => {
  const { cell, draft } = offer;
  return draft.typedIn === keyOf(target) && cells.some(({ id }) => id === cell)
    ? cell
    : DraftEdits.homes(
        new Map([[cell, { base: draft.base, name: draft.was.name ?? "_" }]]),
        cells,
        new Set(),
      ).get(cell);
};

const settle = (ids: ReadonlyArray<string>) =>
  SettleOffers.make({ ids }).pipe(Command.asNoop);

const stored = Command.map((taken: boolean) =>
  DraftsMessage.StoredDrafts({ stored: taken }),
);

/** Takes over what closed tabs left at `places` of a notebook that holds `codes`. */
const take = (places: ReadonlyArray<string>, codes: ReadonlyArray<string> = []) =>
  TakeOffers.make({ places }).pipe(
    Command.map((offers) => DraftsMessage.TookOffers({ places, offers, codes })),
  );

/** Holds every notebook's drafts for the views below the app. */
export const Drafts = DraftsDef.make({
  init: ($) => {
    const drafts = $.props.stored?.() ?? none;
    return $.set({ ...drafts, offers: [], stored: false }).run(
      StoreDrafts.make({ drafts }).pipe(stored),
    );
  },
  update: ($, message) => {
    const { notebooks, offers } = $.model;
    const keep = (drafts: Stored) => {
      const step = $.evolve(drafts);
      return drafts.notebooks === notebooks
        ? step
        : step.run(StoreDrafts.make({ drafts: toStore(drafts) }).pipe(stored));
    };
    switch (message._tag) {
      case "StoredDrafts":
        return $.evolve({ stored: message.stored });
      case "LookedForOffers": {
        const { address } = message;
        return $.run(
          take(
            "source" in address
              ? [address.source]
              : [...new Set([placeOf($.model, address), keyOf(address)])],
          ),
        );
      }
      case "TookOffers": {
        const { places, codes } = message;
        const landed = message.offers.filter(({ draft }) => codes.includes(draft.code));
        const step = $.evolve({
          offers: [
            ...offers.filter(({ place }) => !places.includes(place)),
            ...message.offers.filter((offer) => !landed.includes(offer)),
          ],
        });
        return landed.length === 0
          ? step
          : step.run(settle(landed.map(({ id }) => id)));
      }
      case "DiscardedOffer":
        return $.evolve({
          offers: offers.filter(({ id }) => id !== message.offer),
        }).run(settle([message.offer]));
      case "RestoredOffer": {
        const { target, cells } = message;
        const offer = offers.find(({ id }) => id === message.offer);
        if (offer === undefined || !hasRoom($.model, target, offer, cells)) {
          return $.model;
        }
        // A draft whose cell is gone gets an id of its own, and the notebook offers it.
        const cell = homeOf(target, offer, cells) ?? EditPlan.cellId();
        return keep(
          next($.model, DraftsMessage.KeptDraft({ target, cell, draft: offer.draft })),
        )
          .evolve({ offers: offers.filter(({ id }) => id !== offer.id) })
          .run(settle([offer.id]));
      }
      case "ReopenedNotebook": {
        const { target, cells } = message;
        return keep(next($.model, message)).run(
          take(
            [...new Set([placeOf($.model, target), keyOf(target)])],
            cells.flatMap(({ code }) => (code === null ? [] : [code])),
          ),
        );
      }
      default:
        return keep(next($.model, message));
    }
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

/** The drafts of closed tabs that belong to the notebook at `address`. */
export const offersAt = (
  { offers, ...shared }: Shared,
  address: Address,
): ReadonlyArray<Offer> => {
  const places =
    "source" in address ? [address.source] : [placeOf(shared, address), keyOf(address)];
  return offers.filter(({ place }) => places.includes(place));
};

/** Whether the cell an offer was typed in has no other unsent code. */
export function hasRoom(
  shared: Shared,
  target: Notebook.Target,
  offer: Offer,
  cells: ReadonlyArray<Seen>,
): boolean {
  const home = homeOf(target, offer, cells);
  return home === undefined || !of(shared, target).has(home);
}
