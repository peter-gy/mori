import { Mount } from "effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";

/** A row's height for a pointer. A finger gets taller rows, as the styles say. */
export const rowHeight = 28;
const scrollHeightLimit = 8_000_000;

/** The room a grid gives its rows: the viewport's height, and the height of a row. */
export interface Room {
  readonly height: number;
  readonly rowHeight: number;
}

export const bodyHeight = (total: number, { rowHeight }: Room) =>
  Math.min(total * rowHeight, scrollHeightLimit);

function scale(total: number, room: Room) {
  const scrollable = Math.max(0, total * room.rowHeight - room.height);
  return scrollable === 0 ? 1 : (bodyHeight(total, room) - room.height) / scrollable;
}

export const rowTop = (row: number, total: number, room: Room) =>
  row * room.rowHeight * scale(total, room);

/** The rows drawn in a viewport, counting a partly shown last row. */
export const visibleRows = ({ height, rowHeight }: Room) =>
  Math.max(1, Math.ceil(height / rowHeight));

/** The rows a viewport shows whole. */
export const fullRows = ({ height, rowHeight }: Room) =>
  Math.max(1, Math.floor(height / rowHeight));

function firstRow(top: number, total: number, room: Room) {
  return Math.max(
    0,
    Math.min(total - 1, Math.floor(top / (scale(total, room) * room.rowHeight) + 1e-7)),
  );
}

/** The positions of columns a grid draws, from `from` up to and without `to`. */
export interface Columns {
  readonly from: number;
  readonly to: number;
}

/** The most columns a grid draws all of. A wider one draws those in view. */
export const drawnWhole = 24;

/** How many columns past either edge are ready before a scroll shows them. */
const beyond = 3;

/** The room a column takes beside its content, in `ch`, as its `col` is styled. */
export const columnRoom = 2;

/**
 * The columns to draw for a grid that shows the pixels from `left` to `right` of its
 * columns, which are `widths` wide in `ch` of `ch` pixels.
 *
 * The range starts and ends on every fourth column, so a sideways scroll draws again
 * once in a few columns and not at each of them.
 */
export function columnsIn(
  widths: ReadonlyArray<number>,
  ch: number,
  left: number,
  right: number,
): Columns {
  let edge = 0;
  let from = 0;
  let to = widths.length;
  for (const [position, width] of widths.entries()) {
    if (edge <= left) {
      from = position;
    }
    if (edge >= right) {
      to = position;
      break;
    }
    edge += (width + columnRoom) * ch;
  }
  return {
    from: Math.max(0, Math.floor((from - beyond) / 4) * 4),
    to: Math.min(widths.length, Math.ceil((to + beyond) / 4) * 4),
  };
}

export const Jump = Schema.Struct({ row: Schema.Number, id: Schema.Number });

/** Reads the room the page gives the rows, whose height the styles set. */
function measure(node: HTMLDivElement): Room {
  const styled = Number.parseFloat(
    getComputedStyle(node).getPropertyValue("--relation-row"),
  );
  return {
    height: Math.max(
      1,
      node.clientHeight - (node.querySelector("thead")?.offsetHeight ?? 0),
    ),
    rowHeight: styled > 0 ? styled : rowHeight,
  };
}

/** The width the row numbers, or the first column, keep covered while columns scroll. */
const covered = (node: HTMLDivElement) =>
  [...node.querySelectorAll<HTMLElement>("thead th")]
    .slice(0, 2)
    .reduce(
      (width, head) =>
        getComputedStyle(head).position === "sticky" ? width + head.offsetWidth : width,
      0,
    );

interface Measurement extends Room, Columns {
  readonly offset: number;
  readonly jump: number;
}

export const TrackGridScroll = Mount.makeStream(
  "TrackGridScroll",
  {
    args: {
      total: Schema.Number,
      jump: Jump,
      active: Schema.NullOr(Schema.String),
      /** The width of each column in `ch`, or none for a grid that draws them all. */
      widths: Schema.Array(Schema.Number),
    },
  },
  (node: HTMLDivElement, initial, changes) =>
    Stream.callback<Measurement>(
      Effect.fnUntraced(function* (queue) {
        let args = initial;
        let frame = 0;
        let last: Measurement | undefined;
        /** The pixels of one `ch` in a column, read again when the grid's size changes. */
        let ch: number | undefined;
        const columns = (): Columns => {
          const { widths } = args;
          const [first] = widths;
          if (first === undefined) {
            return { from: 0, to: 0 };
          }
          if (ch === undefined) {
            const col = node.querySelector("col + col");
            const width =
              col === null ? 0 : Number.parseFloat(getComputedStyle(col).width);
            ch = width > 0 ? width / (first + columnRoom) : 7;
          }
          return columnsIn(
            widths,
            ch,
            node.scrollLeft,
            node.scrollLeft + node.clientWidth,
          );
        };
        let anchored:
          | { top: number; row: number; total: number; room: Room }
          | undefined;
        const position = () => {
          const room = measure(node);
          const desired = rowTop(args.jump.row, args.total, room);
          node.scrollTop = desired;
          const top = node.scrollTop;
          // Browser scroll offsets are quantized when several result rows share a pixel.
          anchored =
            args.total * room.rowHeight > scrollHeightLimit &&
            Math.abs(top - desired) <= 1
              ? { top, row: args.jump.row, total: args.total, room }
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
            const room = measure(node);
            const top = node.scrollTop;
            if (
              anchored &&
              (anchored.top !== top ||
                anchored.total !== args.total ||
                anchored.room.height !== room.height ||
                anchored.room.rowHeight !== room.rowHeight)
            ) {
              anchored = undefined;
            }
            const offset = anchored?.row ?? firstRow(top, args.total, room);
            const { from, to } = columns();
            if (
              last?.from !== from ||
              last.to !== to ||
              last.offset !== offset ||
              last.height !== room.height ||
              last.rowHeight !== room.rowHeight ||
              last.jump !== args.jump.id
            ) {
              last = { offset, ...room, from, to, jump: args.jump.id };
              Queue.offerUnsafe(queue, last);
            }
          });
        };

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            // The observer reports the first size once the page has laid out, so
            // mounting measures nothing. Several tables that each measured themselves
            // while the page was still being built would lay it out once per table.
            const observer = new ResizeObserver(() => {
              ch = undefined;
              report();
            });
            observer.observe(node);
            node.addEventListener("scroll", report, { passive: true });
            if (args.jump.row !== 0) {
              position();
            }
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
              const left = viewport.left + covered(node);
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
