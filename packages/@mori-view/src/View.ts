/**
 * The contract between a custom client view and the app that hosts it.
 *
 * A view is an `@effect/ui` component that renders one notebook. The app passes it
 * {@link Props}: which notebook, and which cell is selected across every pane. The
 * view reads the notebook from `Notebook.Live` and emits {@link Events} when the user
 * selects a cell, so selecting in one view highlights the cell in all of them. Any
 * view that keeps to this contract can be registered next to the built-in ones.
 *
 * @example
 * ```ts
 * import { Html } from "@effect/ui/html";
 * import { Schema } from "effect";
 * import * as Notebook from "@mori/view/Notebook";
 * import * as View from "@mori/view/View";
 *
 * const CellCount = Html.component({
 *   name: "CellCount",
 *   props: View.Props,
 *   model: Schema.Struct({}),
 *   message: Schema.Never,
 *   events: View.Events,
 *   queries: { notebook: { query: Notebook.Live, args: ({ props }) => View.target(props) } },
 * }).make({
 *   init: () => ({}),
 *   update: ($) => $.model,
 *   view: (h) => h.p(`${h.queries.notebook._tag}`),
 * });
 *
 * export default View.define({
 *   id: "count",
 *   title: "Count",
 *   description: "How many cells the notebook has",
 *   icon: "notebook",
 *   component: CellCount,
 * });
 * ```
 *
 * @module
 */
import type { Component } from "@effect/ui";
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";
import type { Target } from "./Notebook.ts";

/** What the app passes every view. */
export const Props = Schema.Struct({
  /** The host's gateway id. */
  host: Schema.String,
  notebook: Schema.String,
  /** The cell selected in any pane, or null. */
  selected: Schema.NullOr(Schema.String),
});
export type Props = typeof Props.Type;

/** What a view tells the app. */
export const Events = UiSchema.TaggedEnum({
  /** Asks for `cell` to become the shared selection, or for none with null. */
  Selected: { cell: Schema.NullOr(Schema.String) },
});
export type Events = typeof Events.Type;

/** A view the app can place in a pane. */
export interface View<R = never> {
  /** Stable across releases, since it appears in URLs, such as `graph`. */
  readonly id: string;
  /** The name in the view picker, such as `Graph`. */
  readonly title: string;
  /** One sentence about what the view shows. */
  readonly description: string;
  /** An icon name from `@mori/design`, such as `graph`. */
  readonly icon: string;
  readonly component:
    | Component.Mountable<Props, Events, R>
    | Component.Lazy<Props, Events, R>;
}

/** The services a view, or a union of views, requires. */
export type Requirements<V> = V extends View<infer R> ? R : never;

/** Defines a view, keeping the services its component requires. */
export const define = <R>(view: View<R>): View<R> => view;

/** The notebook a view's props name. */
export const target = (props: Props): Target => ({
  host: props.host,
  notebook: props.notebook,
});
