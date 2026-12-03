/**
 * Frames: custom views on the canvas, each composed from a few cells' live outputs.
 *
 * A frame names the cells it shows and how they sit together. A layout is a cell,
 * named by its cell name or id, or a `row`, `column` or `grid` of layouts, so a
 * frame reads like the page it draws:
 *
 * @example
 * ```json
 * {
 *   "frames": [
 *     {
 *       "title": "What the conference costs",
 *       "layout": {
 *         "row": [
 *           { "cell": "travel", "width": 640 },
 *           { "column": ["journeys", "verdict"] }
 *         ]
 *       }
 *     },
 *     { "title": "Inputs", "layout": { "grid": ["venue", "host", "since_year"], "columns": 3 } }
 *   ]
 * }
 * ```
 *
 * Each tile renders the same output the notebook shows and follows every rerun. A
 * frame sits beside the arrangement unless `at` places its top left corner, and in
 * the Free arrangement it stays where it is dragged. A frame's `id` defaults to its
 * title in lowercase with dashes.
 *
 * @module
 */
import { Option, Schema } from "effect";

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

/** What a frame shows: a cell name or id, a tile, or a row, column or grid of layouts. */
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

/** A frame as the spec writes it. */
export const Frame = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  title: Schema.String,
  layout: Layout,
  /** Where the frame's top left corner sits, in canvas units. */
  at: Schema.optionalKey(Schema.Struct({ x: Schema.Finite, y: Schema.Finite })),
});
export type Frame = typeof Frame.Type;

/** Every frame on a notebook's canvas. */
export const Spec = Schema.Struct({ frames: Schema.Array(Frame) });
export type Spec = typeof Spec.Type;

/** A canvas without frames. */
export const empty: Spec = { frames: [] };

const SpecJson = Schema.fromJsonString(Spec);

/** The spec as indented JSON, as the spec editor shows it. */
export const print = (spec: Spec) => JSON.stringify(spec, null, 2);

/** Reads a spec from JSON text, or says what is wrong with it. */
export function parse(
  text: string,
): { readonly spec: Spec } | { readonly problem: string } {
  try {
    JSON.parse(text);
  } catch (error) {
    return { problem: `Not JSON. ${String(error)}` };
  }
  const decoded = Schema.decodeUnknownOption(SpecJson)(text);
  return Option.isSome(decoded)
    ? { spec: decoded.value }
    : {
        problem:
          'Expected { "frames": [{ "title", "layout" }] }, where a layout is a cell name, { "cell", "width" }, or a "row", "column" or "grid" of layouts.',
      };
}

/** A frame's id: the one it names, or its title in lowercase with dashes. */
const idOf = (frame: Frame, at: number) =>
  frame.id ??
  (frame.title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "") ||
    `frame-${at + 1}`);

/** Every frame's id in order, a repeated one numbered so each stays distinct. */
export function ids(spec: Spec): ReadonlyArray<string> {
  const seen = new Set<string>();
  return spec.frames.map((frame, at) => {
    const base = idOf(frame, at);
    let id = base;
    for (let count = 2; seen.has(id); count++) {
      id = `${base}-${count}`;
    }
    seen.add(id);
    return id;
  });
}

/** The key a frame's element and place use beside the cells' ids. */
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

/** A frame of `names`: a row for up to three, otherwise a grid three wide. */
export const frameOf = (title: string, names: ReadonlyArray<string>): Frame => ({
  title,
  layout: names.length <= 3 ? { row: [...names] } : { grid: [...names], columns: 3 },
});
