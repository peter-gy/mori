/**
 * How the browser's Back closes a sheet and leaves the page where it is.
 *
 * While a sheet is open, the browser's history has one entry more than the router knows:
 * a copy of the current one, called the step. Back leaves the step, and the page closes a
 * sheet for it. A sheet that closes by itself takes its step away again. A navigation
 * from inside a sheet leaves its step behind, and once Back arrives on it, the page goes
 * on to the entry it copies, which looks the same.
 *
 * These functions decide, and `Sheets.ts` acts on the browser's history.
 *
 * @module
 */

/** What the page remembers of its steps. */
export interface State {
  /** The router's entry the step copies, or null without a step. */
  readonly step: number | null;
  /** Whether the page asked the browser to leave a step and waits for it. */
  readonly leaving: boolean;
  /** The router's entries that lie under a step a navigation left behind. */
  readonly behind: ReadonlyArray<number>;
}

/** A page that has shown no sheet. */
export const none: State = { step: null, leaving: false, behind: [] };

/** What to do with the browser's history. */
export type Action = "push" | "back" | null;

/** Matches the steps to whether a sheet is open, with the router at entry `index`. */
export const follow = (
  state: State,
  { open, index }: { readonly open: boolean; readonly index: number },
): readonly [State, Action] => {
  if (state.leaving) {
    return [state, null];
  }
  // Entries past the current one are gone once the router goes on from here.
  const behind = [
    ...state.behind,
    ...(state.step === null || state.step === index ? [] : [state.step]),
  ].filter((entry) => entry <= index);
  if (open) {
    return state.step === index
      ? [state, null]
      : [{ step: index, leaving: false, behind }, "push"];
  }
  if (state.step === index || behind.includes(index)) {
    return [
      {
        step: null,
        leaving: true,
        behind:
          state.step === index ? behind : behind.filter((entry) => entry !== index),
      },
      "back",
    ];
  }
  return [{ step: null, leaving: false, behind }, null];
};

/** What an arrival at another entry means. */
export type Arrival =
  /** The person navigated, which the router handles. */
  | "navigated"
  /** The page left a step itself. */
  | "left"
  /** The person pressed Back on a sheet. */
  | "close"
  /** The person pressed Back on a step whose sheet is gone, and means the page. */
  | "pass";

/** What it means that the browser moved while the router is at entry `index`. */
export const arrive = (
  state: State,
  { open, index }: { readonly open: boolean; readonly index: number },
): readonly [State, Arrival] => {
  const rested = { step: null, leaving: false, behind: state.behind };
  if (state.leaving) {
    return [rested, "left"];
  }
  if (state.step === index) {
    return [rested, open ? "close" : "pass"];
  }
  return [state, "navigated"];
};
