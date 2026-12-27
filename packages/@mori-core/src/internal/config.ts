/**
 * Checks and applies a `mori.notebook.configure` change to a notebook's app config.
 *
 * @module
 */
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import { Schema } from "effect";
import type * as Config from "@mori/protocol/Config";
import type * as Protocol from "../Protocol.ts";
import { Problems } from "../Protocol.ts";

const isCanvas = Schema.is(Canvas.Canvas);

/** The problem with a value a change sets, or null when it can be made. */
export function check({
  set = {},
}: Config.Change): Problems.InvalidRequestProblem | null {
  for (const [key, value] of Object.entries(set)) {
    if (key === Canvas.key) {
      if (!isCanvas(value)) {
        return new Problems.InvalidRequestProblem({
          detail: `${Canvas.key} must be a canvas: version 1, an arrangement, positions, and frames with unique ids`,
        });
      }
    } else if (key === Guide.key) {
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
export function apply(
  config: Readonly<Record<string, Protocol.Json>>,
  { set = {}, remove = [] }: Config.Change,
): Record<string, Protocol.Json> {
  const next = new Map(Object.entries(config));
  for (const [key, value] of Object.entries(set)) {
    next.set(key, structuredClone(value));
  }
  for (const key of remove) {
    next.delete(key);
  }
  return Object.fromEntries(next);
}
