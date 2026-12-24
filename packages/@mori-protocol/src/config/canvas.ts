/**
 * The canvas a notebook keeps in `app_config["mori.canvas"]`, which every client shares.
 *
 * A canvas lays a notebook's cells out on an infinite board. Its arrangement places
 * them by dependency layers down or across, by engine, in reading order, or where
 * people dragged them. Frames compose a few cells' outputs into a view of their own,
 * laid out as rows, columns, and grids. Positions and frames name cells by cell name,
 * or by id for a cell without one, so they survive formats that keep names but not ids.
 *
 * A frame's place is either a point, which holds in the free arrangement, or a place
 * relative to the cells or another node, which follows every arrangement. Every client
 * resolves frame places with {@link placeFrames}, so a frame an agent puts to the right
 * of the cells shows there in each browser, whatever size each one measures.
 *
 * @example
 * ```json
 * {
 *   "version": 1,
 *   "arrangement": "free",
 *   "positions": { "community": { "x": 0, "y": 0 }, "frame:bill": { "right_of": "cells" } },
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
]).annotate({
  identifier: "MoriCanvasArrangement",
  description:
    "How the canvas places cells: by dependency layers `down` or `across`, by `engines`, in `document` order, or `free` where people dragged them.",
});
export type Arrangement = typeof Arrangement.Type;

/** A place in canvas units. */
export const Position = Schema.Struct({
  x: Schema.Finite.annotateKey({ description: "Units to the right of the origin." }),
  y: Schema.Finite.annotateKey({ description: "Units below the origin." }),
}).annotate({
  identifier: "MoriCanvasPosition",
  description: "A place in canvas units.",
});
export type Position = typeof Position.Type;

/**
 * A node a relative place names: `cells` for the box around every cell, a cell's name,
 * or `frame:<id>`.
 */
const Anchor = Schema.String.annotateKey({
  description: "`cells`, a cell name, or `frame:<id>`.",
});

/** A frame's place beside a node, which follows the arrangement. */
export const Relative = Schema.Union([
  Schema.Struct({ right_of: Anchor }).annotate({
    identifier: "MoriCanvasRightOf",
    description: "To the right of a node, top-aligned.",
  }),
  Schema.Struct({ below: Anchor }).annotate({
    identifier: "MoriCanvasBelow",
    description: "Below a node, left-aligned.",
  }),
]);
export type Relative = typeof Relative.Type;

/** Where a node sits: a point, or for a frame, a place relative to another node. */
export const Place = Schema.Union([Position, Relative]).annotate({
  identifier: "MoriCanvasPlace",
  description: "Where a node sits: a point, or for a frame, beside another node.",
});
export type Place = typeof Place.Type;

/** Whether a place is a point rather than relative to another node. */
export const isPosition = (place: Place): place is Position => "x" in place;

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
    cell: Schema.String.annotateKey({ description: "The cell's name or id." }),
    width: Schema.optionalKey(
      Schema.Finite.check(
        Schema.isBetween({ minimum: 160, maximum: 2400 }),
      ).annotateKey({
        description: "The tile's width in canvas units. Omitted, its content decides.",
      }),
    ),
  }).annotate({ identifier: "MoriCanvasTile", description: "One cell's output." }),
  Schema.Struct({
    row: nested.annotateKey({ description: "The layouts from left to right." }),
  }).annotate({
    identifier: "MoriCanvasRow",
    description: "Layouts side by side, top-aligned.",
  }),
  Schema.Struct({
    column: nested.annotateKey({ description: "The layouts from top to bottom." }),
  }).annotate({
    identifier: "MoriCanvasColumn",
    description: "Layouts stacked, left-aligned.",
  }),
  Schema.Struct({
    grid: nested.annotateKey({ description: "The layouts in reading order." }),
    columns: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })).annotateKey({
        description: "How many layouts a row holds. Omitted, three.",
      }),
    ),
  }).annotate({
    identifier: "MoriCanvasGrid",
    description: "Layouts in rows of the same length.",
  }),
]).annotate({
  identifier: "MoriCanvasLayout",
  description:
    "What a frame shows: a cell name or id, a tile, or a row, column, or grid of layouts.",
});

/** A frame: a titled view of a few cells' outputs. Its place is `positions["frame:<id>"]`. */
export const Frame = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)).annotateKey({
    description: "Names the frame, unique within the canvas.",
  }),
  title: Schema.String.annotateKey({ description: "The title above the frame." }),
  layout: Layout.annotateKey({ description: "The cells it shows and how." }),
}).annotate({
  identifier: "MoriCanvasFrame",
  description:
    'A titled view of a few cells\' outputs. Its place is `positions["frame:<id>"]`.',
});
export type Frame = typeof Frame.Type;

/** A notebook's canvas: its arrangement, free positions, and frames. */
export const Canvas = Schema.Struct({
  version: Schema.Literal(1).annotateKey({ description: "The version of this shape." }),
  arrangement: Arrangement.annotateKey({ description: "How the cells are placed." }),
  positions: Schema.Record(Schema.String, Place).annotateKey({
    description:
      "Places by cell name, by id for a cell without a name, or by `frame:<id>`. A point holds in the free arrangement, and a relative frame place holds in every one.",
  }),
  frames: Schema.Array(Frame)
    .check(
      Schema.makeFilter(
        (frames) =>
          new Set(frames.map((frame) => frame.id)).size === frames.length ||
          "Each frame needs an id of its own",
      ),
    )
    .annotateKey({ description: "The frames, each with an id of its own." }),
}).annotate({
  identifier: "MoriCanvas",
  description: "How a notebook lays its cells and frames out, under `mori.canvas`.",
});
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

/**
 * A change to a canvas that applies to whatever canvas is current: set the arrangement,
 * move or forget nodes, and add, replace, or remove frames by id.
 *
 * Two clients that change different nodes or frames never undo each other, so a client
 * whose write meets a newer canvas applies its patch to that canvas and sends it again.
 */
export const Patch = Schema.Struct({
  arrangement: Schema.optionalKey(
    Arrangement.annotateKey({ description: "The new arrangement." }),
  ),
  positions: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(Place)).annotateKey({
      description: "New places by node key. Null forgets a node's place.",
    }),
  ),
  frames: Schema.optionalKey(
    Schema.Array(Frame).annotateKey({
      description: "Frames to add, or to replace when a frame with the same id exists.",
    }),
  ),
  remove_frames: Schema.optionalKey(
    Schema.Array(Schema.String).annotateKey({
      description: "Frames to remove by id, with their places.",
    }),
  ),
}).annotate({
  identifier: "MoriCanvasPatch",
  description: "A change that applies to whatever canvas is current.",
});
export type Patch = typeof Patch.Type;

/**
 * The canvas with `patch` applied: its frames removed, then its places set, then its
 * frames added. A frame the patch both removes and adds is a new one, so it keeps the
 * place the patch gives it and no earlier one.
 */
export function apply(canvas: Canvas, patch: Patch): Canvas {
  const removed = new Set(patch.remove_frames ?? []);
  const gone = new Set([...removed].map(nodeOf));
  const positions = new Map(
    Object.entries(canvas.positions).filter(([node]) => !gone.has(node)),
  );
  for (const [node, place] of Object.entries(patch.positions ?? {})) {
    if (place === null) {
      positions.delete(node);
    } else {
      positions.set(node, place);
    }
  }
  const frames = new Map(
    canvas.frames.flatMap((frame) =>
      removed.has(frame.id) ? [] : [[frame.id, frame]],
    ),
  );
  for (const frame of patch.frames ?? []) {
    frames.set(frame.id, frame);
  }
  return {
    version: 1,
    arrangement: patch.arrangement ?? canvas.arrangement,
    positions: Object.fromEntries(positions),
    frames: [...frames.values()],
  };
}

/** One patch that does what `earlier` and then `later` do. */
export function merge(earlier: Patch, later: Patch): Patch {
  const removed = new Set(later.remove_frames ?? []);
  const gone = new Set([...removed].map(nodeOf));
  const frames = new Map(
    (earlier.frames ?? []).flatMap((frame) =>
      removed.has(frame.id) ? [] : [[frame.id, frame]],
    ),
  );
  for (const frame of later.frames ?? []) {
    frames.set(frame.id, frame);
  }
  const arrangement = later.arrangement ?? earlier.arrangement;
  const merged: Patch = {
    positions: {
      ...Object.fromEntries(
        Object.entries(earlier.positions ?? {}).filter(([node]) => !gone.has(node)),
      ),
      ...later.positions,
    },
    frames: [...frames.values()],
    remove_frames: [...new Set([...(earlier.remove_frames ?? []), ...removed])],
  };
  return arrangement === undefined ? merged : { ...merged, arrangement };
}

/** A node's box in canvas units. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** How far a frame sits to the right of what it is placed beside. */
export const besideGap = 160;

/** How far a frame sits below what it is placed under. */
export const belowGap = 80;

/** What {@link placeFrames} places frames among. */
export interface Placing {
  /** The box the arrangement gave each cell, by the key its places use. */
  readonly cells: ReadonlyMap<string, Box>;
  /** The frames in canvas order, each with its size. */
  readonly frames: ReadonlyArray<{
    readonly id: string;
    readonly width: number;
    readonly height: number;
  }>;
  readonly positions: Canvas["positions"];
  /** Whether the arrangement is free, where a frame's point holds. */
  readonly free: boolean;
}

/**
 * Where each frame sits, by frame id.
 *
 * A frame with a relative place sits beside or below the node it names. A frame with a
 * point sits there in the free arrangement. Any other frame, or one whose relative
 * place names no node or a cycle, sits below the frame before it, and the first one
 * sits to the right of the cells. When another frame already takes that room, it moves
 * down to the first free one.
 */
export function placeFrames(placing: Placing): ReadonlyMap<string, Box> {
  const cells = [...placing.cells.values()];
  const around: Box =
    cells.length === 0
      ? { x: 40, y: 40, width: 0, height: 0 }
      : (() => {
          const left = Math.min(...cells.map((box) => box.x));
          const top = Math.min(...cells.map((box) => box.y));
          return {
            x: left,
            y: top,
            width: Math.max(...cells.map((box) => box.x + box.width)) - left,
            height: Math.max(...cells.map((box) => box.y + box.height)) - top,
          };
        })();
  const placed = new Map<string, Box>();
  const resolving = new Set<string>();
  const rightOf = (box: Box): Position => ({
    x: box.x + box.width + besideGap,
    y: box.y,
  });
  const under = (box: Box): Position => ({
    x: box.x,
    y: box.y + box.height + belowGap,
  });
  /** `at`, moved below every placed frame that a box of `size` there would overlap. */
  const below = (at: Position, size: Pick<Box, "width" | "height">): Position => {
    const taken = [...placed.values()].filter(
      (box) =>
        at.x < box.x + box.width &&
        box.x < at.x + size.width &&
        at.y < box.y + box.height &&
        box.y < at.y + size.height,
    );
    return taken.length === 0
      ? at
      : below({ x: at.x, y: Math.max(...taken.map((box) => under(box).y)) }, size);
  };
  const frameAt = (index: number): Box | undefined => {
    const frame = placing.frames[index];
    if (frame === undefined) {
      return undefined;
    }
    const known = placed.get(frame.id);
    if (known !== undefined || resolving.has(frame.id)) {
      return known;
    }
    resolving.add(frame.id);
    const place = placing.positions[nodeOf(frame.id)];
    let at: Position | undefined;
    if (place !== undefined && isPosition(place)) {
      at = placing.free ? place : undefined;
    } else if (place !== undefined) {
      const anchor = boxOf("right_of" in place ? place.right_of : place.below);
      at =
        anchor === undefined
          ? undefined
          : "right_of" in place
            ? rightOf(anchor)
            : under(anchor);
    }
    if (at === undefined) {
      const previous = index === 0 ? undefined : frameAt(index - 1);
      at = below(previous === undefined ? rightOf(around) : under(previous), frame);
    }
    resolving.delete(frame.id);
    const box = { ...at, width: frame.width, height: frame.height };
    placed.set(frame.id, box);
    return box;
  };
  const boxOf = (anchor: string): Box | undefined =>
    anchor === "cells"
      ? around
      : anchor.startsWith("frame:")
        ? frameAt(placing.frames.findIndex((frame) => nodeOf(frame.id) === anchor))
        : placing.cells.get(anchor);
  /** Whether a frame sits beside cells or at a point, itself or through its anchors. */
  const fixed = (id: string, through: ReadonlyArray<string> = []): boolean => {
    const place = placing.positions[nodeOf(id)];
    if (place === undefined || through.includes(id)) {
      return false;
    }
    if (isPosition(place)) {
      return placing.free;
    }
    const anchor = "right_of" in place ? place.right_of : place.below;
    const frame = placing.frames.find((other) => nodeOf(other.id) === anchor);
    return frame === undefined
      ? anchor === "cells" || placing.cells.has(anchor)
      : fixed(frame.id, [...through, id]);
  };
  // The others find the room that the fixed frames, and then those placed beside one of
  // the others, leave.
  const rank = ({ id }: { readonly id: string }) =>
    fixed(id) ? 0 : placing.positions[nodeOf(id)] === undefined ? 2 : 1;
  for (const turn of [0, 1, 2]) {
    placing.frames.forEach((frame, index) => {
      if (rank(frame) === turn) {
        frameAt(index);
      }
    });
  }
  return placed;
}

/** Whether a patch changes nothing. */
export const isEmpty = (patch: Patch) =>
  patch.arrangement === undefined &&
  Object.keys(patch.positions ?? {}).length === 0 &&
  (patch.frames ?? []).length === 0 &&
  (patch.remove_frames ?? []).length === 0;

/**
 * Where the canvas of a notebook whose host keeps no mori app config lives: the
 * project-relative path `layouts/<notebook stem>.canvas.json` beside the notebook file,
 * as marimo keeps grid and slide layouts.
 */
export function layoutFile(notebook: string): string {
  const slash = notebook.lastIndexOf("/");
  const directory = slash === -1 ? "" : notebook.slice(0, slash + 1);
  const file = notebook.slice(slash + 1);
  const dot = file.lastIndexOf(".");
  const stem = dot <= 0 ? file : file.slice(0, dot);
  return `${directory}layouts/${stem}.canvas.json`;
}
