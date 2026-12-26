/**
 * What a popup shows until it has left the screen.
 *
 * A menu, select, dialog, popover or drawer of `effect/ui/kit` stays on screen for its
 * exit after it closes. By then the component has often forgotten what it was about,
 * such as the action a dialog asked for. {@link keeper} gives a popup what it showed last
 * until it has left, and nothing after that, so a closed popup costs nothing.
 *
 * A choice in a popup can also lead to another page, which takes the popup with it.
 * {@link layer} lets such a popup finish its exit over the new page.
 *
 * @example
 * ```ts
 * import * as Popup from "@mori/design/Popup";
 *
 * // In a view:
 * const keep = Popup.keeper(h);
 * Menu(h, {
 *   // ...
 *   view: (menu) =>
 *     menu
 *       .popup(h.div.class("md-popup"))
 *       .children(...keep("menu", menu, () => actions.map((action) => Item(h, menu, action)))),
 * });
 * ```
 *
 * @module
 */
import { Effect, Layer } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

/** Whether a popup is open, and whether it still shows. The parts of the kit say so. */
export interface Shown {
  readonly open: boolean;
  readonly mounted: boolean;
}

/** What an element takes as a child, or a list of them. */
type Child<Msg> = View.Children<Msg> | View.Children<Msg>[number];

/**
 * Draws the content of the popup that `name` tells from the component's others.
 *
 * It calls `draw` while the popup is open, and returns what that drew last while the
 * popup leaves. A popup that is gone has no content.
 */
export type Keep<Msg> = <C extends ReadonlyArray<Child<Msg>>>(
  name: string,
  popup: Shown,
  draw: () => C,
) => C | readonly [];

/** What the popups of each component show, under the node that stands for it. */
const components = new WeakMap<object, Map<string, unknown>>();

const blank = <Msg>(h: Pick<Html.H<Msg>, "lazy" | "span">, _name: string) => h.span;

/**
 * The {@link Keep} for the popups of the component that `h` draws.
 *
 * Call it in the view, outside the `view` of a kit component, which runs on its own. A
 * fragment drawn through `h.lazy` needs its component to call it too.
 */
export const keeper = <Msg>(h: Pick<Html.H<Msg>, "lazy" | "span">): Keep<Msg> => {
  // `h.lazy` returns one node as long as the component lives.
  const component = h.lazy(blank, "popups");
  const drawn = components.get(component) ?? new Map<string, unknown>();
  components.set(component, drawn);

  return <C extends ReadonlyArray<Child<Msg>>>(
    name: string,
    { mounted, open }: Shown,
    draw: () => C,
  ) => {
    if (!mounted) {
      drawn.delete(name);
      return [];
    }
    if (open || !drawn.has(name)) {
      const content = draw();
      drawn.set(name, content);
      return content;
    }
    // SAFETY: a name belongs to one popup of the component, which draws it in one place,
    // so what is kept under it came from the same `draw`.
    // @ts-expect-error The map erases the content's type.
    const kept: C = drawn.get(name);
    return kept;
  };
};

/** A popup on screen. */
interface Showing {
  /** The element in the top layer that holds it. */
  readonly root: HTMLElement;
  readonly popup: Element;
  /** How far it is scrolled, which it forgets once it is out of the page. */
  scrolled: number;
  /** When its exit began, or null before it did. */
  began: number | null;
  /** Whether its exit came to its end. */
  left: boolean;
}

/** Puts a popup back that the page dropped, until its exit is over. */
const finish = ({ began, popup, root, scrolled }: Showing) => {
  for (const node of [root, ...root.querySelectorAll("[id]")]) {
    // The new page may have an element of the same name.
    node.removeAttribute("id");
  }
  root.inert = true;
  root.setAttribute("aria-hidden", "true");
  const leave = (leaving: boolean) => {
    for (const part of [root, ...root.children]) {
      part.toggleAttribute("data-open", !leaving);
      part.toggleAttribute("data-closed", leaving);
      part.toggleAttribute("data-ending-style", leaving);
    }
  };
  // The browser has to see where the popup stood for an exit to start from there.
  leave(false);
  document.body.append(root);
  root.showPopover();
  popup.scrollTop = scrolled;
  root.getBoundingClientRect();
  leave(true);
  const exits = root.getAnimations({ subtree: true });
  for (const exit of exits) {
    exit.currentTime = began === null ? 0 : performance.now() - began;
  }
  void Promise.allSettled(exits.map(({ finished }) => finished)).then(() => {
    root.remove();
  });
};

/** Lets popups finish their exit when the page they are on goes. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const shown = new Map<EventTarget, Showing>();
    const listening = new AbortController();
    const { signal } = listening;
    // It watches the page only while a popup shows.
    const page = new MutationObserver(() => {
      for (const showing of shown.values()) {
        if (showing.began === null && showing.popup.matches("[data-ending-style]")) {
          showing.began = performance.now();
          void Promise.all(
            showing.popup.getAnimations().map(({ finished }) => finished),
          ).then(
            () => {
              showing.left = true;
            },
            () => undefined,
          );
        }
        if (!showing.root.isConnected) {
          forget(showing.root);
          if (!showing.left) {
            finish(showing);
          }
        }
      }
    });
    const forget = (root: EventTarget) => {
      shown.delete(root);
      if (shown.size === 0) {
        page.disconnect();
      }
    };
    document.addEventListener(
      "toggle",
      ({ newState, target }) => {
        if (target !== null && newState === "closed") {
          return forget(target);
        }
        const root = [
          ...document.querySelectorAll<HTMLElement>(
            "[popover]:popover-open:not([inert])",
          ),
        ].find((open) => open === target);
        const popup = root?.querySelector(":scope > :is(.md-popup, [role=dialog])");
        if (root !== undefined && popup !== undefined && popup !== null) {
          shown.set(root, {
            root,
            popup,
            scrolled: popup.scrollTop,
            began: null,
            left: false,
          });
          page.observe(document.documentElement, {
            attributeFilter: ["data-ending-style"],
            childList: true,
            subtree: true,
          });
        }
      },
      { capture: true, signal },
    );
    document.addEventListener(
      "scroll",
      ({ target }) => {
        for (const showing of shown.values()) {
          if (showing.popup === target) {
            showing.scrolled = showing.popup.scrollTop;
          }
        }
      },
      { capture: true, passive: true, signal },
    );
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        listening.abort();
        page.disconnect();
      }),
    );
  }),
);
