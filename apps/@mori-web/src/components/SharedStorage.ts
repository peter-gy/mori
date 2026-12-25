/**
 * What the browser keeps for every tab of the app.
 *
 * @module
 */
import { Context } from "effect";

/** The storage every tab shares, or undefined where it is blocked. */
export const SharedStorage = Context.Reference<Storage | undefined>(
  "web/SharedStorage",
  {
    defaultValue: () => {
      try {
        return "document" in globalThis ? globalThis.localStorage : undefined;
      } catch {
        return undefined;
      }
    },
  },
);
