/**
 * The line between two panes, which a finger, a pointer or the arrow keys move.
 *
 * A pane pushed to less than a readable width folds away, and a tap on the handle that
 * stays at the edge brings it back. Sizes belong to the window. They are not part of the
 * document's layout, which other people and agents share.
 *
 * @module
 */
import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Shares } from "./Frame.ts";

/** The narrowest pane a drag leaves open, and the width under which it folds. */
const narrowest = 240;
const folds = 140;

const together = (shares: Shares, index: number) =>
  (shares[index] ?? 0) + (shares[index + 1] ?? 0);

/**
 * Moves the line after pane `index` so that this pane gets `share` of a row `width`
 * pixels wide. Only the two panes at the line change.
 */
export const place = (
  shares: Shares,
  index: number,
  share: number,
  width: number,
): Shares => {
  const both = together(shares, index);
  const least = Math.min(narrowest / width, both / 2);
  const fold = Math.min(folds / width, both / 3);
  const left =
    share < fold
      ? 0
      : both - share < fold
        ? both
        : Math.min(Math.max(share, least), both - least);
  return shares.with(index, left).with(index + 1, both - left);
};

/** Folds the pane after the line, or opens the folded one at the line again. */
export const toggle = (shares: Shares, index: number): Shares => {
  const both = together(shares, index);
  const folded = shares[index] === 0 || shares[index + 1] === 0;
  // A companion opens at a third, as a compact one starts.
  const left = folded ? (shares[index] === 0 ? both / 2 : (both * 2) / 3) : both;
  return shares.with(index, left).with(index + 1, both - left);
};

/** The columns of a row of panes with a line between each two. */
export const columns = (shares: Shares): string =>
  shares.map((share) => `minmax(0, ${share.toFixed(4)}fr)`).join(" 0px ");

const panesOf = (row: HTMLElement) => [
  ...row.querySelectorAll<HTMLElement>(":scope > .pane"),
];

/** The shares the panes of a row have on screen. */
const measured = (row: HTMLElement) => {
  const widths = panesOf(row).map((pane) => pane.offsetWidth);
  const total = widths.reduce((sum, width) => sum + width, 0);
  return { width: total, shares: widths.map((width) => width / total) };
};

/**
 * Follows the pointer and the keys on a line, and reports the shares it ends with.
 *
 * The view owns the row's `--panes`. A drag writes the columns themselves over it, and
 * lets go of them once the view shows the shares it reported.
 */
const DragDivider = Mount.makeStream(
  "DragDivider",
  { args: { index: Schema.Number, shares: Schema.NullOr(Shares) } },
  (node: HTMLElement, { index }, changes) =>
    Stream.callback<Shares>((queue) =>
      Effect.gen(function* () {
        const row = node.parentElement;
        if (row === null) {
          return;
        }
        const listening = new AbortController();
        const { signal } = listening;
        // Ends the drag under way and puts the row back.
        let cancel: (() => void) | undefined;
        const hold = (shares: Shares) =>
          row.style.setProperty("grid-template-columns", columns(shares));
        const release = () => row.style.removeProperty("grid-template-columns");
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            listening.abort();
            cancel?.();
            release();
          }),
        );

        node.addEventListener(
          "pointerdown",
          (down) => {
            if (down.button !== 0) {
              return;
            }
            cancel?.();
            // WebKit forgets a signal made of two others, and its listeners stay for good,
            // so a drag has a signal of its own.
            const held = new AbortController();
            const { width, shares } = measured(row);
            let next: Shares | null = null;
            let frame = 0;
            const stop = () => {
              held.abort();
              cancel = undefined;
              cancelAnimationFrame(frame);
              panes.disconnect();
              delete row.dataset.resizing;
            };
            const undo = () => {
              stop();
              release();
            };
            // Back or another person can take a pane away while the line is held.
            const panes = new MutationObserver(() => {
              if (panesOf(row).length !== shares.length) {
                undo();
              }
            });
            panes.observe(row, { childList: true });
            cancel = undo;
            node.setPointerCapture(down.pointerId);
            row.dataset.resizing = "";
            node.addEventListener(
              "pointermove",
              (move) => {
                const by = move.clientX - down.clientX;
                if (next === null && Math.abs(by) < 4) {
                  return;
                }
                const moved = place(
                  shares,
                  index,
                  (shares[index] ?? 0) + by / width,
                  width,
                );
                next = moved;
                cancelAnimationFrame(frame);
                frame = requestAnimationFrame(() => hold(moved));
              },
              { signal: held.signal },
            );
            node.addEventListener(
              "pointerup",
              () => {
                stop();
                if (next !== null) {
                  hold(next);
                }
                Queue.offerUnsafe(queue, next ?? toggle(shares, index));
              },
              { signal: held.signal },
            );
            node.addEventListener("pointercancel", undo, { signal: held.signal });
          },
          { signal },
        );

        // A press on the line can select the text beside it. The next press then drags that
        // text, and the browser sends no more pointer events, not even a cancel.
        for (const type of ["selectstart", "dragstart"]) {
          node.addEventListener(type, (event) => event.preventDefault(), { signal });
        }

        node.addEventListener(
          "keydown",
          (event) => {
            const { width, shares } = measured(row);
            const step = event.shiftKey ? 0.1 : 0.02;
            const share = shares[index] ?? 0;
            const both = together(shares, index);
            const moves = new Map([
              ["ArrowLeft", () => place(shares, index, share - step, width)],
              ["ArrowRight", () => place(shares, index, share + step, width)],
              ["Home", () => place(shares, index, narrowest / width, width)],
              ["End", () => place(shares, index, both - narrowest / width, width)],
              ["Enter", () => toggle(shares, index)],
            ]);
            const move = moves.get(event.key);
            if (move !== undefined) {
              event.preventDefault();
              Queue.offerUnsafe(queue, move());
            }
          },
          { signal },
        );
        yield* Stream.runForEach(changes, () =>
          Effect.sync(() => {
            if (cancel === undefined) {
              release();
            }
          }),
        );
      }),
    ),
);

const PaneDividerMessage = UiSchema.TaggedEnum({ Moved: { shares: Shares } });

/** What a line reports: the shares of the whole row. */
const PaneDividerEvents = UiSchema.TaggedEnum({ Sized: { shares: Shares } });

export const PaneDivider = Html.component({
  name: "PaneDivider",
  props: Schema.Struct({
    /** The pane before the line. */
    index: Schema.Number,
    /** The names of the panes it lies between. */
    between: Schema.Tuple([Schema.String, Schema.String]),
    /** The row's shares, or null while the styles decide them. */
    shares: Schema.NullOr(Shares),
  }),
  model: Schema.Null,
  message: PaneDividerMessage,
  events: PaneDividerEvents,
}).make({
  init: () => null,
  update: { Moved: ($, { shares }) => $.emit(PaneDividerEvents.Sized({ shares })) },
  view: (h) => {
    const { between, index, shares } = h.props;
    const before = shares?.[index];
    const folded =
      before === 0 ? "before" : shares?.[index + 1] === 0 ? "after" : undefined;

    return h.div
      .class("pane-divider")
      .attrs({
        role: "separator",
        tabindex: "0",
        "aria-orientation": "vertical",
        "aria-label": `Resize ${between[0]} and ${between[1]}`,
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-valuenow":
          before === undefined ? undefined : String(Math.round(before * 100)),
        "data-folded": folded,
      })
      .onMount(
        DragDivider({ index, shares }).pipe(
          Mount.map((next) => PaneDividerMessage.Moved({ shares: next })),
        ),
      )
      .children(h.span.class("pane-divider-grip"));
  },
});
