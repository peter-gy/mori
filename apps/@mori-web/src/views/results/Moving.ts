/**
 * How a person moves a result: which question goes to the host, and which value to the
 * input.
 *
 * A hand moves faster than the host answers. One question is out at a time, and the next
 * is for the newest target, so nothing in between is asked. The input takes each answer as
 * soon as the notebook followed the one before, and always the last one. Escape puts the
 * input back to where the gesture found it, and an answer that comes after that is
 * dropped.
 *
 * A question can end before the host is through, when its time runs out or when the run of
 * the value before gets in its way. The place where the hand let go is then asked for once
 * more, after everything has come to rest.
 *
 * Every function is pure. `ResultMover.ts` sends what {@link next} asks for, and
 * `Moving.tla.ts` checks them against answers and runs that come late.
 *
 * @module
 */

/** A gesture that is not through. */
export interface State {
  /** The input's value as the gesture began. */
  readonly start: number;
  /** The newest target, until it is asked. */
  readonly target: number | null;
  /** The target that was asked last. */
  readonly last: number | null;
  /** Whether the question for it ended before the host was through. */
  readonly short: boolean;
  /** The question that is out. */
  readonly asked: number | null;
  /** The value of the last answer, until the input takes it. */
  readonly value: number | null;
  /** Whether the input took a value of this gesture. */
  readonly moved: boolean;
  /** Whether the hand let go. */
  readonly released: boolean;
}

/** What to do now, if anything: ask for a target, or give the input a value. */
export interface Step {
  readonly state: State;
  readonly ask: {
    readonly question: number;
    readonly target: number;
    /** Whether the host is asked once more for the same target, and may take its time. */
    readonly again: boolean;
  } | null;
  readonly commit: number | null;
}

/** A gesture that begins while the input holds `start`. */
export const begin = (start: number): State => ({
  start,
  target: null,
  last: null,
  short: false,
  asked: null,
  value: null,
  moved: false,
  released: false,
});

/** The hand is at `target`. */
export const aim = (state: State, target: number): State => ({ ...state, target });

/** The hand let go. What it aimed at last still counts. */
export const release = (state: State): State => ({ ...state, released: true });

/**
 * The host answered `question` with a value, or with null when no value helps. `short` says
 * that it was not through.
 */
export const answered = (
  state: State,
  question: number,
  value: number | null,
  short = false,
): State =>
  state.asked === question
    ? { ...state, asked: null, value: value ?? state.value, short }
    : state;

/**
 * Takes the next step. `question` names a question that goes out now, and `follows` says
 * whether the notebook shows what became of the input's last value.
 */
export function next(state: State, question: number, follows: boolean): Step {
  const { asked, target, last, short, released, value, moved } = state;
  const commits = value !== null && follows;
  const again = target === null && short && released && value === null && follows;
  const wanted = again ? last : target;
  const asks = asked === null && wanted !== null;

  return {
    state: {
      ...state,
      target: asks ? null : target,
      last: asks ? wanted : last,
      short: asks ? false : short,
      asked: asks ? question : asked,
      value: commits ? null : value,
      moved: moved || commits,
    },
    ask: asks ? { question, target: wanted, again } : null,
    commit: commits ? value : null,
  };
}

/** Whether the hand let go and everything it asked for is done. */
export const isDone = ({ released, asked, target, short, value }: State) =>
  released && asked === null && target === null && !short && value === null;

/** The value that takes the gesture back, or null when the input has not moved. */
export const undone = ({ start, moved }: State): number | null =>
  moved ? start : null;
