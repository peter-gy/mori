/**
 * Where the Canvas view places each cell for each of its arrangements.
 *
 * Every arrangement takes the cells in document order, the dependency edges, and
 * each node's measured size, so outputs of any size get room. Down and Across draw
 * the dependency layers with {@link Layout.layered}. Engines gives every engine a
 * lane of its own with the same layers across the lanes, so each edge that crosses
 * lanes is a transfer between engines. Document lays the cells out in reading order
 * as a grid. Free keeps the places the user dropped the nodes at.
 *
 * @module
 */
import { cellEngineLabel } from "../../engines.ts";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import { kindOf, widths } from "@mori/render/Cards";
import type { Kind } from "@mori/render/Cards";
import * as Canvas from "@mori/protocol/Canvas";
import * as Layout from "../graph/layout.ts";
import * as Spec from "./spec.ts";

/** The arrangements, in toolbar order. */
export const Arrangement = Canvas.Arrangement;
export type Arrangement = Canvas.Arrangement;

/** A position in canvas units. */
export const Position = Canvas.Position;
export type Position = Canvas.Position;

/** A node's size in canvas units. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** What a cell's card shows, as far as its place and its cost depend on it. */
export interface Shown {
  readonly kind: Kind;
  /** The size to expect until the card is measured. */
  readonly size: Size;
  /** Whether the output costs enough that it waits until the camera comes near. */
  readonly heavy: boolean;
  /** Whether the output may outgrow its card, which then cuts it off. */
  readonly clipped: boolean;
}

/** The parts of a card, in canvas units: its head and edges, and its body's most. */
const head = 36;
const padding = { table: 18, empty: 20, other: 26 };
const tallest = 460;

/** The rows of text `length` characters take at `perLine` a line. */
const lines = (text: string, perLine: number) =>
  text
    .split("\n", 40)
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);

/** The height of what a card shows, without its padding. */
const bodyOf = (cell: Snapshot.Cell, kind: Kind, rows: number | null) => {
  switch (kind) {
    case "table":
      // A caption, a header and rows of 28, in a grid that scrolls past 300.
      return 38 + Math.min(300, 34 + 28 * (rows ?? 10));
    case "frame":
      return 230;
    case "image":
      return 240;
    case "prose":
      return lines(cell.output?.data ?? "", 60) * 24;
    case "text":
      return lines(cell.output?.data.trim() ?? "", 48) * 20;
    case "error":
      return lines(cell.error?.message ?? "", 52) * 19;
    case "console":
      return Math.min(8, cell.console.length) * 19;
    case "empty":
      return 18;
  }
};

const known = new WeakMap<
  Snapshot.Cell,
  { readonly operations: ReadonlyArray<string>; readonly shown: Shown }
>();

/** What `cell`'s card shows, computed once for each state of the cell. */
export function shownOf(cell: Snapshot.Cell, operations: ReadonlyArray<string>): Shown {
  const found = known.get(cell);
  if (found !== undefined && found.operations === operations) {
    return found.shown;
  }
  const kind = kindOf(cell, operations);
  const rows =
    kind === "table" ? (Table.source(cell.output, operations)?.rows ?? null) : null;
  const pad = kind === "table" || kind === "empty" ? padding[kind] : padding.other;
  const reason = cell.status === "outdated" && cell.detail !== null ? 30 : 0;
  const body = Math.round(bodyOf(cell, kind, rows) + pad);
  const heavy =
    kind === "table" ||
    kind === "frame" ||
    kind === "image" ||
    (cell.output?.data.length ?? 0) > 4000 ||
    (kind === "console" && cell.console.some((entry) => entry.media !== null));
  const shown: Shown = {
    kind,
    size: {
      width: widths[kind],
      height: head + reason + Math.min(tallest, body),
    },
    heavy,
    // An estimate may fall short by a few lines.
    clipped: heavy || body > tallest * 0.7,
  };
  known.set(cell, { operations, shown });
  return shown;
}

/**
 * The size of `cell`'s card: as measured, or as expected when the card shows another kind
 * of output than the one it was measured with, whose width differs.
 */
export function sizeOf(
  cell: Snapshot.Cell,
  operations: ReadonlyArray<string>,
  measured: ReadonlyMap<string, Size>,
): Size {
  const { size } = shownOf(cell, operations);
  const known = measured.get(cell.id);
  return known?.width === size.width ? known : size;
}

/** Whether `cell`'s card has nothing to show, as before its first run. */
export const isEmpty = (cell: Snapshot.Cell, operations: ReadonlyArray<string>) =>
  shownOf(cell, operations).kind === "empty";

/** The size of a frame that was never drawn. */
export const frameSize: Size = { width: 720, height: 420 };

/** The engine a cell's lane stands for. A document of one engine has one lane without a name. */
const laneOf = (composite: boolean, cell: Snapshot.Cell | undefined) =>
  (composite && cell?.engine) || "";

/** The engine lanes in order of each engine's first cell. */
export function engines({
  cells,
  composite,
}: Pick<Snapshot.Snapshot, "cells" | "composite">) {
  const lanes: Array<string> = [];
  for (const cell of cells) {
    const engine = laneOf(composite, cell);
    if (!lanes.includes(engine)) {
      lanes.push(engine);
    }
  }
  return lanes;
}

/** An engine lane's band and name. */
interface Lane extends Layout.Lane {
  readonly engine: string;
  readonly title: string;
}

/** Where every node goes and how every edge runs. */
export interface Arranged {
  readonly places: ReadonlyMap<string, Layout.Box>;
  readonly routes: ReadonlyArray<Layout.Route>;
  readonly lanes: ReadonlyArray<Lane>;
}

const margin = 40;

function arrangeCells(
  snapshot: Pick<Snapshot.Snapshot, "cells" | "composite" | "edges" | "operations">,
  arrangement: Arrangement,
  measured: ReadonlyMap<string, Size>,
  free: ReadonlyMap<string, Position>,
): Arranged {
  const nodes = snapshot.cells.map((cell) => ({
    id: cell.id,
    ...sizeOf(cell, snapshot.operations, measured),
  }));
  switch (arrangement) {
    case "down":
    case "across": {
      const drawn = Layout.layered(nodes, snapshot.edges, {
        direction: arrangement === "down" ? "down" : "right",
        gap: arrangement === "down" ? 48 : 40,
        layerGap: arrangement === "down" ? 96 : 120,
        padding: margin,
      });
      return { places: drawn.boxes, routes: drawn.routes, lanes: [] };
    }
    case "engines": {
      const lanes = engines(snapshot);
      const drawn = Layout.layered(
        nodes.map((node, at) => ({
          ...node,
          lane: lanes.indexOf(laneOf(snapshot.composite, snapshot.cells[at])),
        })),
        snapshot.edges,
        {
          gap: 40,
          layerGap: 96,
          lanes: lanes.length,
          laneGap: 32,
          padding: margin + 120,
        },
      );
      return {
        places: drawn.boxes,
        routes: drawn.routes,
        lanes: drawn.lanes.map((lane) => {
          const engine = lanes[lane.lane] ?? "";
          return {
            ...lane,
            y: lane.y - 120,
            height: lane.height + 120,
            engine,
            title: engine === "" ? "Cells" : cellEngineLabel(engine),
          };
        }),
      };
    }
    case "document": {
      const drawn = Layout.grid(nodes, { gap: 56, padding: margin });
      return {
        places: drawn.boxes,
        routes: Layout.connect(drawn.boxes, snapshot.edges),
        lanes: [],
      };
    }
    case "free": {
      const places = new Map<string, Layout.Box>();
      const loose: Array<(typeof nodes)[number]> = [];
      for (const node of nodes) {
        const at = free.get(node.id);
        if (at === undefined) {
          loose.push(node);
        } else {
          places.set(node.id, { ...node, ...at, layer: 0 });
        }
      }
      // Cells the user hasn't placed yet line up below what they arranged.
      const below = Math.max(
        margin,
        ...[...places.values()].map((box) => box.y + box.height + 96),
      );
      const left = Math.min(...[...places.values()].map((box) => box.x), margin);
      let x = left;
      for (const node of loose) {
        places.set(node.id, { ...node, x, y: below, layer: 0 });
        x += node.width + 48;
      }
      return { places, routes: Layout.connect(places, snapshot.edges), lanes: [] };
    }
  }
}

/**
 * Places the cells of `snapshot` in `arrangement`, where `free` holds the cells' points
 * in Free, and places each frame as `positions` says with `Canvas.placeFrames`.
 */
export function arrange(
  snapshot: Pick<Snapshot.Snapshot, "cells" | "composite" | "edges" | "operations">,
  arrangement: Arrangement,
  measured: ReadonlyMap<string, Size>,
  free: ReadonlyMap<string, Position>,
  frames: ReadonlyArray<Spec.Frame> = [],
  positions: Canvas.Canvas["positions"] = {},
): Arranged {
  const drawn = arrangeCells(snapshot, arrangement, measured, free);
  if (frames.length === 0) {
    return drawn;
  }
  // A relative place names a cell by its name, or by its id when it has none.
  const cells = new Map<string, Canvas.Box>();
  for (const cell of snapshot.cells) {
    const box = drawn.places.get(cell.id);
    if (box !== undefined) {
      cells.set(cell.name === "_" ? cell.id : cell.name, box);
    }
  }
  const placed = Canvas.placeFrames({
    cells,
    frames: frames.map((frame) => ({
      id: frame.id,
      ...(measured.get(Spec.nodeOf(frame.id)) ?? frameSize),
    })),
    positions,
    free: arrangement === "free",
  });
  const places = new Map(drawn.places);
  for (const [id, box] of placed) {
    places.set(Spec.nodeOf(id), { ...box, id: Spec.nodeOf(id), layer: 0 });
  }
  return { ...drawn, places };
}
