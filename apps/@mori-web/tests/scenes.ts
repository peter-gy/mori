/**
 * Scenes of the notebook view with the drafts its app would hold.
 *
 * A scene runs no provider, so {@link openNotebook} keeps a story of `Drafts` beside it.
 *
 * @module
 */
import { HtmlScene } from "effect/ui/html/testing";
import { Story } from "effect/ui/testing";
import type * as View from "@mori/view/View";
import { Effect, Schema } from "effect";
import * as Drafts from "../src/views/notebook/Drafts.ts";
import { NotebookView } from "../src/views/notebook/NotebookView.ts";

const decode = Schema.decodeUnknownSync(Drafts.DraftsMessage);

/** Opens the notebook view with no drafts, or with those `kept` earlier. */
export const openNotebook = Effect.fnUntraced(function* (
  props: View.Props,
  kept: Drafts.CellDrafts = new Map(),
) {
  const provider = yield* Story.make(Drafts.Drafts, {});
  const target = { host: props.host, notebook: props.notebook };
  for (const [cell, draft] of kept) {
    provider.send(Drafts.DraftsMessage.KeptDraft({ target, cell, draft }));
  }
  const scene = yield* HtmlScene.make(NotebookView, props);
  scene.shared(Drafts.Drafts, provider.model.notebooks);

  return {
    scene,
    /** Delivers what the view sent to the provider and shows the view the result. */
    keep: () => {
      for (;;) {
        const send = scene.current.sent[0];
        if (send?.owner !== Drafts.Drafts) {
          return scene.shared(Drafts.Drafts, provider.model.notebooks);
        }
        const message = decode(send.message);
        scene.sent(Drafts.Drafts, message);
        provider.send(message);
      }
    },
    /** The drafts of the view's notebook. */
    drafts: () => Drafts.of(provider.model.notebooks, target),
  };
});
