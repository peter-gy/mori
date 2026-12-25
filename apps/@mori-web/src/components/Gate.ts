/**
 * Keeps the app behind the session gate.
 *
 * The gate of an app that has been open stands over it in a modal `dialog`, so the
 * browser takes everything under it away from the pointer, the keyboard and screen
 * readers, and what people did there stays as it is.
 *
 * @module
 */
import { Effect } from "effect";
import { Mount } from "effect/ui";

/** Only a session opens the gate, so the browser may not close it. */
const stay = (event: Event) => event.preventDefault();

const canFocus = (element: Element | null): element is HTMLElement =>
  element?.isConnected === true && "focus" in element;

/** Opens the dialog over the page, and gives the focus back once it goes. */
export const StandOver = Mount.make("StandOver", {}, (node: HTMLDialogElement) =>
  Effect.gen(function* () {
    const before = document.activeElement;
    const waiting = new AbortController();
    node.addEventListener("cancel", stay, { signal: waiting.signal });
    // Some browsers let a second Escape past `cancel`.
    node.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") {
          stay(event);
        }
      },
      { signal: waiting.signal },
    );
    node.showModal();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        waiting.abort();
        // The dialog leaves the page right after this, which closes it. `close` would give
        // the focus back while the page is still inert, and Chromium then loses the caret.
        queueMicrotask(() => {
          if (canFocus(before)) {
            before.focus({ preventScroll: true });
          }
        });
      }),
    );
  }),
);
