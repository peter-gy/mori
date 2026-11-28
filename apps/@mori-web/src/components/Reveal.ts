/**
 * Scrolls the selected row into view when the selection moves to it.
 *
 * @module
 */
import { Component, Mount } from "@effect/ui";
import { Effect, Schema } from "effect";

/** Scrolls the element into its scroll container's view once it mounts. */
export const Reveal = Mount.make(
  "Reveal",
  { args: { id: Schema.String } },
  (node: HTMLElement) =>
    Effect.sync(() => {
      node.scrollIntoView({ block: "nearest", behavior: "smooth" });

      return Component.noop;
    }),
);
