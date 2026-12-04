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
 *       "id": "costs",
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
 * Each tile renders the same output the notebook shows and follows every rerun. The
 * frames are part of the notebook's canvas in `app_config["mori.canvas"]`, so every
 * client shows them. A frame the spec editor receives without an `id` gets one from
 * its title, and keeps it when its title changes.
 *
 * @module
 */
import * as Canvas from "@mori/protocol/Canvas";
import { Option, Schema } from "effect";

export type Layout = Canvas.Layout;
export type Frame = Canvas.Frame;

/** The frames as the spec editor takes them: each with an `id`, or a title to make one from. */
const Written = Schema.Struct({
  frames: Schema.Array(
    Schema.Struct({
      id: Schema.optionalKey(Canvas.Frame.fields.id),
      title: Schema.String,
      layout: Canvas.Layout,
    }),
  ),
});

const WrittenJson = Schema.fromJsonString(Written);

/** The frames as indented JSON, as the spec editor shows them. */
export const print = (frames: ReadonlyArray<Frame>) =>
  JSON.stringify({ frames }, null, 2);

/** A frame id made from `title`, distinct from every id in `taken`. */
export function idFor(title: string, taken: ReadonlySet<string>): string {
  const base =
    title
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-|-$/g, "") || "frame";
  let id = base;
  for (let count = 2; taken.has(id); count++) {
    id = `${base}-${count}`;
  }
  return id;
}

/** Reads frames from JSON text, or says what is wrong with it. */
export function parse(
  text: string,
): { readonly frames: ReadonlyArray<Frame> } | { readonly problem: string } {
  try {
    JSON.parse(text);
  } catch (error) {
    return { problem: `Not JSON. ${String(error)}` };
  }
  const decoded = Schema.decodeUnknownOption(WrittenJson)(text);
  if (Option.isNone(decoded)) {
    return {
      problem:
        'Expected { "frames": [{ "id", "title", "layout" }] }, where a layout is a cell name, { "cell", "width" }, or a "row", "column" or "grid" of layouts.',
    };
  }
  const named = decoded.value.frames.flatMap((frame) =>
    frame.id === undefined ? [] : [frame.id],
  );
  if (new Set(named).size !== named.length) {
    return { problem: "Two frames share an id. Give each frame an id of its own." };
  }
  const taken = new Set(named);
  return {
    frames: decoded.value.frames.map((frame) => {
      const id = frame.id ?? idFor(frame.title, taken);
      taken.add(id);
      return { id, title: frame.title, layout: frame.layout };
    }),
  };
}

/** The key a frame's element and place use beside the cells. */
export const nodeOf = Canvas.nodeOf;

/** The cell names and ids a layout shows, in reading order. */
export const cells = Canvas.cells;

/** A frame of `names`: a row for up to three, otherwise a grid three wide. */
export const frameOf = (
  id: string,
  title: string,
  names: ReadonlyArray<string>,
): Frame => ({
  id,
  title,
  layout: names.length <= 3 ? { row: [...names] } : { grid: [...names], columns: 3 },
});
