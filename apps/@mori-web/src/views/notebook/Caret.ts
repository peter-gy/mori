/**
 * Keeps the line someone types on in view, above the on-screen keyboard.
 *
 * A cell's editor is as tall as its code and never scrolls itself, so the browser that
 * makes room for its keyboard knows that the editor is focused and not where in it the
 * caret is. {@link KeepCaret} scrolls the pane until the caret's line lies between the
 * pane's top and whatever covers its bottom.
 *
 * @module
 */
import { Component, Mount } from "effect/ui";
import { Effect } from "effect";

/** Top and bottom edges on screen. */
export interface Span {
  readonly top: number;
  readonly bottom: number;
}

/** The room kept above and below the caret's line, in pixels. */
const margin = 12;

/** How far to scroll so that `line` lies in `visible`, or 0 when it does already. */
export const shift = (line: Span, visible: Span): number =>
  line.bottom + margin > visible.bottom
    ? // A line taller than the room keeps its top in view.
      Math.min(line.bottom + margin - visible.bottom, line.top - margin - visible.top)
    : Math.min(0, line.top - margin - visible.top);

/** The line of `code` that the offset `caret` lies on, from 0. */
export const lineOf = (code: string, caret: number): number =>
  code.slice(0, caret).split("\n").length - 1;

const pixels = (length: string) => Number.parseFloat(length) || 0;

const lineSpan = (field: HTMLTextAreaElement): Span => {
  const style = getComputedStyle(field);
  const height = pixels(style.lineHeight) || 20;
  const start = field.getBoundingClientRect().top + pixels(style.paddingTop);
  const top = start + lineOf(field.value, field.selectionStart) * height;
  return { top, bottom: top + height };
};

/**
 * The part of the pane that nothing covers once its bars are shown.
 *
 * In a compact window the bars lie over the pane, whose padding is as high as they are,
 * also while they are away. Scrolling up brings them back, so their room counts either
 * way, and the dock rests on the lower one. The dock stands beside `sheet`, where looking
 * for it does not search the whole notebook.
 */
const free = (pane: Element, sheet: Element): Span => {
  const area = pane.getBoundingClientRect();
  const style = getComputedStyle(pane);
  const foot = area.bottom - pixels(style.paddingBottom);
  const dock = [...(sheet.parentElement?.children ?? [])]
    .find((part) => part.matches("[data-dock]"))
    ?.getBoundingClientRect();
  return {
    top: area.top + pixels(style.paddingTop),
    bottom: dock === undefined ? foot : Math.min(dock.top, foot - dock.height),
  };
};

/**
 * Scrolls the caret's line into view as it moves, as someone types, and as the keyboard
 * comes and goes. Mounts on the element that holds the editors.
 */
export const KeepCaret = Mount.make("KeepCaret", {}, (node: HTMLElement) =>
  Effect.gen(function* () {
    const pane = node.closest(".pane-body");
    if (pane === null) {
      return Component.noop;
    }
    let frame = 0;
    const keep = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const field = node.querySelector<HTMLTextAreaElement>("textarea:focus");
        const by = field === null ? 0 : shift(lineSpan(field), free(pane, node));
        if (by !== 0) {
          pane.scrollBy({ top: by, behavior: "instant" });
        }
      });
    };
    const controller = new AbortController();
    const { signal } = controller;
    document.addEventListener("selectionchange", keep, { signal });
    node.addEventListener("input", keep, { signal });
    // The keyboard makes the pane smaller, which this sees once it is laid out.
    const resized = new ResizeObserver(keep);
    resized.observe(pane);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        controller.abort();
        resized.disconnect();
        cancelAnimationFrame(frame);
      }),
    );
    return Component.noop;
  }),
);
