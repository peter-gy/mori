/**
 * Checks and applies a `mori.notebook.configure` change to a notebook's app config.
 *
 * @module
 */
import * as Canvas from "../../protocol/config/canvas.js";
import * as Guide from "../../protocol/extensions/guide.js";
import { Schema } from "effect";
import { Problems } from "../Protocol.js";
const isCanvas = Schema.is(Canvas.Canvas);
/** The problem with a value a change sets, or null when it can be made. */
export function check({ set = {}, }) {
    for (const [key, value] of Object.entries(set)) {
        if (key === Canvas.key) {
            if (!isCanvas(value)) {
                return new Problems.InvalidRequestProblem({
                    detail: `${Canvas.key} must be a canvas: version 1, an arrangement, positions, and frames with unique ids`,
                });
            }
        }
        else if (key === Guide.key) {
            if (typeof value !== "string") {
                return new Problems.InvalidRequestProblem({
                    detail: `${Guide.key} must be Markdown text`,
                });
            }
        }
    }
    return null;
}
/** The app config with the keys in `set` replaced and those in `remove` left out. */
export function apply(config, { set = {}, remove = [] }) {
    const next = new Map(Object.entries(config));
    for (const [key, value] of Object.entries(set)) {
        next.set(key, structuredClone(value));
    }
    for (const key of remove) {
        next.delete(key);
    }
    return Object.fromEntries(next);
}
