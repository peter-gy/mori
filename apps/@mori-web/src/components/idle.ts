/**
 * Gives the browser its turn, now or once it has nothing better to do.
 *
 * @module
 */
import { Effect } from "effect";

/** How long the page may stay busy before the work starts anyway, in milliseconds. */
const patience = 5000;

/**
 * Succeeds once the page has drawn and handled what people did, for work that a later
 * visit or press will want. Safari has no idle callback, so there it waits a second.
 */
export const idle = Effect.callback<void>((resume) => {
  const done = () => resume(Effect.void);
  if ("requestIdleCallback" in globalThis) {
    const waiting = globalThis.requestIdleCallback(done, { timeout: patience });
    return Effect.sync(() => globalThis.cancelIdleCallback(waiting));
  }
  const waiting = setTimeout(done, 1000);
  return Effect.sync(() => clearTimeout(waiting));
});

/** Lets the browser draw and answer people before the work goes on. */
export const pause = () =>
  new Promise<void>((resume) => {
    setTimeout(resume, 0);
  });
