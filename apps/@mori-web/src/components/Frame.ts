/**
 * How much room the window has, for components whose markup depends on it.
 *
 * The app hosts {@link Frame}, so any component below it reads
 * `reads: { frame: Frame }` as `h.reads.frame`. Prefer CSS where it is enough: a view
 * styles itself with `@container pane (max-width: 560px)`, which also holds for a
 * narrow pane in a wide window.
 *
 * @module
 */
import * as Compact from "@mori/design/Compact";
import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";

/** The share of the row each pane has. They add up to 1, and a folded pane has 0. */
export const Shares = Schema.Array(Schema.Number);
export type Shares = typeof Shares.Type;

/** The room a window has. */
export const Room = Schema.Struct({
  /** One view at a time, with its views in a bar and popups as sheets. */
  compact: Schema.Boolean,
  /** A compact window that is wider than high, so its views stand in a rail. */
  landscape: Schema.Boolean,
  /** How the person divided a row of so many panes, or null for the usual division. */
  shares: Schema.NullOr(Shares),
});
export type Room = typeof Room.Type;

/** A window that shows panes side by side. */
export const wide: Room = { compact: false, landscape: false, shares: null };

/** The room the page's window has now. */
export const current = (): Room => ({
  compact: globalThis.matchMedia(Compact.compact).matches,
  landscape: globalThis.matchMedia(Compact.landscape).matches,
  shares: null,
});

export const FrameMessage = UiSchema.TaggedEnum({
  /** A person moved the line between two panes. */
  SizedPanes: { shares: Shares },
  ChangedCompact: { compact: Schema.Boolean },
  ChangedLandscape: { landscape: Schema.Boolean },
});

/** Shares the {@link Room} of the window and follows its changes. */
export const Frame = Component.define({
  name: "Frame",
  props: Schema.Struct({
    /** The room when the page loaded, so the first render fits the window. */
    initial: Schema.optional(Room),
  }),
  model: Room,
  message: FrameMessage,
  // The window may have another size when the person comes back to an entry.
  restore: false,
  shares: { value: ({ model }) => model, receives: ["SizedPanes"] },
}).make({
  init: ($) => $.props.initial ?? wide,
  update: {
    SizedPanes: ($, { shares }) => $.evolve({ shares }),
    ChangedCompact: ($, { compact }) => $.evolve({ compact }),
    ChangedLandscape: ($, { landscape }) => $.evolve({ landscape }),
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery(Compact.compact, (compact) =>
      FrameMessage.ChangedCompact({ compact }),
    ),
    HtmlSubscription.onMediaQuery(Compact.landscape, (landscape) =>
      FrameMessage.ChangedLandscape({ landscape }),
    ),
  ],
});
