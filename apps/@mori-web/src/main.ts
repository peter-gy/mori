/**
 * The web app's browser entry: registers the views and mounts the app.
 *
 * @module
 */
import "@mori/design/style.css";
import "./app.css";
import "@mori/render/style.css";
import * as Popup from "@mori/design/Popup";
import * as Sheets from "@mori/design/Sheets";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import * as Gateway from "@mori/view/Gateway";
import type * as View from "@mori/view/View";
import { Effect, Layer } from "effect";
import * as App from "./App.ts";
import * as Frame from "./components/Frame.ts";
import * as KeptWork from "./components/KeptWork.ts";
import * as Early from "./Early.ts";
import { AppRoute } from "./routes.ts";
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
    hasWork: KeptWork.hasWork,
  }),
  root,
).pipe(
  Layer.merge(Popup.layer),
  Layer.provide([
    Sheets.layer(BrowserRouter.layer({ routes: AppRoute })),
    Gateway.layerBrowser({ fetch: Early.fetch }),
  ]),
);

// Running this file and mounting the app each take a phone a moment, so the browser gets
// a turn between the two.
setTimeout(() => Layer.launch(Main).pipe(Effect.runFork));
