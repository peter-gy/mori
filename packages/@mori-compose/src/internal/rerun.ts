/**
 * The runs a link owes its notebook, from the moment it wants one until the notebook
 * admitted it and the run completed.
 *
 * A link wants its own cell run again once its source binds a name it waits for, and
 * wants the cells that read a name run once it commits a new sample of that name. Each
 * want names the revisions that call for it. The link asks at its next refresh, one
 * request at a time. A declined or failed request leaves the want owed, so the next
 * refresh asks again. An admitted run serves the want once it completes, whether it ran
 * the cells or was cancelled first, so the link never asks twice for the same
 * revisions. A want for newer revisions that arrives meanwhile waits for that run to
 * complete and is then owed. A run reads what its names hold as it begins, so it may have
 * read those revisions too, and then nothing is owed.
 *
 * The module imports only types, so `specs/LinkRerun.tla.ts` checks this reducer.
 *
 * @module
 */
import type { Data } from "effect";

/** The cells a link wants run, and the revisions that call for the run. */
export interface Want {
  /** Names the revisions, so a want the link already served is recognized. */
  readonly key: string;
  readonly cells: ReadonlyArray<string>;
}

/** Where one of a link's wants stands. */
export type State = Data.TaggedEnum<{
  /** Nothing is owed. `served` is the key of the want the last completed run served. */
  Idle: { readonly served: string | null };
  /** A run is owed, and the link asks for it at its next refresh. */
  Owed: { readonly want: Want };
  /** The request for `want` is out. `next` is a want that arose meanwhile. */
  Asking: { readonly want: Want; readonly next: Want | null };
  /** The notebook admitted `run` for `want`, which has not completed. */
  Admitted: { readonly want: Want; readonly run: string; readonly next: Want | null };
}>;

/** What happens to a want. */
export type Event = Data.TaggedEnum<{
  /** The link wants the cells run for the named revisions. */
  Wanted: { readonly want: Want };
  /** The link refreshes and asks for an owed run. */
  Refreshed: Record<never, never>;
  /** The notebook admitted `run`, or declined with null. */
  Answered: { readonly run: string | null };
  /** The request failed. */
  Failed: Record<never, never>;
  /** The cells already read the revisions that call for an owed run. */
  Read: Record<never, never>;
  /** The admitted run completed, whether it ran the cells or was cancelled first. */
  Completed: { readonly run: string };
}>;

/** A request for the notebook to run `cells`, which the link sends after a step. */
export interface Ask {
  readonly cells: ReadonlyArray<string>;
}

/** A want that nothing asked for yet. */
export const initial: State = { _tag: "Idle", served: null };

const merge = (held: Want | null, want: Want): Want =>
  held === null
    ? want
    : {
        key: want.key,
        cells: [
          ...held.cells,
          ...want.cells.filter((cell) => !held.cells.includes(cell)),
        ],
      };

/** The state after `event`, and the request to send, if any. */
export const step = (state: State, event: Event): readonly [State, Ask | null] => {
  switch (event._tag) {
    case "Wanted": {
      const { want } = event;

      switch (state._tag) {
        case "Idle":
          return [state.served === want.key ? state : { _tag: "Owed", want }, null];
        case "Owed":
          return [{ _tag: "Owed", want: merge(state.want, want) }, null];
        case "Asking":
        case "Admitted":
          return [
            state.want.key === want.key
              ? state
              : { ...state, next: merge(state.next, want) },
            null,
          ];
      }
      return [state, null];
    }
    case "Refreshed":
      return state._tag === "Owed"
        ? [
            { _tag: "Asking", want: state.want, next: null },
            { cells: state.want.cells },
          ]
        : [state, null];
    case "Answered":
      if (state._tag !== "Asking") {
        return [state, null];
      }
      return event.run === null
        ? [{ _tag: "Owed", want: merge(state.want, state.next ?? state.want) }, null]
        : [
            { _tag: "Admitted", want: state.want, run: event.run, next: state.next },
            null,
          ];
    case "Failed":
      return state._tag === "Asking"
        ? [{ _tag: "Owed", want: merge(state.want, state.next ?? state.want) }, null]
        : [state, null];
    case "Read":
      return state._tag === "Owed"
        ? [{ _tag: "Idle", served: state.want.key }, null]
        : [state, null];
    case "Completed":
      if (state._tag !== "Admitted" || state.run !== event.run) {
        return [state, null];
      }
      return state.next === null
        ? [{ _tag: "Idle", served: state.want.key }, null]
        : [{ _tag: "Owed", want: state.next }, null];
  }
  return [state, null];
};
