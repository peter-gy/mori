/**
 * The web app's browser entry: registers the views and mounts the app.
 *
 * @module
 */
import "@mori/design/style.css";
import "./app.css";
import "@mori/render/style.css";
import * as Sheets from "@mori/design/Sheets";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import * as Gateway from "@mori/view/Gateway";
import type * as View from "@mori/view/View";
import { Effect, Layer } from "effect";
import * as App from "./App.ts";
import * as Frame from "./components/Frame.ts";
import * as Early from "./Early.ts";
import { AppRoute } from "./routes.ts";
import * as Canvases from "./views/canvas/CanvasChanges.ts";
import { stored } from "./views/notebook/DraftTabs.ts";
import * as Sent from "./views/notebook/Sent.ts";
import {
  notebook,
  inputs,
  results,
  canvas,
  database,
  graph,
  runs,
  variables,
} from "./views/registry.ts";

const launchKey = App.takeLaunchKey();

const views = [
  notebook,
  inputs,
  results,
  canvas,
  database,
  graph,
  runs,
  variables,
] as const;
const Web = App.make<View.Requirements<(typeof views)[number]>>(views);

const root = document.getElementById("root");

if (root === null) {
  throw new Error("index.html has no #root element");
}

const Main = BrowserHost.mount(
  Web,
  Effect.all({
    route: Router.currentRoute(AppRoute),
    initialLaunchKey: Effect.succeed(launchKey),
    initialRoom: Effect.sync(Frame.current),
    initialDrafts: stored,
    initialCanvases: Canvases.stored,
    initialSent: Sent.stored,
  }),
  root,
).pipe(
  Layer.merge(Sheets.layer),
  Layer.provide([
    BrowserRouter.layer({ routes: AppRoute }),
    Gateway.layerBrowser({ fetch: Early.fetch }),
  ]),
);

Layer.launch(Main).pipe(Effect.runFork);
