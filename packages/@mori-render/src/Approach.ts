/**
 * Tells when elements come near the visible part of their scroll container, so a view
 * can leave out what nobody has scrolled to yet.
 *
 * Elements count as near within {@link margin} of the container's visible area, so
 * their content is ready before it scrolls in. The container is the nearest ancestor
 * that scrolls, such as a pane's body, or the viewport. A renderer that captures a
 * whole output at once provides {@link eager} as {@link Near}, so nothing waits.
 *
 * @module
 */
import { Mount } from "effect/ui";
import { Context, Effect, Queue, Stream } from "effect";

const isElement = (node: Node): node is Element => node.nodeType === node.ELEMENT_NODE;

/** How far outside the visible area an element counts as near. */
const margin = "800px 0px";

/**
 * The nearest ancestor of `node` whose content scrolls vertically, or null for the
 * viewport. An element that only scrolls sideways computes `overflow-y: auto` too, so
 * the ancestor must also hold more than it shows.
 */
export function scroller(node: Element): Element | null {
  for (
    let parent = node.parentElement;
    parent !== null;
    parent = parent.parentElement
  ) {
    const { overflowY } = getComputedStyle(parent);

    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      parent.scrollHeight > parent.clientHeight
    ) {
      return parent;
    }
  }

  return null;
}

/** Waits until `node` comes near the visible part of its scroll container. */
export const near = (node: Element): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          resume(Effect.void);
        }
      },
      { root: scroller(node), rootMargin: margin },
    );

    observer.observe(node);

    return Effect.sync(() => observer.disconnect());
  });

/**
 * How a view waits for an element to come near: {@link near} by default, or
 * {@link eager}, which doesn't wait.
 */
export const Near = Context.Reference<(node: Element) => Effect.Effect<void>>(
  "@mori/render/Approach/Near",
  { defaultValue: () => near },
);

/** Counts every element as near at once, for a render that captures the whole page. */
export const eager = (_node: Element): Effect.Effect<void> => Effect.void;

/**
 * Reports the `data-near` value of each element under the node that comes near,
 * including elements added later, in batches.
 */
export const TrackNear = Mount.makeStream("TrackNear", {}, (node: HTMLElement) =>
  Stream.callback<ReadonlyArray<string>>(
    Effect.fnUntraced(function* (queue) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const intersections = new IntersectionObserver(
            (entries) => {
              const found = entries.flatMap((entry) => {
                const id = entry.target.getAttribute("data-near");

                if (!entry.isIntersecting || id === null) {
                  return [];
                }
                intersections.unobserve(entry.target);

                return [id];
              });

              if (found.length > 0) {
                Queue.offerUnsafe(queue, found);
              }
            },
            { root: scroller(node), rootMargin: margin },
          );
          const watch = (root: Element) => {
            if (root.hasAttribute("data-near")) {
              intersections.observe(root);
            }
            for (const element of root.querySelectorAll("[data-near]")) {
              intersections.observe(element);
            }
          };
          // Only what was added is searched, since a keystroke changes a page too.
          const mutations = new MutationObserver((records) => {
            for (const { addedNodes } of records) {
              for (const added of addedNodes) {
                if (isElement(added)) {
                  watch(added);
                }
              }
            }
          });

          watch(node);
          mutations.observe(node, { childList: true, subtree: true });

          return () => {
            intersections.disconnect();
            mutations.disconnect();
          };
        }),
        (stop) => Effect.sync(stop),
      );
    }),
  ),
);
