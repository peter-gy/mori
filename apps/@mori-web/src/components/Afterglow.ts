/**
 * Which cells just got a new result, so a view can mark them for a moment.
 *
 * A view keeps the last {@link Snapshot.results} it saw and the execution each cell
 * most recently settled with. A glow keyed by that execution mounts once per new
 * result, so its animation plays once however often the view renders, and the first
 * snapshot a view sees marks nothing. Both are maps by cell id, since a host may name
 * a cell `constructor` or `__proto__`.
 *
 * @module
 */
import * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

const Results = Schema.ReadonlyMap(Schema.String, Schema.String);

/** The Model fields a view adds to follow new results. */
export const AfterglowFields = {
  /** The results of the last snapshot, or null before the first one. */
  seen: Schema.NullOr(Results),
  /** The execution each cell most recently settled with after the first snapshot. */
  glowing: Results,
};

/** What a view's Model starts with. */
export const initial = { seen: null, glowing: new Map<string, string>() };

/** The payload of a view's message for a changed notebook. */
export const ChangedNotebook = { results: Results };

/** The results of a query result, as its `onChange` passes them on. */
export const resultsOf = (
  result: AsyncResult.AsyncResult<Snapshot.Snapshot, unknown>,
) => (AsyncResult.isSuccess(result) ? Snapshot.results(result.value) : new Map());

/** The Model fields after a snapshot with `results`. */
export const observe = (
  model: {
    readonly seen: ReadonlyMap<string, string> | null;
    readonly glowing: ReadonlyMap<string, string>;
  },
  results: ReadonlyMap<string, string>,
) => ({
  seen: results,
  glowing:
    model.seen === null
      ? model.glowing
      : new Map([...model.glowing, ...Snapshot.ran(model.seen, results)]),
});

/** Whether `cell` should glow for its latest result. */
export const glows = (
  glowing: ReadonlyMap<string, string>,
  cell: { readonly id: string; readonly execution: string | null },
) => cell.execution !== null && glowing.get(cell.id) === cell.execution;

/** How long after the first layer a glow starts, so a wave reads top to bottom. */
export const delayOf = (layer: number) => `${Math.min(layer, 10) * 90}ms`;
