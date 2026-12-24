/**
 * One client's changes to a value that others change too, sent one conditional write at a
 * time. `CanvasWrites.ts` fills in the canvas, and `CanvasWrites.tla.ts` checks these
 * functions against other writers, a slow stream and lost answers.
 *
 * A patch says what the client changed and nothing else, so it applies to whatever the
 * value is by then. `merge` puts a later patch on top of an earlier one.
 *
 * Every function is pure, and the module imports nothing.
 *
 * @module
 */

/**
 * A revision of the value.
 *
 * An etag that names content comes back when someone takes a change back, so a document
 * also counts its versions. A file's etag is new with every write, and `version` is null.
 */
export interface Revision {
  readonly etag: string;
  readonly version: number | null;
}

/** A write on its way, and the revision it names as its precondition. */
interface Sending<P> {
  readonly patch: P;
  readonly base: Revision;
}

/** One client's writes. */
export interface State<P> {
  /** Changes not sent yet. */
  readonly pending: P | null;
  /** The write in flight. */
  readonly sending: Sending<P> | null;
  /**
   * A write the host took while the stream still shows an earlier revision, kept on top
   * of the stream's value until it catches up.
   */
  readonly accepted: {
    readonly patch: P;
    readonly base: Revision;
    /** The version the host gave the write, or null where it counts none. */
    readonly version: number | null;
  } | null;
  /** The revision a write failed on, which the next one waits to see replaced. */
  readonly failedOn: Revision | null;
}

/** Puts a later patch on top of an earlier one. */
type Merge<P> = (earlier: P, later: P) => P;

/** How a write failed: on a newer revision, with no answer, or for good. */
export type Failure = "stale" | "unknown" | "refused";

/** Whether the stream moved past `earlier`. */
const isPast = (shown: Revision, earlier: Revision) =>
  shown.version === null || earlier.version === null
    ? shown.etag !== earlier.etag
    : shown.version > earlier.version;

/** Whether the stream shows a write on `base` that the host took as `version`. */
const shows = (
  shown: Revision,
  { base, version }: { readonly base: Revision; readonly version: number | null },
) =>
  shown.version === null || version === null
    ? shown.etag !== base.etag
    : shown.version >= version;

/** Records a local change. */
export const change = <P>(state: State<P>, patch: P, merge: Merge<P>): State<P> => ({
  ...state,
  pending: state.pending === null ? patch : merge(state.pending, patch),
});

/**
 * The write to send now, given the revision the stream shows, or null when one is in
 * flight, nothing is pending, or the stream does not show what the last write needs.
 */
export function send<P>(
  state: State<P>,
  shown: Revision | null,
): { readonly state: State<P>; readonly write: Sending<P> } | null {
  const { pending, sending, accepted, failedOn } = state;
  if (
    pending === null ||
    sending !== null ||
    accepted !== null ||
    shown === null ||
    (failedOn !== null && !isPast(shown, failedOn))
  ) {
    return null;
  }
  const write = { patch: pending, base: shown };
  return { state: { ...state, pending: null, sending: write, failedOn: null }, write };
}

/** The host took the write in flight as `written`, while the stream shows `shown`. */
export function succeeded<P>(
  state: State<P>,
  written: Revision,
  shown: Revision | null,
): State<P> {
  const { sending } = state;
  if (sending === null) {
    return state;
  }
  const { patch, base } = sending;
  const accepted = { patch, base, version: written.version };
  // A write that changed nothing keeps the etag of its base.
  const reflected =
    written.etag === base.etag || (shown !== null && shows(shown, accepted));

  return { ...state, sending: null, accepted: reflected ? null : accepted };
}

/**
 * The write in flight failed. Its patch goes back below the changes made since, unless
 * the host refused it for good. A patch the host may have taken is safe to send again,
 * since a write names the revision it replaces.
 */
export function failed<P>(
  state: State<P>,
  failure: Failure,
  merge: Merge<P>,
): State<P> {
  const { sending, pending } = state;
  if (sending === null) {
    return state;
  }
  return failure === "refused"
    ? { ...state, sending: null }
    : {
        ...state,
        sending: null,
        pending: pending === null ? sending.patch : merge(sending.patch, pending),
        failedOn: sending.base,
      };
}

/** Some time passed since a write got no answer, so it may go again. */
export const retried = <P>(state: State<P>): State<P> => ({ ...state, failedOn: null });

/** The stream shows `shown`, which drops an accepted write it holds. */
export const observed = <P>(state: State<P>, shown: Revision | null): State<P> =>
  state.accepted !== null && shown !== null && shows(shown, state.accepted)
    ? { ...state, accepted: null }
    : state;

/** The changes the stream does not show yet, from the earliest to the latest. */
export const unshown = <P>(state: State<P>): ReadonlyArray<P> =>
  [state.accepted?.patch, state.sending?.patch, state.pending].filter(
    (patch): patch is NonNullable<P> => patch !== undefined && patch !== null,
  );

/** Whether every change has been written and the stream shows it. */
export const settled = <P>(state: State<P>) =>
  state.pending === null && state.sending === null && state.accepted === null;
