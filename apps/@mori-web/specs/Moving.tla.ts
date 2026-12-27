/**
 * A hand that moves a result while the host looks for inputs, runs come late, and the
 * person may change their mind.
 *
 * `Moving` decides what is asked and what the input takes, and the spec calls it as
 * `ResultMover` does. A target is its own answer here, so the input should end where the
 * hand let go. The notebook follows a value some time after the input took it. The host can
 * end a question without an answer, as when the run of the value before gets in its way,
 * unless it was asked once more after everything came to rest.
 *
 * @covers apps/@mori-web/src/views/results/Moving.ts 3b0fb7eed9297f21
 * @bounds two gestures, two targets each, answers and runs that come at any time
 * @omits a refused commit, which ends the gesture with a message, and what `Sent.ts` does
 *   with several values, which ValueWrites.tla.ts checks. A target that no input gives, which
 *   leaves the input as it is.
 * @mutation asksAtOnce oneQuestionIsOut the wait for the answer before the next question,
 *   so the host works for one target at a time
 * @mutation takesAnyAnswer nothingMovesAfterEscape the number of the question, so an answer
 *   to a gesture that was taken back is dropped
 * @mutation commitsAtOnce everyPictureShows the wait for the notebook, so each value is seen
 *   before the next
 * @mutation dropsTheLast endsWhereTheHandLetGo the target that waits as the hand lets go
 * @mutation givesUpEarly endsWhereTheHandLetGo the last try for a question that ended early
 * @mutation forgetsTheAnswer releasedGestureEnds the end of a question, so the next one goes out
 * @module
 */
import * as Moving from "../src/views/results/Moving.ts";

const variant = "none" as
  | "none"
  | "asksAtOnce"
  | "takesAnyAnswer"
  | "commitsAtOnce"
  | "dropsTheLast"
  | "givesUpEarly"
  | "forgetsTheAnswer";

type Target = 1 | 2 | 3 | 4;

let gesture: Moving.State | null = null;
let aimed = 0;
let questions = 0;

// What is out at the host, by its number and target: the question of the gesture, and the
// last one of a gesture that was taken back.
let out: {
  readonly question: number;
  readonly target: number;
  readonly again: boolean;
} | null = null;
let old: { readonly question: number; readonly target: number } | null = null;

// The input's value, and whether the notebook shows what became of it.
let input = 0;
let follows = true;

// For the rules: where the last gesture has to leave the input, whether it is through, and
// what went wrong.
let expected = 0;
let through = true;
let escaped = false;
let movedAfterEscape = false;
let skipped = false;
let doubled = false;

const go = (state: Moving.State) => {
  const free = variant === "asksAtOnce" ? { ...state, asked: null } : state;
  const step = Moving.next(
    free,
    questions + 1,
    variant === "commitsAtOnce" ? true : follows,
  );

  if (step.ask !== null) {
    questions = step.ask.question;
    doubled = doubled || out !== null;
    out = step.ask;
  }
  if (step.commit !== null) {
    skipped = skipped || !follows;
    movedAfterEscape = movedAfterEscape || escaped;
    input = step.commit;
    follows = false;
  }
  through = Moving.isDone(step.state);
  gesture = through ? null : step.state;
};

// The pointer moves, which begins a gesture when none is under way.
export const move = () => {
  if (aimed >= 4 || (gesture !== null && gesture.released)) {
    return;
  }
  const held = gesture ?? Moving.begin(input);
  if (gesture === null && !follows) {
    return;
  }
  aimed = aimed + 1;
  const target: Target = aimed === 1 ? 1 : aimed === 2 ? 2 : aimed === 3 ? 3 : 4;
  expected = target;
  escaped = false;
  go(Moving.aim(held, target));
};

export const letGo = () => {
  if (gesture === null || gesture.released) {
    return;
  }
  go(
    Moving.release(variant === "dropsTheLast" ? { ...gesture, target: null } : gesture),
  );
};

export const escape = () => {
  if (gesture === null) {
    return;
  }
  const start = Moving.undone(gesture);
  expected = gesture.start;
  if (start !== null) {
    input = start;
    follows = false;
  }
  if (out !== null) {
    old = out;
    out = null;
  }
  gesture = null;
  through = true;
  escaped = true;
};

/** @fair */
export const answer = () => {
  const reply = out;
  if (reply === null || gesture === null) {
    return;
  }
  out = null;
  go(
    variant === "forgetsTheAnswer"
      ? gesture
      : Moving.answered(gesture, reply.question, reply.target),
  );
};

/** The host ends the question before it is through. */
export const endEarly = () => {
  const reply = out;
  if (reply === null || gesture === null || reply.again) {
    return;
  }
  out = null;
  go(Moving.answered(gesture, reply.question, null, variant !== "givesUpEarly"));
};

/** The answer to a question of a gesture that was taken back. @fair */
export const answerLate = () => {
  const reply = old;
  if (reply === null) {
    return;
  }
  old = null;
  if (variant === "takesAnyAnswer") {
    movedAfterEscape = movedAfterEscape || escaped;
    input = reply.target;
  } else if (gesture !== null) {
    go(Moving.answered(gesture, reply.question, reply.target));
  }
};

/** @fair */
export const follow = () => {
  if (follows) {
    return;
  }
  follows = true;
  if (gesture !== null) {
    go(gesture);
  }
};

export const rest = () => {
  if (gesture === null && old === null && follows) {
    process.exit();
  }
};

export const oneQuestionIsOut = () => !doubled;

export const nothingMovesAfterEscape = () => !movedAfterEscape;

export const everyPictureShows = () => !skipped;

export const endsWhereTheHandLetGo = () => !through || input === expected;

const isThrough = () => through;

/** @leadsTo isThrough */
export const releasedGestureEnds = () => gesture !== null && gesture.released;
