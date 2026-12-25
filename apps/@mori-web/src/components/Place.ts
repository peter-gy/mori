/**
 * Where a person was in a view, for when they come back to it.
 *
 * A compact window mounts one view at a time, so going to the graph and back builds the
 * notebook anew. {@link KeepPlace} scrolls it to where it was.
 *
 * @module
 */
import { Effect, Schema } from "effect";
import { Component, Mount } from "effect/ui";
import { keepField } from "./KeepField.ts";

/** The latest places by view, the oldest first. */
const places = new Map<string, number>();
const most = 40;

/** How long a view may take to grow to the place a person left. */
const patience = 4000;

/**
 * Returns a scroller to the place it was left at, and keeps the place when it goes. While
 * it is there, it also keeps the field someone types in above the keyboard.
 */
export const KeepPlace = Mount.make(
  "KeepPlace",
  { args: { of: Schema.String } },
  (node: HTMLElement, { of }) =>
    Effect.gen(function* () {
      yield* keepField(node);
      const waiting = new AbortController();
      const { signal } = waiting;
      const place = places.get(of) ?? 0;
      let top = place;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          waiting.abort();
          places.delete(of);
          if (top > 0) {
            places.set(of, top);
          }
          const [oldest] = places.keys();
          if (places.size > most && oldest !== undefined) {
            places.delete(oldest);
          }
        }),
      );
      const settle = () => waiting.abort();
      if (place > 0) {
        // Cells arrive one after another, so the place exists once enough of them did.
        const grown = new ResizeObserver(() => {
          node.scrollTop = place;
          if (Math.abs(node.scrollTop - place) < 1) {
            settle();
          }
        });
        const follow = () => {
          for (const child of node.children) {
            grown.observe(child);
          }
        };
        const added = new MutationObserver(follow);
        added.observe(node, { childList: true });
        follow();
        signal.addEventListener("abort", () => {
          grown.disconnect();
          added.disconnect();
        });
        const late = setTimeout(settle, patience);
        signal.addEventListener("abort", () => clearTimeout(late));
        // Whoever starts to read somewhere else stays there.
        for (const type of ["pointerdown", "wheel", "keydown"]) {
          node.addEventListener(type, settle, { passive: true, signal });
        }
      } else {
        settle();
      }
      node.addEventListener(
        "scroll",
        () => {
          if (signal.aborted) {
            top = node.scrollTop;
          }
        },
        { passive: true },
      );
      return Component.noop;
    }),
);
