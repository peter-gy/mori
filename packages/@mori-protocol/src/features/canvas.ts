/**
 * The canvas a notebook keeps in `app_config["mori.canvas"]`, which every client shares.
 *
 * A canvas lays a notebook's cells out on an infinite board. Its arrangement places
 * them by dependency layers down or across, by engine, in reading order, or where
 * people dragged them. Frames compose a few cells' outputs into a view of their own,
 * laid out as rows, columns, and grids. Positions and frames name cells by cell name,
 * or by id for a cell without one, so they survive formats that keep names but not ids.
 *
 * @example
 * ```json
 * {
 *   "version": 1,
 *   "arrangement": "free",
 *   "positions": { "community": { "x": 0, "y": 0 }, "frame:bill": { "x": 1100, "y": 0 } },
 *   "frames": [
 *     {
 *       "id": "bill",
 *       "title": "What the conference costs",
 *       "layout": {
 *         "row": [{ "cell": "travel", "width": 620 }, { "column": ["journeys", "verdict"] }]
 *       }
 *     }
 *   ]
 * }
 * ```
 *
 * @module
 */
import { Option, Schema } from "effect";

/** The app config key that holds a notebook's canvas. */
export const key = "mori.canvas";

/** How the canvas places cells, in toolbar order. */
export const Arrangement = Schema.Literals([
  "down",
  "across",
  "engines",
  "document",
  "free",
]);
export type Arrangement = typeof Arrangement.Type;

/** A place in canvas units. */
export const Position = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
export type Position = typeof Position.Type;

/** A cell's tile, with an optional width in canvas units. */
interface Tile {
  readonly cell: string;
  readonly width?: number;
}

/** Layouts side by side, top-aligned. */
interface Row {
  readonly row: ReadonlyArray<Layout>;
}

/** Layouts stacked, left-aligned. */
interface Column {
  readonly column: ReadonlyArray<Layout>;
}

/** Layouts in rows of `columns`, three by default. */
interface Grid {
  readonly grid: ReadonlyArray<Layout>;
  readonly columns?: number;
}

/** What a frame shows: a cell name, a tile, or a row, column, or grid of layouts. */
export type Layout = string | Tile | Row | Column | Grid;

const nested = Schema.Array(Schema.suspend((): Schema.Codec<Layout> => Layout));

export const Layout: Schema.Codec<Layout> = Schema.Union([
  Schema.String,
  Schema.Struct({
    cell: Schema.String,
    width: Schema.optionalKey(
      Schema.Finite.check(Schema.isBetween({ minimum: 160, maximum: 2400 })),
    ),
  }),
  Schema.Struct({ row: nested }),
  Schema.Struct({ column: nested }),
  Schema.Struct({
    grid: nested,
    columns: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
    ),
  }),
]);

/** A frame: a titled view of a few cells' outputs. Its place is `positions["frame:<id>"]`. */
export const Frame = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)),
  title: Schema.String,
  layout: Layout,
});
export type Frame = typeof Frame.Type;

/** A notebook's canvas: its arrangement, free positions, and frames. */
export const Canvas = Schema.Struct({
  version: Schema.Literal(1),
  arrangement: Arrangement,
  /** Places by cell name, by id for a cell without a name, or by `frame:<id>`. */
  positions: Schema.Record(Schema.String, Position),
  frames: Schema.Array(Frame).check(
    Schema.makeFilter(
      (frames) =>
        new Set(frames.map((frame) => frame.id)).size === frames.length ||
        "Each frame needs an id of its own",
    ),
  ),
}).annotate({ identifier: "MoriCanvas" });
export type Canvas = typeof Canvas.Type;

/** The canvas of a notebook that keeps none: dependency layers down, no frames. */
export const empty: Canvas = {
  version: 1,
  arrangement: "down",
  positions: {},
  frames: [],
};

/** The key a frame's place uses beside the cells' names. */
export const nodeOf = (id: string) => `frame:${id}`;

/** The cell names and ids a layout shows, in reading order. */
export function cells(layout: Layout): ReadonlyArray<string> {
  if (typeof layout === "string") {
    return [layout];
  }
  if ("cell" in layout) {
    return [layout.cell];
  }
  return (
    "row" in layout ? layout.row : "column" in layout ? layout.column : layout.grid
  ).flatMap(cells);
}

const decode = Schema.decodeUnknownOption(Canvas);

/** The canvas an app config holds, or {@link empty} when it holds none or an invalid one. */
export const read = (appConfig: Readonly<Record<string, Schema.Json>>): Canvas =>
  Option.getOrElse(decode(appConfig[key]), () => empty);
