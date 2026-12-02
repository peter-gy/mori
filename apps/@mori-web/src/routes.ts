/**
 * The web app's routes.
 *
 * @module
 */
import { Route } from "@effect/ui";
import { Schema } from "effect";

const selection = {
  panes: Schema.optional(Schema.String),
  cell: Schema.optional(Schema.String),
};

export const AppRoute = Route.union({
  Launcher: Route.make("/"),
  /**
   * One notebook in side-by-side panes. `panes` lists each pane's view id, and
   * `cell` is the selection every pane shares.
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

/** A workspace route, the pane layout of `from` carried over when given. */
export const workspace = (host: string, notebook: string, panes?: string): AppRoute =>
  AppRoute.Workspace({
    params: { host, notebook },
    search: { panes },
  });
