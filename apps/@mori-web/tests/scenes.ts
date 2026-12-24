/**
 * Scenes of the notebook view with the drafts its app would hold.
 *
 * A scene runs no provider, so {@link openNotebook} keeps a story of `Drafts` beside it.
 *
 * @module
 */
import { Component } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import { Story } from "effect/ui/testing";
import type * as View from "@mori/view/View";
import { Effect, Schema } from "effect";
import * as Drafts from "../src/views/notebook/Drafts.ts";
import { NotebookView } from "../src/views/notebook/NotebookView.ts";

const decode = Schema.decodeUnknownSync(Drafts.DraftsMessage);

/** A story of `Drafts` in a browser that stores every change. */
export const drafting = Effect.map(Story.make(Drafts.Drafts, {}), (story) =>
  story.resolve(Drafts.StoreDrafts, true),
);

/**
 * Sends `message` to a story of `Drafts`, whose browser stores every change, and where
 * closed tabs `left` these drafts.
 */
export const deliver = (
  provider: Effect.Success<typeof drafting>,
  message: typeof Drafts.DraftsMessage.Type,
  left: ReadonlyArray<Drafts.Shared["offers"][number]> = [],
) => {
  provider.send(message);
  for (;;) {
    const command = provider.pending[0]?.command;
    if (command === undefined) {
      return provider;
    }
    if (command.name === "web/notebook/StoreDrafts") {
      provider.resolve(Drafts.StoreDrafts, true);
    } else if (command.name === "web/notebook/TakeOffers") {
      provider.resolve(Drafts.TakeOffers, left);
    } else {
      provider.resolve(Drafts.SettleOffers, Component.noop);
    }
  }
};

/** Opens the notebook view with no drafts, or with those `kept` earlier. */
export const openNotebook = Effect.fnUntraced(function* (
  props: View.Props,
  kept: Drafts.CellDrafts = new Map(),
) {
  const provider = yield* drafting;
  const target = { host: props.host, notebook: props.notebook };
  for (const [cell, draft] of kept) {
    deliver(provider, Drafts.DraftsMessage.KeptDraft({ target, cell, draft }));
  }
  const scene = yield* HtmlScene.make(NotebookView, props);
  scene.shared(Drafts.Drafts, provider.model);

  return {
    scene,
    /** Delivers what the view sent to the provider and shows the view the result. */
    keep: () => {
      for (;;) {
        const send = scene.current.sent[0];
        if (send?.owner !== Drafts.Drafts) {
          return scene.shared(Drafts.Drafts, provider.model);
        }
        const message = decode(send.message);
        if (message._tag === "StoredDrafts" || message._tag === "TookOffers") {
          throw new Error("The provider sends itself what became of its storage");
        }
        scene.sent(Drafts.Drafts, message);
        deliver(provider, message);
      }
    },
    /** The drafts of the view's notebook. */
    drafts: () => Drafts.of(provider.model, target),
  };
});
