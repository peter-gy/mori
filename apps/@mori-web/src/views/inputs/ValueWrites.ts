/**
 * How a control changes one value the host keeps, such as a slider over a live input or
 * over a number in a cell's source.
 *
 * A person changes the value faster than the host answers. The control sends one change
 * at a time and keeps only the latest of those made meanwhile, so the last value wins and
 * every value shown on the way is the person's own. Each change names the revision the
 * person saw as they began it. When that was the control's own work, an earlier change
 * on its way or taken since, the change goes on from there. When someone else changed
 * the value first, the host refuses the change and the control shows their value.
 *
 * Every function is pure. A control keeps a {@link State} in its model, and
 * `ValueWrites.tla.ts` checks them against a slow stream and a peer.
 *
 * @module
 */
import type { Schema } from "effect";

/**
 * A revision of the value: what the host calls it, and its place in the host's count.
 *
 * Only the count tells two revisions apart. An etag names content, so it comes back once
 * someone takes a change back.
 */
export interface Revision {
  readonly name: string;
  readonly version: number;
}

/** One control's changes that the stream does not show yet. */
export interface State {
  /** The change on its way, and the revision it names as its precondition. */
  readonly sending: Write | null;
  /** The latest change made while another was on its way, and what its person saw. */
  readonly next: { readonly value: Schema.Json; readonly seen: Revision } | null;
  /** The latest change the host took. */
  readonly taken: {
    readonly value: Schema.Json;
    /** The revision it wrote. */
    readonly revision: Revision;
    /** The version from which every change up to that revision is this control's own. */
    readonly since: number;
  } | null;
}

/** A change to send: the value, and the revision it replaces. */
export interface Write {
  readonly value: Schema.Json;
  readonly base: Revision;
}

/** What a step leaves, with the change to send now, if any. */
export interface Step {
  readonly state: State;
  readonly write: Write | null;
}

/** A control that changed nothing. */
export const initial: State = { sending: null, next: null, taken: null };

/**
 * The person settled on `value`, having begun at the revision `seen`. It goes out now,
 * or replaces the change that waits for the one on its way.
 */
export function change(state: State, value: Schema.Json, seen: Revision): Step {
  const { sending, taken } = state;
  if (sending !== null) {
    return { state: { ...state, next: { value, seen } }, write: null };
  }
  const own =
    taken !== null &&
    seen.version >= taken.since &&
    seen.version < taken.revision.version;
  const base = own ? taken.revision : seen;
  const write = { value, base };

  return { state: { ...state, sending: write }, write };
}

/**
 * The host took the change on its way as `revision`, and holds `value` now. The change
 * that waited goes out on top of it.
 */
export function succeeded(
  state: State,
  { value, revision }: { readonly value: Schema.Json; readonly revision: Revision },
): Step {
  const { sending, next, taken } = state;
  if (sending === null) {
    return { state, write: null };
  }
  const { base } = sending;
  const follows = taken !== null && taken.revision.version === base.version;
  const step: State = {
    sending: null,
    next: null,
    taken: {
      value,
      revision,
      since: follows ? taken.since : base.version,
    },
  };

  return next === null
    ? { state: step, write: null }
    : change(step, next.value, next.seen);
}

/** The host refused the change on its way, or nobody knows. What waited goes with it. */
export const failed = (state: State): State => ({
  ...state,
  sending: null,
  next: null,
});

/**
 * The value to show: the person's latest, until the stream shows the revision that holds
 * it, and the host's `value`, of its `version`th revision, after that.
 */
export function shown(
  state: State,
  { value, version }: { readonly value: Schema.Json; readonly version: number },
): Schema.Json {
  const own =
    state.next ??
    state.sending ??
    (state.taken !== null && state.taken.revision.version > version
      ? state.taken
      : null);

  return own === null ? value : own.value;
}
