/**
 * The render page's browser entry: hydrates the cell or frame the server rendered into
 * `#render`, or lays out a whole canvas, lets its frames load, and marks the page ready
 * to capture.
 *
 * The renderer loads this page into headless Chromium with the server's markup and
 * state in place, and answers only the page's own files and its tables' relation
 * queries. Frames load their documents from `srcdoc`, and nothing waits to come near,
 * so `data-ready` on the root element means the page shows everything it will.
 *
 * A canvas has no server markup: the web's Canvas view arranges it here, from the
 * notebook snapshot the renderer embeds in `#canvas`, as it does for a person.
 *
 * @module
 */
import "@mori/design/style.css";
import "@mori/render/style.css";
import { BrowserHost, HtmlHydrate } from "effect/ui/html";
import * as Calls from "@mori/agent/Calls";
import * as Approach from "@mori/render/Approach";
import * as Root from "@mori/render/Root";
import * as Gateway from "@mori/view/Gateway";
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Component } from "effect/ui";
import type { Renderer } from "effect/ui";
import { Effect, Layer, Schema, Stream } from "effect";
import * as Bridge from "./agent/Bridge.ts";
import * as Near from "./views/canvas/near.ts";

/** The state the server embedded with `HtmlServer.serializeState`. */
const decodeState = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const container = document.getElementById("render");
const shipped = document.getElementById("state")?.textContent;
const canvas = document.getElementById("canvas")?.textContent;

/** The notebook a canvas render shows. */
const CanvasPayload = Schema.fromJsonString(
  Schema.Struct({ target: Notebook.Target, snapshot: Snapshot.Snapshot }),
);

/** Resolves once every frame on the page has loaded and reported its height. */
const settled = Effect.callback<void>((resume) => {
  const check = () => {
    const pending = document.querySelectorAll(".media-frame:not([data-settled])");
    if (pending.length === 0) {
      resume(Effect.void);
    } else {
      timer = setTimeout(check, 25);
    }
  };
  let timer = setTimeout(check, 0);
  return Effect.sync(() => clearTimeout(timer));
});

const frames = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }),
);

/** Marks the page ready once it settled, or failed with `cause`. */
const finish = <E, R>(program: Effect.Effect<void, E, R>) =>
  program.pipe(
    Effect.andThen(settled),
    Effect.andThen(Effect.promise(() => document.fonts.ready)),
    Effect.andThen(frames),
    Effect.andThen(
      Effect.sync(() => {
        document.documentElement.dataset.ready = "true";
      }),
    ),
    Effect.andThen(Effect.never),
    Effect.provideService(Approach.Near, Approach.eager),
    Effect.provideService(Near.Whole, true),
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        document.documentElement.dataset.ready = "failed";
        document.documentElement.dataset.cause = String(cause);
      }),
    ),
  );

if (container !== null && canvas !== undefined) {
  const { target, snapshot } = Schema.decodeUnknownSync(CanvasPayload)(canvas);
  container.className = "render-root render-canvas";
  Effect.gen(function* () {
    const { CanvasView } = yield* Effect.promise(
      () => import("./views/canvas/CanvasView.ts"),
    );
    const { CanvasChanges, KeepBoards } = yield* Effect.promise(
      () => import("./views/canvas/CanvasChanges.ts"),
    );
    yield* BrowserHost.mountEffect(
      Component.provide(CanvasView, [CanvasChanges, KeepBoards.layer]),
      { host: target.host, notebook: target.notebook, selected: null },
      container,
    );
    yield* Effect.callback<void>((resume) => {
      const check = () => {
        if (container.querySelector(".canvas[data-ready]") === null) {
          timer = setTimeout(check, 25);
        } else {
          resume(Effect.void);
        }
      };
      let timer = setTimeout(check, 0);
      return Effect.sync(() => clearTimeout(timer));
    });
  }).pipe(
    finish,
    Effect.provide(
      Layer.mergeAll(
        Notebook.Live.toLayer(Effect.succeed(() => Stream.make(snapshot))),
        Layout.Live.toLayer(
          Effect.succeed(() => Stream.make({ _tag: "InNotebook" as const })),
        ),
        // A render never edits, but the view holds the commands it would edit with.
        Notebook.Configure.layer,
        Notebook.Edit.layer,
        Layout.Write.layer,
        // No agent works in a render, but the view follows agents' calls and framing.
        Bridge.FramedCanvas.layer.pipe(Layer.provideMerge(Bridge.Bridge.layer)),
        Calls.Calls.layer,
      ).pipe(Layer.provideMerge(Gateway.layer({ origin: location.origin }))),
    ),
    Effect.scoped,
    Effect.runFork,
  );
} else if (container !== null && shipped !== undefined) {
  const state: Renderer.State = decodeState(shipped);
  Effect.gen(function* () {
    const root = yield* HtmlHydrate.hydrateEffect(
      Root.Root,
      HtmlHydrate.decodeProps(Root.Root, state),
      container,
      state,
    );
    yield* root.adopted;
  }).pipe(
    finish,
    Effect.provide(Gateway.layer({ origin: location.origin })),
    Effect.scoped,
    Effect.runFork,
  );
}
