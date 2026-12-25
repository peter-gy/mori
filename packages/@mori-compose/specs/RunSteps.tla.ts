/**
 * The steps of one composite run, which go on side by side in `Coordinator.ts` where
 * nothing orders them.
 *
 * `Plan.make` groups a run's cells into steps of one engine each and names the steps each
 * one waits for: the one before it on its engine, every one that holds a cell it reads
 * from, and, for an engine that reaches outside the document, the ones of its like. The
 * last two are one rule here, a step that waits for another engine's. A person relies on a cell finding what it reads, on an engine working on one
 * thing at a time, and on a run that ended having nothing left at work. A cancellation
 * may come at any moment.
 *
 * The first two steps run on two engines, and the third runs on the first engine and
 * reads from the second.
 *
 * @covers packages/@mori-compose/src/Coordinator.ts#make.orchestrate 4b4359fbf5fee39a
 * @covers packages/@mori-compose/src/Coordinator.ts#make.work b4ab3919dac3c926
 * @covers packages/@mori-compose/src/Plan.ts#ordered 677aa70cdfffa639
 * @bounds three steps on two engines, one cancellation
 * @omits what one step does with its engine, which CompositeRuntime.tla.ts covers, and the
 *   order `Plan.make` puts the cells in, which Plan.test.ts holds to the rule written
 *   another way
 * @mutation ignoresReads readerFindsWhatItReads a step waits for the steps it reads from
 * @mutation sharesEngine engineHoldsOneAttempt a step waits for the one before it on its engine
 * @mutation endsEarly endedRunIsAtRest a run ends once all of its steps have
 * @mutation strandsWaiters cancelledRunEnds a step that never began still lets go of those that wait for it
 * @mutation beginsFenced cancelledRunStartsNothing a step that waited looks at the fence before it begins
 * @module
 */
const variant = "none" as
  | "none"
  | "ignoresReads"
  | "sharesEngine"
  | "endsEarly"
  | "strandsWaiters"
  | "beginsFenced";

type Step = "one" | "two" | "three";
type State = "waiting" | "working" | "ended" | "dropped";

const steps: ReadonlyArray<Step> = ["one", "two", "three"];
/** The steps before each one on its engine, and those that hold a cell it reads. */
const engineBefore: Readonly<Record<Step, ReadonlyArray<Step>>> = {
  one: [],
  two: [],
  three: ["one"],
};
const readsFrom: Readonly<Record<Step, ReadonlyArray<Step>>> = {
  one: [],
  two: [],
  three: ["two"],
};

let one: State = "waiting";
let two: State = "waiting";
let three: State = "waiting";
let fenced = false;
let done = false;
/** Whether a step began without the values it reads, or after the run was fenced. */
let missed = false;
let lateStart = false;

const stateOf = (step: Step) => (step === "one" ? one : step === "two" ? two : three);
const set = (step: Step, state: State) => {
  if (step === "one") {
    one = state;
  } else if (step === "two") {
    two = state;
  } else {
    three = state;
  }
};
const over = (step: Step) => stateOf(step) === "ended" || stateOf(step) === "dropped";

/** work(): the step waits for those before it, and then looks at the fence. */
/** @fair */
export const begin = (step: Step) => {
  if (stateOf(step) !== "waiting" || done) {
    return;
  }
  const after = [
    ...(variant === "sharesEngine" ? [] : engineBefore[step]),
    ...(variant === "ignoresReads" ? [] : readsFrom[step]),
  ];

  if (
    after.some((before) =>
      variant === "strandsWaiters" ? stateOf(before) !== "ended" : !over(before),
    )
  ) {
    return;
  }
  if (fenced && variant !== "beginsFenced") {
    set(step, "dropped");
    return;
  }
  missed =
    missed || (!fenced && readsFrom[step].some((read) => stateOf(read) !== "ended"));
  lateStart = lateStart || fenced;
  set(step, "working");
};

/** The attempt of a step ended, also because a cancellation cut it short. */
/** @fair */
export const end = (step: Step) => {
  if (stateOf(step) === "working") {
    set(step, "ended");
  }
};

/** A cancellation fences the run and cancels every child run at work. */
export const cancel = () => {
  if (!done) {
    fenced = true;
  }
};

/** orchestrate(): the run reports its end after its steps. */
/** @fair */
export const finish = () => {
  if (!done && (variant === "endsEarly" ? over("one") : steps.every(over))) {
    done = true;
  }
};

export const stops = () => {
  if (done && steps.every((step) => stateOf(step) !== "working")) {
    process.exit();
  }
};

// Rules

/** A cell that reads from another finds what that one bound, unless the run was cut. */
export const readerFindsWhatItReads = () => !missed;

/** An engine works on one step at a time. */
export const engineHoldsOneAttempt = () => !(one === "working" && three === "working");

/** A run that ended has nothing left at work. */
export const endedRunIsAtRest = () =>
  !done || steps.every((step) => stateOf(step) !== "working");

/** Nothing begins once somebody cancelled the run. */
export const cancelledRunStartsNothing = () => !lateStart;

/**
 * A run ends, also a cancelled one.
 *
 * @eventually
 */
export const cancelledRunEnds = () => done;
