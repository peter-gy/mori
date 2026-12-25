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
import * as Notebook from "@mori/view/Notebook";
import type * as View from "@mori/view/View";
import { Effect, Schema } from "effect";
import { Frame, wide } from "../src/components/Frame.ts";
import type { Room } from "../src/components/Frame.ts";
import { none } from "../src/views/notebook/Draft.ts";
import * as Drafts from "../src/views/notebook/Drafts.ts";
import { NotebookView } from "../src/views/notebook/NotebookView.ts";
import * as Sent from "../src/views/notebook/Sent.ts";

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

/** A story of `Sent` in a browser that takes what it is to keep. */
export const working = Effect.map(Story.make(Sent.Sent, {}), (story) =>
  story.shared(Drafts.Drafts, { ...none, offers: [] }),
);
type Working = Effect.Success<typeof working>;

/** The requests that stay out until the test answers them. */
const requests = [
  { command: Notebook.Write, name: "@mori/view/Notebook/Write" },
  { command: Notebook.CommitBinding, name: "@mori/view/Notebook/CommitBinding" },
  { command: Notebook.Settle, name: "@mori/view/Notebook/Settle" },
];
const isPending = (work: Working, name: string) =>
  work.pending.some(({ command }) => command.name === name);
const stayOut = (work: Working) => {
  for (const { command, name } of requests) {
    if (isPending(work, name)) {
      work.keepPending(command);
    }
  }
};

/** The browser keeps the work of a story of `Sent`. */
export const kept = (work: Working) => {
  while (isPending(work, "web/notebook/KeepWork")) {
    stayOut(work);
    work.resolve(Sent.KeepWork, true);
  }
  return work;
};

/** Sends `message` to a story of `Sent`, whose requests stay out. */
export const ask = (work: Working, message: typeof Sent.SentMessage.Type) => {
  stayOut(work);
  return kept(work.send(message));
};

const decodeWork = Schema.decodeUnknownSync(Sent.SentMessage);

/** What a view asked `Sent` to do. */
const readWork = (sent: unknown) => {
  const message = decodeWork(sent);
  switch (message._tag) {
    case "SentCode":
    case "ChangedValue":
    case "AskedRun":
    case "WroteCell":
    case "LetGo":
    case "StoppedRuntime":
      return message;
    default:
      throw new Error("The provider hears from its host itself");
  }
};

/** What a view or `Sent` asked `Drafts` to do. */
const readDraft = (sent: unknown) => {
  const message = decode(sent);
  if (message._tag === "StoredDrafts" || message._tag === "TookOffers") {
    throw new Error("The provider sends itself what became of its storage");
  }
  return message;
};

/** A scene of a control beside the story of `Sent` that takes its changes. */
interface Controlled {
  readonly current: { readonly sent: ReadonlyArray<{ readonly message: unknown }> };
  readonly sent: (
    provider: typeof Sent.Sent,
    message: ReturnType<typeof readWork>,
  ) => object;
  readonly shared: (provider: typeof Sent.Sent, value: Sent.Work) => object;
}

/** Hands what `control` sent to `work`, and shows it what became of its changes. */
export const pass = <Scene extends Controlled>(control: Scene, work: Working) => {
  kept(work);
  for (;;) {
    const send = control.current.sent[0];
    if (send === undefined) {
      control.shared(Sent.Sent, work.model);
      return control;
    }
    const message = readWork(send.message);
    control.sent(Sent.Sent, message);
    ask(work, message);
  }
};

/** Opens the notebook view with no drafts, or with those `kept` earlier. */
export const openNotebook = Effect.fnUntraced(function* (
  props: View.Props,
  earlier: Drafts.CellDrafts = new Map(),
  room: Room = wide,
) {
  const provider = yield* drafting;
  const work = yield* working;
  const target = { host: props.host, notebook: props.notebook };
  for (const [cell, draft] of earlier) {
    deliver(provider, Drafts.DraftsMessage.KeptDraft({ target, cell, draft }));
  }
  const scene = yield* HtmlScene.make(NotebookView, props);
  scene.shared(Frame, room);

  /** Delivers what the view and its providers sent, and shows the view the result. */
  const keep = () => {
    for (;;) {
      const draft = work.current.sent.find(({ owner }) => owner === Drafts.Drafts);
      if (draft !== undefined) {
        const message = readDraft(draft.message);
        work.sent(Drafts.Drafts, message);
        deliver(provider, message);
        stayOut(work);
        work.shared(Drafts.Drafts, provider.model);
        continue;
      }
      kept(work);
      const send = scene.current.sent[0];
      if (send?.owner === Sent.Sent) {
        const message = readWork(send.message);
        scene.sent(Sent.Sent, message);
        ask(work, message);
        continue;
      }
      if (send?.owner !== Drafts.Drafts) {
        return scene
          .shared(Drafts.Drafts, provider.model)
          .shared(Sent.Sent, work.model);
      }
      const message = readDraft(send.message);
      scene.sent(Drafts.Drafts, message);
      deliver(provider, message);
      work.shared(Drafts.Drafts, provider.model);
    }
  };
  scene.shared(Drafts.Drafts, provider.model).shared(Sent.Sent, work.model);

  return {
    scene,
    /** What the view asked the app to send. */
    work,
    keep,
    /** The drafts of the view's notebook. */
    drafts: () => Drafts.of(provider.model, target),
  };
});
