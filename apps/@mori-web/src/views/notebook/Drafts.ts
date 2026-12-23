/**
 * The code people typed into cells and have not sent, by notebook.
 *
 * {@link Drafts} is hosted by the app, so a draft outlives the view it was typed in:
 * changing a pane's view, closing the pane or opening another notebook keeps it, and
 * two panes on one notebook show the same text. A draft goes once its code is on the
 * host or someone discards it. The draft of a cell another client deleted stays until
 * the person adds it back as a new cell or discards it.
 *
 * A draft also outlives the process that served its notebook. A host that starts again
 * gives the notebook a new id, so a notebook's drafts are kept under the source locator
 * of its file, which {@link DraftsMessage} `PlacedNotebook` names, and under its host
 * and id only while it has none. Cells without a name can get new ids too, so
 * `ReopenedNotebook` finds each earlier draft's cell again by what the cell held.
 *
 * @module
 */
import { Component, UiSchema } from "effect/ui";
import * as EditPlan from "@mori/clients/Edit";
import * as Notebook from "@mori/view/Notebook";
import { Schema } from "effect";

/** Code typed into a cell and not sent yet. */
export const Draft = Schema.Struct({
  code: Schema.String,
  /** The cell's etag when the draft began, which its edit names as the precondition. */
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

const Model = Schema.Struct({
  /** Drafts by the locator of their notebook, or by its target while it has none. */
  notebooks: Schema.ReadonlyMap(Schema.String, Schema.ReadonlyMap(Schema.String, Kept)),
  /** The locator of each open notebook's file, by target. */
  sources: Schema.ReadonlyMap(Schema.String, Schema.String),
});
/** What {@link Drafts} shares. Read it with {@link of} and {@link at}. */
export type Shared = typeof Model.Type;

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
});

/**
 * Gives the drafts typed in an earlier notebook at this place to the cells of the one
 * `typedIn` names.
 *
 * An etag names a cell's code, name and settings, so an equal one finds the cell the
 * draft began from, whatever id it has now. A named cell that changed keeps its draft,
 * whose edit then fails as a conflict. A draft whose cell is gone gets an id of its own,
 * so it never replaces a cell that took the old one.
 */
const reopened = (
  drafts: ReadonlyMap<string, typeof Kept.Type>,
  typedIn: string,
  cells: ReadonlyArray<typeof Seen.Type>,
) => {
  const next = new Map([...drafts].filter(([, draft]) => draft.typedIn === typedIn));

  for (const [id, draft] of drafts) {
    if (draft.typedIn === typedIn) {
      continue;
    }
    const free = cells.filter((cell) => !next.has(cell.id));
    const equal = free.filter((cell) => cell.etag === draft.base);
    const found =
      equal.find((cell) => cell.id === id) ??
      (equal.length === 1 ? equal[0] : undefined) ??
      free.find((cell) => cell.name !== "_" && cell.name === draft.was.name);
    next.set(found?.id ?? EditPlan.cellId(), { ...draft, typedIn });
  }

  return next;
};

/** Holds every notebook's drafts for the views below the app. */
export const Drafts = Component.define({
  name: "Drafts",
  model: Model,
  message: DraftsMessage,
  shares: {
    value: ({ model }) => model,
    receives: ["KeptDraft", "DroppedDrafts", "PlacedNotebook", "ReopenedNotebook"],
  },
}).make({
  init: () => ({ notebooks: new Map(), sources: new Map() }),
  update: {
    KeptDraft: ($, { target, cell, draft }) => {
      const place = placeOf($.model, target);
      const drafts = new Map($.model.notebooks.get(place)).set(cell, {
        ...draft,
        typedIn: keyOf(target),
      });

      return $.evolve({
        notebooks: (notebooks) => new Map(notebooks).set(place, drafts),
      });
    },
    DroppedDrafts: ($, { target, cells }) => {
      const place = placeOf($.model, target);
      const drafts = new Map($.model.notebooks.get(place));
      const notebooks = new Map($.model.notebooks);
      for (const cell of cells) {
        if (drafts.get(cell)?.typedIn === keyOf(target)) {
          drafts.delete(cell);
        }
      }
      if (drafts.size === 0) {
        notebooks.delete(place);
      } else {
        notebooks.set(place, drafts);
      }

      return $.evolve({ notebooks });
    },
    PlacedNotebook: ($, { target, source }) => {
      const key = keyOf(target);
      const typed = $.model.notebooks.get(key);
      const notebooks = new Map($.model.notebooks);
      if (typed !== undefined) {
        notebooks.delete(key);
        notebooks.set(source, new Map([...(notebooks.get(source) ?? []), ...typed]));
      }

      return $.evolve({
        notebooks,
        sources: (sources) => new Map(sources).set(key, source),
      });
    },
    ReopenedNotebook: ($, { target, cells }) => {
      const place = placeOf($.model, target);
      const drafts = $.model.notebooks.get(place);
      if (
        drafts?.values().every((draft) => draft.typedIn === keyOf(target)) !== false
      ) {
        return $.model;
      }

      return $.evolve({
        notebooks: (notebooks) =>
          new Map(notebooks).set(place, reopened(drafts, keyOf(target), cells)),
      });
    },
  },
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
