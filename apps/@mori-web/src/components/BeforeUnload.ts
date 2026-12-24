/**
 * Asks before the page goes, while leaving would lose something.
 *
 * @module
 */
import { Subscription } from "effect/ui";
import { Effect, Stream } from "effect";

const ask = (event: BeforeUnloadEvent) => event.preventDefault();

/** Makes the browser ask before the page goes, for as long as it runs. */
export const askBeforeUnload = Subscription.make(
  "ask-before-unload",
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => globalThis.addEventListener("beforeunload", ask)),
      () => Effect.sync(() => globalThis.removeEventListener("beforeunload", ask)),
    ),
  ),
);
