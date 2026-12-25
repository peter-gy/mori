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

/** The share of the row each pane has. They add up to 1, and a folded pane has 0. */
export const Shares = Schema.Array(Schema.Number);
export type Shares = typeof Shares.Type;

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

/** The shares the panes of a row have on screen. */
const measured = (row: HTMLElement) => {
  const widths = [...row.querySelectorAll<HTMLElement>(":scope > .pane")].map(
    (pane) => pane.offsetWidth,
  );
  const total = widths.reduce((sum, width) => sum + width, 0);
  return { width: total, shares: widths.map((width) => width / total) };
};

/** Follows the pointer and the keys on a line, and reports the shares it ends with. */
export const DragDivider = Mount.makeStream(
  "DragDivider",
  { args: { index: Schema.Number } },
  (node: HTMLElement, { index }) =>
    Stream.callback<Shares>((queue) =>
      Effect.gen(function* () {
        const row = node.parentElement;
        if (row === null) {
          return;
        }
        const listening = new AbortController();
        yield* Effect.addFinalizer(() => Effect.sync(() => listening.abort()));
        const { signal } = listening;
        const report = (shares: Shares) => Queue.offerUnsafe(queue, shares);

        node.addEventListener(
          "pointerdown",
          (down) => {
            if (down.button !== 0) {
              return;
            }
            const drag = new AbortController();
            const during = AbortSignal.any([signal, drag.signal]);
            const { width, shares } = measured(row);
            let next: Shares | null = null;
            let frame = 0;
            node.setPointerCapture(down.pointerId);
            row.dataset.resizing = "";
            node.addEventListener(
              "pointermove",
              (move) => {
                const by = move.clientX - down.clientX;
                if (next === null && Math.abs(by) < 4) {
                  return;
                }
                next = place(shares, index, (shares[index] ?? 0) + by / width, width);
                cancelAnimationFrame(frame);
                const template = columns(next);
                frame = requestAnimationFrame(() =>
                  row.style.setProperty("--panes", template),
                );
              },
              { signal: during },
            );
            const end = (event: PointerEvent) => {
              drag.abort();
              cancelAnimationFrame(frame);
              delete row.dataset.resizing;
              if (event.type === "pointerup") {
                report(next ?? toggle(shares, index));
              } else if (next !== null) {
                row.style.setProperty("--panes", columns(shares));
                report(shares);
              }
            };
            node.addEventListener("pointerup", end, { signal: during });
            node.addEventListener("pointercancel", end, { signal: during });
          },
          { signal },
        );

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
              report(move());
            }
          },
          { signal },
        );
        yield* Effect.never;
      }),
    ),
);

const PaneDividerMessage = UiSchema.TaggedEnum({ Moved: { shares: Shares } });

/** What a line reports: the shares of the whole row. */
export const PaneDividerEvents = UiSchema.TaggedEnum({ Sized: { shares: Shares } });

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
        DragDivider({ index }).pipe(
          Mount.map((next) => PaneDividerMessage.Moved({ shares: next })),
        ),
      )
      .children(h.span.class("pane-divider-grip"));
  },
});
