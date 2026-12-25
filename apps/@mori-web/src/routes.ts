/**
 * The web app's routes.
 *
 * @module
 */
import { Route } from "effect/ui";
import { Schema } from "effect";

const selection = {
  panes: Schema.optional(Schema.String),
  cell: Schema.optional(Schema.String),
  view: Schema.optional(Schema.String),
  sheet: Schema.optional(Schema.String),
  at: Schema.optional(Schema.String),
};

export const AppRoute = Route.union({
  Launcher: Route.make("/"),
  /**
   * One notebook in side-by-side panes. `panes` lists each pane's view id, and
   * `cell` is the selection every pane shares.
   *
   * A compact window has room for one view. It shows `view`, or the first of `panes`,
   * and `sheet` names the view that lies over it. Neither changes `panes`, so the
   * address opens the same panes in a wide window.
   *
   * `at` is a place in a view, as {@link placeAt} writes it.
   */
  Workspace: Route.make("/h/:host/n/:notebook", {
    params: { host: Schema.String, notebook: Schema.String },
    search: selection,
  }),
  SavedWorkspace: Route.make("/source/:source", {
    params: { source: Schema.String },
    search: selection,
  }),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;

/** A workspace address and its pane selection. */
export const WorkspaceRoute = AppRoute.subset(["Workspace", "SavedWorkspace"]);
export type WorkspaceRoute = typeof WorkspaceRoute.Type;

/** The `at` of a place in the view `view`, such as `database:"main"."trips"`. */
export const placeAt = (view: string, place: string) => `${view}:${place}`;

/** The place the address names in the view `view`, if it names one there. */
export const placeIn = ({ search: { at } }: WorkspaceRoute, view: string) =>
  at?.startsWith(`${view}:`) === true ? at.slice(view.length + 1) : undefined;

/** A notebook's address, with the panes and the compact window's view when given. */
export const workspace = (
  host: string,
  notebook: string,
  shown: {
    readonly panes?: string | undefined;
    readonly view?: string | undefined;
  } = {},
): AppRoute =>
  AppRoute.Workspace({
    params: { host, notebook },
    search: { panes: shown.panes, view: shown.view },
  });
