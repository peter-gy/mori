/**
 * The shape of unsent code, as the page holds it and the browser stores it.
 *
 * @module
 */
import * as EditPlan from "@mori/clients/Edit";
import { Schema } from "effect";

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

/** A draft with the notebook it was typed in, by its target. */
export const Kept = Schema.Struct({ ...Draft.fields, typedIn: Schema.String });
export type Kept = typeof Kept.Type;

/** The drafts of every notebook, as the tab stores them. */
export const Stored = Schema.Struct({
  /** Drafts by the locator of their notebook, or by its target while it has none. */
  notebooks: Schema.ReadonlyMap(Schema.String, Schema.ReadonlyMap(Schema.String, Kept)),
  /** The locator of each open notebook's file, by target. */
  sources: Schema.ReadonlyMap(Schema.String, Schema.String),
});
export type Stored = typeof Stored.Type;

/** A draft of a tab that closed, which this one offers to bring back. */
export const Offer = Schema.Struct({
  id: Schema.String,
  /** The notebook's locator, or its target while it had none. */
  place: Schema.String,
  cell: Schema.String,
  draft: Kept,
});
export type Offer = typeof Offer.Type;

/** No drafts. */
export const none: Stored = { notebooks: new Map(), sources: new Map() };
