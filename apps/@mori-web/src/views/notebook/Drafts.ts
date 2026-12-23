/**
 * The code people typed into cells and have not sent, by notebook.
 *
 * {@link Drafts} is hosted by the app, so a draft outlives the view it was typed in:
 * changing a pane's view, closing the pane or opening another notebook keeps it, and
 * two panes on one notebook show the same text. A draft goes once its code is on the
 * host or someone discards it. The draft of a cell another client deleted stays until
 * the person adds it back as a new cell or discards it.
 *
 * @module
 */
import { Component, UiSchema } from "effect/ui";
import * as Notebook from "@mori/view/Notebook";
import { Schema } from "effect";

/** Code typed into a cell and not sent yet. */
export const Draft = Schema.Struct({
  code: Schema.String,
  /** The cell's etag when the draft began, which its edit names as the precondition. */
  base: Schema.String,
  /** Set when another client's change made the draft's edit fail. */
  conflict: Schema.Boolean,
  /** How the cell was labelled, to name the draft once the cell is gone. */
  label: Schema.String,
  /** The cell above this one, below which it goes when it is added back. */
  after: Schema.NullOr(Schema.String),
});
export type Draft = typeof Draft.Type;

/** One notebook's drafts by cell id. A `Map`, so an id such as `constructor` is just a key. */
export type CellDrafts = ReadonlyMap<string, Draft>;

const keyOf = ({ host, notebook }: Notebook.Target) => JSON.stringify([host, notebook]);

export const DraftsMessage = UiSchema.TaggedEnum({
  /** Someone typed `draft` into a cell, or its edit was refused and it was rebased. */
  KeptDraft: { target: Notebook.Target, cell: Schema.String, draft: Draft },
  /** The host has a cell's code, or someone discarded it. */
  DroppedDrafts: { target: Notebook.Target, cells: Schema.Array(Schema.String) },
});

/** Holds every notebook's drafts for the views below the app. */
export const Drafts = Component.define({
  name: "Drafts",
  model: Schema.Struct({
    notebooks: Schema.ReadonlyMap(
      Schema.String,
      Schema.ReadonlyMap(Schema.String, Draft),
    ),
  }),
  message: DraftsMessage,
  shares: {
    value: ({ model }) => model.notebooks,
    receives: ["KeptDraft", "DroppedDrafts"],
  },
}).make({
  init: () => ({ notebooks: new Map<string, CellDrafts>() }),
  update: {
    KeptDraft: ($, { target, cell, draft }) => {
      const key = keyOf(target);
      const drafts = new Map($.model.notebooks.get(key)).set(cell, draft);

      return { notebooks: new Map($.model.notebooks).set(key, drafts) };
    },
    DroppedDrafts: ($, { target, cells }) => {
      const key = keyOf(target);
      const drafts = new Map($.model.notebooks.get(key));
      const notebooks = new Map($.model.notebooks);
      for (const cell of cells) {
        drafts.delete(cell);
      }
      if (drafts.size === 0) {
        notebooks.delete(key);
      } else {
        notebooks.set(key, drafts);
      }

      return { notebooks };
    },
  },
});

const none: CellDrafts = new Map();

/** The drafts of `target` in what {@link Drafts} shares. */
export const of = (
  notebooks: ReadonlyMap<string, CellDrafts>,
  target: Notebook.Target,
): CellDrafts => notebooks.get(keyOf(target)) ?? none;
