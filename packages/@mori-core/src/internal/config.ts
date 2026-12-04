/**
 * Checks and applies a `mori.notebook.configure` change to a notebook's app config.
 *
 * @module
 */
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import { Schema } from "effect";
import type * as Protocol from "../Protocol.ts";
import { Problems } from "../Protocol.ts";

const isCanvas = Schema.is(Canvas.Canvas);

/** The problem a change answers with, or null when every key may take its value. */
export function check(
  set: Readonly<Record<string, Protocol.Json | null>>,
): Problems.InvalidRequestProblem | Problems.ForbiddenProblem | null {
  for (const [key, value] of Object.entries(set)) {
    if (key === Canvas.key) {
      if (value !== null && !isCanvas(value)) {
        return new Problems.InvalidRequestProblem({
          detail: `${Canvas.key} must be a canvas: version 1, an arrangement, positions, and frames with unique ids`,
        });
      }
    } else if (key === Guide.key) {
      if (value !== null && typeof value !== "string") {
        return new Problems.InvalidRequestProblem({
          detail: `${Guide.key} must be Markdown text`,
        });
      }
    } else if (key.startsWith("mori.")) {
      return new Problems.ForbiddenProblem({
        detail: `The host owns ${key}, so clients cannot set it`,
      });
    }
  }
  return null;
}

/** The app config with `set` applied: each key replaced, and null keys removed. */
export function apply(
  config: Readonly<Record<string, Protocol.Json>>,
  set: Readonly<Record<string, Protocol.Json | null>>,
): Record<string, Protocol.Json> {
  const next = new Map(Object.entries(config));
  for (const [key, value] of Object.entries(set)) {
    if (value === null) {
      next.delete(key);
    } else {
      next.set(key, structuredClone(value));
    }
  }
  return Object.fromEntries(next);
}
