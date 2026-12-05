/**
 * Which cells just got a new result, or an agent's call just touched, so a view can
 * mark them for a moment.
 *
 * A view keeps the last {@link Snapshot.results} it saw and the key each cell most
 * recently glowed for: the execution it settled with, or an agent's call that named
 * or ran it, which {@link agentCalls} reports from the page's WebMCP calls. A glow
 * keyed by {@link glowOf} mounts once per key, so its animation plays once however
 * often the view renders, and the first snapshot a view sees marks nothing. Both are
 * maps by cell id, since a host may name a cell `constructor` or `__proto__`.
 *
 * @module
 */
import * as Calls from "@mori/agent/Calls";
import type * as View from "@mori/view/View";
import * as Snapshot from "@mori/view/Snapshot";
import { Clock, Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Subscription } from "effect/ui";
import { cellOf } from "../agent/Bridge.ts";

const Results = Schema.ReadonlyMap(Schema.String, Schema.String);

/** The Model fields a view adds to follow new results. */
export const AfterglowFields = {
  /** The results of the last snapshot, or null before the first one. */
  seen: Schema.NullOr(Results),
  /**
   * The key each cell most recently glowed for after the first snapshot: an execution,
   * or an agent's call.
   */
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

const agentKey = "agent:";

/** The payload of a view's message for cells an agent's call named or ran. */
export const TouchedCells = { cells: Schema.Array(Schema.String), key: Schema.String };

/** The cells each agent call on the view's notebook named or ran, as `touched`. */
export const agentCalls = <Msg>(
  props: View.Props,
  touched: (touch: {
    readonly cells: ReadonlyArray<string>;
    readonly key: string;
  }) => Msg,
) =>
  Subscription.make("agent-calls", [props.host, props.notebook], ([host, notebook]) =>
    Calls.calls.pipe(
      Stream.filter(
        (call) =>
          call.host === host && call.notebook === notebook && call.cells.length > 0,
      ),
      Stream.zipWithIndex,
      Stream.mapEffect(([call, index]) =>
        Effect.map(Clock.currentTimeMillis, (time) =>
          touched({ cells: call.cells, key: `${agentKey}${time}-${index}` }),
        ),
      ),
    ),
  );

/** The Model fields after an agent's call touched the cells `references` name. */
export const touch = (
  model: { readonly glowing: ReadonlyMap<string, string> },
  snapshot: Snapshot.Snapshot,
  references: ReadonlyArray<string>,
  key: string,
) => ({
  glowing: new Map([
    ...model.glowing,
    ...references.flatMap((reference): ReadonlyArray<[string, string]> => {
      const cell = cellOf(snapshot, reference);
      return cell === undefined ? [] : [[cell.id, key]];
    }),
  ]),
});

/**
 * The key of the glow `cell` shows for its latest result or an agent's latest call on
 * it, or undefined when it shows none.
 */
export const glowOf = (
  glowing: ReadonlyMap<string, string>,
  cell: { readonly id: string; readonly execution: string | null },
) => {
  const key = glowing.get(cell.id);
  return key !== undefined && (key === cell.execution || key.startsWith(agentKey))
    ? key
    : undefined;
};

/** How long after the first layer a glow starts, so a wave reads top to bottom. */
export const delayOf = (layer: number) => `${Math.min(layer, 10) * 90}ms`;
