/**
 * How a client writes the shared canvas while others write it too.
 *
 * The canvas lives in the notebook's app config, and `mori.notebook.configure` replaces
 * it only if the app config is still the one the client read. A client keeps its own
 * changes as a {@link Canvas.Patch}, sends one write at a time based on the app config
 * etag its stream shows, and shows the stream's canvas with every change the host has
 * not reflected yet applied on top. A write that meets a newer canvas keeps its patch and
 * goes again once the stream shows that canvas, so a person's drag and an agent's frame
 * both land.
 *
 * Every function is pure. The Canvas view keeps a {@link State} in its model.
 *
 * @module
 */
import * as Canvas from "@mori/protocol/Canvas";
import { Schema } from "effect";

/** A patch and the app config etag it was written against. */
const Write = Schema.Struct({ patch: Canvas.Patch, base: Schema.String });

/** One client's canvas writes. */
export const State = Schema.Struct({
  /** Changes not sent yet. */
  pending: Schema.NullOr(Canvas.Patch),
  /** The write in flight and the app config etag it was based on. */
  sending: Schema.NullOr(Write),
  /**
   * A write the host accepted while the stream still showed its base, kept on top of
   * the stream's canvas until the stream moves past that base.
   */
  accepted: Schema.NullOr(Write),
  /** The base of a write the host refused as stale, which the next write must not reuse. */
  stale: Schema.NullOr(Schema.String),
});
export type State = typeof State.Type;

/** A client that has written nothing. */
export const initial: State = {
  pending: null,
  sending: null,
  accepted: null,
  stale: null,
};

/** Records a local change. */
export const change = (state: State, patch: Canvas.Patch): State => ({
  ...state,
  pending: state.pending === null ? patch : Canvas.merge(state.pending, patch),
});

/**
 * The write to send now, given the app config etag the stream shows, or null when one
 * is in flight, nothing is pending, the stream has not moved past a stale base, or it
 * does not show an accepted write yet.
 */
export function send(
  state: State,
  etag: string | null,
): {
  readonly state: State;
  readonly write: { readonly patch: Canvas.Patch; readonly base: string };
} | null {
  if (
    state.sending !== null ||
    state.accepted !== null ||
    state.pending === null ||
    etag === null ||
    etag === state.stale
  ) {
    return null;
  }
  const write = { patch: state.pending, base: etag };
  return { state: { ...state, pending: null, sending: write }, write };
}

/**
 * The host accepted the write in flight. `written` is the etag it answered with and
 * `shown` the one the stream shows now.
 *
 * The stream shows the write once it has moved past the write's base. An app config's
 * etag names its content, so a write that changed nothing answers with its own base, and
 * the stream shows it already.
 */
export function succeeded(
  state: State,
  { written, shown }: { readonly written: string; readonly shown: string | null },
): State {
  const sent = state.sending;
  if (sent === null) {
    return state;
  }
  const reflected = shown !== sent.base || written === sent.base;
  return {
    ...state,
    sending: null,
    stale: null,
    accepted: reflected
      ? null
      : {
          patch:
            state.accepted === null
              ? sent.patch
              : Canvas.merge(state.accepted.patch, sent.patch),
          base: sent.base,
        },
  };
}

/**
 * The host refused the write in flight. A stale write keeps its patch for the next
 * write, which waits for the stream to show the newer canvas. Any other refusal drops it.
 */
export function failed(state: State, stale: boolean): State {
  const sent = state.sending;
  if (sent === null) {
    return state;
  }
  return stale
    ? {
        ...state,
        sending: null,
        stale: sent.base,
        pending:
          state.pending === null ? sent.patch : Canvas.merge(sent.patch, state.pending),
      }
    : { ...state, sending: null };
}

/** The stream shows the app config `etag`, which drops an accepted write it now reflects. */
export const observed = (state: State, etag: string | null): State =>
  state.accepted !== null && etag !== state.accepted.base
    ? { ...state, accepted: null }
    : state;

/** The canvas to show: the stream's canvas with every change it does not reflect yet. */
export function shown(canvas: Canvas.Canvas, state: State): Canvas.Canvas {
  let next = canvas;
  for (const patch of [state.accepted?.patch, state.sending?.patch, state.pending]) {
    if (patch !== undefined && patch !== null) {
      next = Canvas.apply(next, patch);
    }
  }
  return next;
}

/** Whether every change has been written and the stream shows it. */
export const settled = (state: State) =>
  state.pending === null && state.sending === null && state.accepted === null;
