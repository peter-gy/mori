/**
 * The results of a cell that a person can move, loaded once a cell shows some.
 *
 * @module
 */
import { Component } from "effect/ui";

/** The mover, for which a caller shows the results as they are while it loads. */
export const ResultMover = Component.lazy("ResultMover", () =>
  import("./ResultMover.ts").then((module) => module.ResultMover),
);
