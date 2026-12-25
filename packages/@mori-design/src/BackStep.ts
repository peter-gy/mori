/**
 * How the browser's Back closes a sheet and leaves the page where it is.
 *
 * While a sheet is open, the page has one history entry more than its router knows: a
 * copy of the current one, called the step. Back leaves the step, and the page closes a
 * sheet for it. A sheet that closes by itself takes its step away again. A navigation
 * from inside a sheet leaves the step behind, and whoever lands on it later is sent on.
 *
 * These functions decide, and `Sheets.ts` acts on the browser's history.
 *
 * @module
 */

/** What the page remembers of its step. */
export interface State {
  /** The router's entry the step copies, or null without a step. */
  readonly step: number | null;
  /** Whether the page asked the browser to leave the step and waits for it. */
  readonly leaving: boolean;
}

/** A page without a sheet. */
export const none: State = { step: null, leaving: false };

/** What to do with the browser's history. */
export type Action = "push" | "back" | null;

/** Matches the step to whether a sheet is open, with the router at entry `index`. */
export const follow = (
  state: State,
  { open, index }: { readonly open: boolean; readonly index: number },
): readonly [State, Action] => {
  if (state.leaving) {
    return [state, null];
  }
  if (open) {
    return state.step === index
      ? [state, null]
      : [{ step: index, leaving: false }, "push"];
  }
  if (state.step === null) {
    return [state, null];
  }
  // The router went on from the step, so the step lies behind the page now.
  return state.step === index ? [{ step: null, leaving: true }, "back"] : [none, null];
};

/** What an arrival at another entry means. */
export type Arrival =
  /** The person navigated, which the router handles. */
  | "navigated"
  /** The page left its step itself. */
  | "left"
  /** The person pressed Back on a sheet. */
  | "close"
  /** The person came upon a step without a sheet, which no one should notice. */
  | "pass";

/** What it means that the browser moved, onto a step when `marked`. */
export const arrive = (
  state: State,
  {
    open,
    index,
    marked,
  }: {
    readonly open: boolean;
    readonly index: number;
    readonly marked: boolean;
  },
): readonly [State, Arrival] => {
  if (state.leaving) {
    return [none, "left"];
  }
  if (state.step === index) {
    return [none, open ? "close" : "pass"];
  }
  return [none, marked ? "pass" : "navigated"];
};
