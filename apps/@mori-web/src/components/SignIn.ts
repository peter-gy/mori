/**
 * Takes a browser without a session to the place that hands one out.
 *
 * `mori web --sign-in <path>` names that place, such as an entry a reverse proxy opens for
 * the people it knows. It sends the browser back with a launch link to the address it
 * came from, which this module passes on as `to`.
 *
 * @module
 */
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

/** Set while the tab is out for a session, so a place that hands out none is asked once. */
const askedKey = "mori-web-sign-in";

/** Notes that the tab has a session, so it may go by itself again once that ends. */
export const forget = () => {
  try {
    globalThis.sessionStorage.removeItem(askedKey);
  } catch {
    // A tab without storage never goes by itself.
  }
};

/** Whether the tab may go without being told to, which it may do once per session. */
const isFirst = () => {
  try {
    const asked = globalThis.sessionStorage.getItem(askedKey) !== null;
    globalThis.sessionStorage.setItem(askedKey, "1");
    return !asked;
  } catch {
    return false;
  }
};

/**
 * Leaves for `path`, by itself only on the tab's first try, and ends when the page is
 * still here a while later, as after Back.
 */
export const Leave = Command.make(
  "Leave",
  { args: { path: Schema.String, asked: Schema.Boolean } },
  ({ path, asked }) =>
    Effect.suspend(() => {
      const { origin, pathname, search } = globalThis.location;
      const address = new URL(path, origin);
      if (address.origin !== origin || !(isFirst() || asked)) {
        return Effect.void;
      }
      address.searchParams.set("to", pathname + search);
      globalThis.location.replace(address);
      return Effect.sleep("5 seconds");
    }),
);
