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
import { Schema } from "effect";
/** The app config key that holds a notebook's canvas. */
export declare const key = "mori.canvas";
/** How the canvas places cells, in toolbar order. */
export declare const Arrangement: Schema.Literals<readonly ["down", "across", "engines", "document", "free"]>;
export type Arrangement = typeof Arrangement.Type;
/** A place in canvas units. */
export declare const Position: Schema.Struct<{
    readonly x: Schema.Finite;
    readonly y: Schema.Finite;
}>;
export type Position = typeof Position.Type;
/** A frame's place beside a node, which follows the arrangement. */
export declare const Relative: Schema.Union<readonly [Schema.Struct<{
    readonly right_of: Schema.String;
}>, Schema.Struct<{
    readonly below: Schema.String;
}>]>;
export type Relative = typeof Relative.Type;
/** Where a node sits: a point, or for a frame, a place relative to another node. */
export declare const Place: Schema.Union<readonly [Schema.Struct<{
    readonly x: Schema.Finite;
    readonly y: Schema.Finite;
}>, Schema.Union<readonly [Schema.Struct<{
    readonly right_of: Schema.String;
}>, Schema.Struct<{
    readonly below: Schema.String;
}>]>]>;
export type Place = typeof Place.Type;
/** Whether a place is a point rather than relative to another node. */
export declare const isPosition: (place: Place) => place is Position;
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
export declare const Layout: Schema.Codec<Layout>;
/** A frame: a titled view of a few cells' outputs. Its place is `positions["frame:<id>"]`. */
export declare const Frame: Schema.Struct<{
    readonly id: Schema.String;
    readonly title: Schema.String;
    readonly layout: Schema.Codec<Layout, Layout, never, never>;
}>;
export type Frame = typeof Frame.Type;
/** A notebook's canvas: its arrangement, free positions, and frames. */
export declare const Canvas: Schema.Struct<{
    readonly version: Schema.Literal<1>;
    readonly arrangement: Schema.Literals<readonly ["down", "across", "engines", "document", "free"]>;
    readonly positions: Schema.$Record<Schema.String, Schema.Union<readonly [Schema.Struct<{
        readonly x: Schema.Finite;
        readonly y: Schema.Finite;
    }>, Schema.Union<readonly [Schema.Struct<{
        readonly right_of: Schema.String;
    }>, Schema.Struct<{
        readonly below: Schema.String;
    }>]>]>>;
    readonly frames: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly title: Schema.String;
        readonly layout: Schema.Codec<Layout, Layout, never, never>;
    }>>;
}>;
export type Canvas = typeof Canvas.Type;
/** The canvas of a notebook that keeps none: dependency layers down, no frames. */
export declare const empty: Canvas;
/** The key a frame's place uses beside the cells' names. */
export declare const nodeOf: (id: string) => string;
/** The cell names and ids a layout shows, in reading order. */
export declare function cells(layout: Layout): ReadonlyArray<string>;
/** The canvas an app config holds, or {@link empty} when it holds none or an invalid one. */
export declare const read: (appConfig: Readonly<Record<string, Schema.Json>>) => Canvas;
/**
 * A change to a canvas that applies to whatever canvas is current: set the arrangement,
 * move or forget nodes, and add, replace, or remove frames by id.
 *
 * Two clients that change different nodes or frames never undo each other, so a client
 * whose write meets a newer canvas applies its patch to that canvas and sends it again.
 */
export declare const Patch: Schema.Struct<{
    readonly arrangement: Schema.optionalKey<Schema.Literals<readonly ["down", "across", "engines", "document", "free"]>>;
    readonly positions: Schema.optionalKey<Schema.$Record<Schema.String, Schema.NullOr<Schema.Union<readonly [Schema.Struct<{
        readonly x: Schema.Finite;
        readonly y: Schema.Finite;
    }>, Schema.Union<readonly [Schema.Struct<{
        readonly right_of: Schema.String;
    }>, Schema.Struct<{
        readonly below: Schema.String;
    }>]>]>>>>;
    readonly frames: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly title: Schema.String;
        readonly layout: Schema.Codec<Layout, Layout, never, never>;
    }>>>;
    readonly remove_frames: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>;
export type Patch = typeof Patch.Type;
/**
 * The canvas with `patch` applied: its frames removed, then its places set, then its
 * frames added. A frame the patch both removes and adds is a new one, so it keeps the
 * place the patch gives it and no earlier one.
 */
export declare function apply(canvas: Canvas, patch: Patch): Canvas;
/** One patch that does what `earlier` and then `later` do. */
export declare function merge(earlier: Patch, later: Patch): Patch;
/** A node's box in canvas units. */
export interface Box {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}
/** How far a frame sits to the right of what it is placed beside. */
export declare const besideGap = 160;
/** How far a frame sits below what it is placed under. */
export declare const belowGap = 80;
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
export declare function placeFrames(placing: Placing): ReadonlyMap<string, Box>;
/** Whether a patch changes nothing. */
export declare const isEmpty: (patch: Patch) => boolean;
/**
 * Where the canvas of a notebook whose host keeps no mori app config lives: the
 * project-relative path `layouts/<notebook stem>.canvas.json` beside the notebook file,
 * as marimo keeps grid and slide layouts.
 */
export declare function layoutFile(notebook: string): string;
export {};
