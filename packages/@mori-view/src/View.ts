/**
 * The contract between a custom client view and the app that hosts it.
 *
 * A view is an `effect/ui` component that renders one notebook. The app passes it
 * {@link Props}: which notebook, and which cell is selected across every pane. The
 * view reads the notebook from `Notebook.Live` and emits {@link Events} when the user
 * selects a cell, so selecting in one view highlights the cell in all of them, or asks
 * to open a cell in another view. Any
 * view that keeps to this contract can be registered next to the built-in ones.
 * Its metadata also determines when the app offers it and how it opens by default.
 *
 * @example
 * ```ts
 * import { Html } from "effect/ui/html";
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
import type { Component } from "effect/ui";
import { UiSchema } from "effect/ui";
import { Schema } from "effect";
import type { Target } from "./Notebook.ts";
import type { Snapshot } from "./Snapshot.ts";

/** What the app passes every view. */
export const Props = Schema.Struct({
  /** The host's gateway id. */
  host: Schema.String,
  notebook: Schema.String,
  /** The cell selected in any pane, or null. */
  selected: Schema.NullOr(Schema.String),
  /**
   * Where in the view the person is, in the view's own words, such as an open relation.
   * The app keeps it in the address, and leaves it out while the view shows its start.
   */
  place: Schema.optional(Schema.String),
});
export type Props = typeof Props.Type;

/** What a view tells the app. */
export const Events = UiSchema.TaggedEnum({
  /** Asks for `cell` to become the shared selection, or for none with null. */
  Selected: { cell: Schema.NullOr(Schema.String) },
  /**
   * Asks the workspace to show `cell` in the view `view`, such as `notebook`, and to
   * select it. A workspace that shows no pane of that view opens one.
   */
  Opened: { cell: Schema.String, view: Schema.String },
  /**
   * Asks the app to go to `place` in this view, or back to its start with null. The view
   * goes there once its props say so, also when the browser's Back leads there.
   */
  Placed: { place: Schema.NullOr(Schema.String) },
});
export type Events = typeof Events.Type;

const Retained = Schema.Literals(["bindings", "prompts"]);
const Preference = Schema.Union([
  Schema.Struct({ operation: Schema.String }),
  Schema.Struct({ retained: Retained }),
]);
const DefaultPane = Schema.Struct({
  slot: Schema.Literals(["primary", "companion"]),
  priority: Schema.optional(Schema.Number),
  /** A preference applies when any condition matches. Omit conditions for a fallback. */
  when: Schema.optional(Schema.Array(Preference)),
});

/** The registration fields that catalog and workspace menus can read before mounting a view. */
export const Info = Schema.Struct({
  /** Stable across releases, since it appears in URLs, such as `graph`. */
  id: Schema.String,
  /** The name in the view picker, such as `Graph`. */
  title: Schema.String,
  /** One sentence about what the view shows. */
  description: Schema.String,
  /** An icon name from `@mori/design`, such as `graph`. */
  icon: Schema.String,
  /** Operations required to read the view. Omit for a view that reads the notebook stream. */
  readOperations: Schema.optional(Schema.Array(Schema.String)),
  /** A candidate for a default workspace slot. Higher priority wins within a slot. */
  defaultPane: Schema.optional(DefaultPane),
  /** A pane that can share less horizontal space in a two-pane workspace. */
  width: Schema.optional(Schema.Literal("compact")),
});
export type Info = typeof Info.Type;

/** A view the app can place in a pane. */
export interface View<R = never> extends Info {
  readonly component:
    | Component.Mountable<Props, Events, R>
    | Component.Lazy<Props, Events, R>;
}

/** The services a view, or a union of views, requires. */
export type Requirements<V> = V extends View<infer R> ? R : never;

/** Defines a view, keeping the services its component requires. */
export const define = <R>(view: View<R>): View<R> => view;

/**
 * Capabilities from a catalog entry or notebook snapshot.
 *
 * A catalog entry advertises operations. A snapshot also supplies retained records.
 */
export interface Notebook extends Pick<Snapshot, "operations"> {
  /** Binding records known to the live snapshot. */
  readonly bindings?: Snapshot["bindings"];
  /** Pending execution prompts known to the live snapshot. */
  readonly prompts?: Snapshot["prompts"];
}

/** Checks an operation independently of whether a view is readable. */
export const permits = (notebook: Notebook, operation: string): boolean =>
  notebook.operations.includes(operation);

/** Whether a view can read its data with the notebook's advertised operations. */
export function available(view: Info, notebook: Notebook | undefined): boolean {
  return (view.readOperations ?? []).every(
    (operation) => notebook !== undefined && permits(notebook, operation),
  );
}

/**
 * Selects an available primary view and optional companion.
 *
 * Ties follow registration order. If no primary is declared, the first available
 * view opens. A preference for retained records waits for a notebook snapshot.
 */
export function defaults<V extends Info>(
  views: ReadonlyArray<V>,
  notebook: Notebook | undefined,
): ReadonlyArray<V> {
  const choices = views.filter((view) => available(view, notebook));
  const preferred = choices
    .flatMap((view) => {
      const placement = view.defaultPane;
      if (placement === undefined) {
        return [];
      }
      const matches = placement.when?.some(
        (condition) =>
          notebook !== undefined &&
          ("operation" in condition
            ? permits(notebook, condition.operation)
            : (notebook[condition.retained]?.length ?? 0) > 0),
      );

      return matches === false ? [] : [{ view, placement }];
    })
    .sort((a, b) => (b.placement.priority ?? 0) - (a.placement.priority ?? 0));
  const primary =
    preferred.find(({ placement }) => placement.slot === "primary")?.view ?? choices[0];
  const companion = preferred.find(
    ({ placement, view }) => placement.slot === "companion" && view !== primary,
  )?.view;
  return [primary, companion].filter((view) => view !== undefined);
}

/** The notebook a view's props name. */
export const target = (props: Props): Target => ({
  host: props.host,
  notebook: props.notebook,
});
