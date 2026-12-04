/**
 * The web app's browser entry: registers the views and mounts the app.
 *
 * @module
 */
import "@mori/design/style.css";
import "./app.css";
import "@mori/render/style.css";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import * as Gateway from "@mori/view/Gateway";
import type * as View from "@mori/view/View";
import { Effect, Layer } from "effect";
import * as App from "./App.ts";
import { AppRoute } from "./routes.ts";
import {
  notebook,
  inputs,
  results,
  canvas,
  database,
  graph,
  flow,
  lineage,
  runs,
  variables,
  freshness,
} from "./views/registry.ts";

const launchKey = App.takeLaunchKey();

const views = [
  notebook,
  inputs,
  results,
  canvas,
  database,
  graph,
  flow,
  lineage,
  runs,
  variables,
  freshness,
] as const;
const Web = App.make<View.Requirements<(typeof views)[number]>>(views);

const root = document.getElementById("root");

if (root === null) {
  throw new Error("index.html has no #root element");
}

const Main = BrowserHost.mount(
  Web,
  Effect.map(Router.currentRoute(AppRoute), (route) => ({
    route,
    initialLaunchKey: launchKey,
  })),
  root,
).pipe(
  Layer.provide([BrowserRouter.layer({ routes: AppRoute }), Gateway.layerBrowser]),
);

Layer.launch(Main).pipe(Effect.runFork);
