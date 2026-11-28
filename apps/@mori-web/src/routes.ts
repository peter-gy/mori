/**
 * The web app's routes.
 *
 * @module
 */
import { Route } from "@effect/ui";
import { Effect, Schema } from "effect";

/** The views a workspace opens with. */
export const defaultPanes = "notebook,graph";

export const AppRoute = Route.union({
  Launcher: Route.make("/"),
  /**
   * One notebook in side-by-side panes. `panes` lists each pane's view id, and
   * `cell` is the selection every pane shares.
   */
  Workspace: Route.make("/h/:host/n/:notebook", {
    params: { host: Schema.String, notebook: Schema.String },
    search: {
      panes: Schema.String.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(defaultPanes)),
      ),
      cell: Schema.optional(Schema.String),
    },
  }),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;

/** A workspace route, the pane layout of `from` carried over when given. */
export const workspace = (host: string, notebook: string, panes?: string): AppRoute =>
  AppRoute.Workspace({
    params: { host, notebook },
    search: { panes: panes ?? defaultPanes },
  });
