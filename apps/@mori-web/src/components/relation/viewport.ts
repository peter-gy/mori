import { Mount } from "@effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";

export const rowHeight = 28;
const scrollHeightLimit = 8_000_000;

export const bodyHeight = (total: number) =>
  Math.min(total * rowHeight, scrollHeightLimit);

function scale(total: number, height: number) {
  const scrollable = Math.max(0, total * rowHeight - height);
  return scrollable === 0 ? 1 : (bodyHeight(total) - height) / scrollable;
}

export const rowTop = (row: number, total: number, height: number) =>
  row * rowHeight * scale(total, height);

/** The rows drawn in a viewport, counting a partly shown last row. */
export const visibleRows = (height: number) =>
  Math.max(1, Math.ceil(height / rowHeight));

/** The rows a viewport shows whole. */
export const fullRows = (height: number) => Math.max(1, Math.floor(height / rowHeight));

function firstRow(top: number, total: number, height: number) {
  return Math.max(
    0,
    Math.min(total - 1, Math.floor(top / (scale(total, height) * rowHeight) + 1e-7)),
  );
}

export const Jump = Schema.Struct({ row: Schema.Number, id: Schema.Number });

function viewportHeight(node: HTMLDivElement) {
  return Math.max(
    1,
    node.clientHeight - (node.querySelector("thead")?.offsetHeight ?? 0),
  );
}

interface Measurement {
  readonly offset: number;
  readonly height: number;
  readonly jump: number;
}

export const TrackGridScroll = Mount.makeStream(
  "TrackGridScroll",
  {
    args: {
      total: Schema.Number,
      jump: Jump,
      active: Schema.NullOr(Schema.String),
    },
  },
  (node: HTMLDivElement, initial, changes) =>
    Stream.callback<Measurement>(
      Effect.fnUntraced(function* (queue) {
        let args = initial;
        let frame = 0;
        let last: Measurement | undefined;
        let anchored:
          | { top: number; row: number; total: number; height: number }
          | undefined;
        const position = () => {
          const height = viewportHeight(node);
          const desired = rowTop(args.jump.row, args.total, height);
          node.scrollTop = desired;
          const top = node.scrollTop;
          // Browser scroll offsets are quantized when several result rows share a pixel.
          anchored =
            args.total * rowHeight > scrollHeightLimit && Math.abs(top - desired) <= 1
              ? { top, row: args.jump.row, total: args.total, height }
              : undefined;
        };
        const report = () => {
          if (frame !== 0) {
            return;
          }
          frame = requestAnimationFrame(() => {
            frame = 0;
            // The row numbers draw an edge once columns scroll under them.
            node.toggleAttribute("data-scrolled", node.scrollLeft > 0);
            const size = viewportHeight(node);
            const top = node.scrollTop;
            if (
              anchored &&
              (anchored.top !== top ||
                anchored.total !== args.total ||
                anchored.height !== size)
            ) {
              anchored = undefined;
            }
            const offset = anchored?.row ?? firstRow(top, args.total, size);
            if (
              last?.offset !== offset ||
              last.height !== size ||
              last.jump !== args.jump.id
            ) {
              last = { offset, height: size, jump: args.jump.id };
              Queue.offerUnsafe(queue, last);
            }
          });
        };

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const observer = new ResizeObserver(report);
            observer.observe(node);
            node.addEventListener("scroll", report, { passive: true });
            position();
            report();
            return observer;
          }),
          (observer) =>
            Effect.sync(() => {
              observer.disconnect();
              node.removeEventListener("scroll", report);
              cancelAnimationFrame(frame);
            }),
        );

        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            const moved = next.jump.id !== args.jump.id;
            const cell =
              next.active !== args.active && next.active
                ? node.ownerDocument.getElementById(next.active)
                : null;
            args = next;
            if (moved) {
              position();
            }
            if (cell && node.contains(cell)) {
              const viewport = node.getBoundingClientRect();
              const left = viewport.left + (node.querySelector("th")?.offsetWidth ?? 0);
              const box = cell.getBoundingClientRect();
              if (box.left < left) {
                node.scrollLeft += box.left - left;
              } else if (box.right > viewport.right) {
                node.scrollLeft += box.right - viewport.right;
              }
            }
            report();
          }),
        );
      }),
      { bufferSize: 1, strategy: "sliding" },
    ),
);
