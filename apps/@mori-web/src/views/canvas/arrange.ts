/**
 * Where the Canvas view places each cell for each of its arrangements.
 *
 * Every arrangement takes the cells in document order, the dependency edges, and
 * each node's measured size, so outputs of any size get room. Down and Across draw
 * the dependency layers with {@link Layout.layered}. Engines gives every engine a
 * lane of its own with the same layers across the lanes, so each edge that crosses
 * lanes is a handoff between engines. Document lays the cells out in reading order
 * as a grid. Free keeps the places the user dropped the nodes at.
 *
 * @module
 */
import { cellEngineLabel } from "@mori/design";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import { Schema } from "effect";
import * as Layout from "../graph/layout.ts";
import * as Spec from "./spec.ts";

/** The arrangements, in toolbar order. */
export const Arrangement = Schema.Literals([
  "down",
  "across",
  "engines",
  "document",
  "free",
]);
export type Arrangement = typeof Arrangement.Type;

/** A position in canvas units. */
export const Position = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
export type Position = typeof Position.Type;

/** A node's size in canvas units. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** What a cell's node shows, which sets how wide the node is. */
export type Kind =
  | "table"
  | "frame"
  | "image"
  | "prose"
  | "text"
  | "error"
  | "console"
  | "empty";

/** What `cell` displays. */
export function kindOf(cell: Snapshot.Cell, operations: ReadonlyArray<string>): Kind {
  if (cell.error !== null) {
    return "error";
  }
  const output = cell.output;
  if (output === null) {
    return cell.console.length > 0 ? "console" : "empty";
  }
  if (Table.source(output, operations) !== null) {
    return "table";
  }
  const { mimetype, data } = output;
  if (
    mimetype === "text/html" ||
    (mimetype === "text/markdown" && data.trimStart().startsWith("<"))
  ) {
    return "frame";
  }
  if (mimetype.startsWith("image/")) {
    return "image";
  }
  if (mimetype === "text/markdown") {
    return "prose";
  }
  return "text";
}

/** How wide a node of each kind is, so a table shows its columns and a value stays compact. */
export const widths: Record<Kind, number> = {
  table: 600,
  frame: 520,
  image: 540,
  prose: 460,
  text: 400,
  error: 420,
  console: 420,
  empty: 260,
};

/** How tall a node is expected to be before it is measured. */
const heights: Record<Kind, number> = {
  table: 400,
  frame: 260,
  image: 340,
  prose: 180,
  text: 110,
  error: 120,
  console: 140,
  empty: 64,
};

/** The size of `cell`'s node: measured, or expected from what it shows. */
const sizeOf = (
  cell: Snapshot.Cell,
  operations: ReadonlyArray<string>,
  measured: ReadonlyMap<string, Size>,
): Size => {
  const kind = kindOf(cell, operations);
  return measured.get(cell.id) ?? { width: widths[kind], height: heights[kind] };
};

/** The engine lanes in order of each engine's first cell. */
export function engines(cells: ReadonlyArray<Snapshot.Cell>) {
  const lanes: Array<string> = [];
  for (const cell of cells) {
    const engine = cell.engine ?? "";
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

const padding = 40;

function arrangeCells(
  snapshot: Pick<Snapshot.Snapshot, "cells" | "edges" | "operations">,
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
        padding,
      });
      return { places: drawn.boxes, routes: drawn.routes, lanes: [] };
    }
    case "engines": {
      const lanes = engines(snapshot.cells);
      const drawn = Layout.layered(
        nodes.map((node, at) => ({
          ...node,
          lane: lanes.indexOf(snapshot.cells[at]?.engine ?? ""),
        })),
        snapshot.edges,
        {
          gap: 40,
          layerGap: 96,
          lanes: lanes.length,
          laneGap: 32,
          padding: padding + 120,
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
      const drawn = Layout.grid(nodes, { gap: 56, padding });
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
        padding,
        ...[...places.values()].map((box) => box.y + box.height + 96),
      );
      const left = Math.min(...[...places.values()].map((box) => box.x), padding);
      let x = left;
      for (const node of loose) {
        places.set(node.id, { ...node, x, y: below, layer: 0 });
        x += node.width + 48;
      }
      return { places, routes: Layout.connect(places, snapshot.edges), lanes: [] };
    }
  }
}

/** How far frames sit to the right of the cells, and apart from each other. */
const frameGap = 160;

/**
 * Places the cells of `snapshot` in `arrangement`, and each frame of `spec` in a
 * column beside them. A frame keeps the place `at` names, or in Free the place it
 * was dragged to.
 */
export function arrange(
  snapshot: Pick<Snapshot.Snapshot, "cells" | "edges" | "operations">,
  arrangement: Arrangement,
  measured: ReadonlyMap<string, Size>,
  free: ReadonlyMap<string, Position>,
  spec: Spec.Spec = Spec.empty,
): Arranged {
  const drawn = arrangeCells(snapshot, arrangement, measured, free);
  if (spec.frames.length === 0) {
    return drawn;
  }
  const places = new Map(drawn.places);
  const boxes = [...places.values()];
  const left = Math.max(padding, ...boxes.map((box) => box.x + box.width)) + frameGap;
  let top = Math.min(padding, ...boxes.map((box) => box.y));
  for (const [at, id] of Spec.ids(spec).entries()) {
    const key = Spec.nodeOf(id);
    const size = measured.get(key) ?? { width: 720, height: 420 };
    const kept =
      (arrangement === "free" ? free.get(key) : undefined) ?? spec.frames[at]?.at;
    places.set(key, {
      id: key,
      ...size,
      x: kept?.x ?? left,
      y: kept?.y ?? top,
      layer: 0,
    });
    if (kept === undefined) {
      top += size.height + frameGap / 2;
    }
  }
  return { ...drawn, places };
}
