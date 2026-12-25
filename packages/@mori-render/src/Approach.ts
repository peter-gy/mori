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
const ahead = 800;
const margin = `${ahead}px 0px`;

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

/** A stretch of the page from top to bottom, in pixels. */
export interface Stretch {
  readonly top: number;
  readonly bottom: number;
}

/**
 * Which of `count` elements, one below the other, reach into `visible`: from `from` up to
 * and without `to`. It asks `at` for a few of them, however many there are.
 */
export function reaching(
  count: number,
  at: (index: number) => Stretch,
  visible: Stretch,
) {
  /** The first element `past` holds for, as it does for every one after it. */
  const first = (from: number, past: (stretch: Stretch) => boolean) => {
    let low = from;
    let high = count;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (past(at(middle))) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    return low;
  };
  const from = first(0, ({ bottom }) => bottom > visible.top);
  return { from, to: first(from, ({ top }) => top >= visible.bottom) };
}

/** How often elements are reported while a scroll goes on, in milliseconds. */
const pace = 400;

/** How long a page holds still before it counts as at rest, in milliseconds. */
const rest = 100;

const marked = "[data-near]";

const holdsMarked = (node: Node) =>
  isElement(node) && (node.matches(marked) || node.querySelector(marked) !== null);

/**
 * Reports the `data-near` value of each element under the node that comes near,
 * including elements added later, in batches.
 *
 * The elements stand one below the other, as the cells of a notebook do. After a scroll
 * or a change of size it looks up the few that are near, where an observer would check
 * each of a thousand waiting cells in every frame. While a scroll goes on it reports a few
 * times a second, since drawing what came near takes longer than a frame has.
 */
export const TrackNear = Mount.makeStream("TrackNear", {}, (node: HTMLElement) =>
  Stream.callback<ReadonlyArray<string>>(
    Effect.fnUntraced(function* (queue) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          let waiting: Array<Element> | undefined;
          let frame = 0;
          let looked = Number.NEGATIVE_INFINITY;
          let resting: ReturnType<typeof setTimeout> | undefined;
          const look = () => {
            frame = 0;
            looked = performance.now();
            waiting ??= [...node.querySelectorAll(marked)];
            const elements = waiting;
            if (elements.length === 0) {
              return;
            }
            const area = scroller(node)?.getBoundingClientRect() ?? {
              top: 0,
              bottom: globalThis.innerHeight,
            };
            const { from, to } = reaching(
              elements.length,
              (index) => elements[index].getBoundingClientRect(),
              { top: area.top - ahead, bottom: area.bottom + ahead },
            );
            const found = elements
              .splice(from, to - from)
              .flatMap((element) => element.getAttribute("data-near") ?? []);
            if (found.length > 0) {
              Queue.offerUnsafe(queue, found);
            }
          };
          const request = () => {
            if (frame === 0) {
              frame = requestAnimationFrame(look);
            }
          };
          const scrolled = () => {
            clearTimeout(resting);
            resting = setTimeout(request, rest);
            if (performance.now() - looked >= pace) {
              request();
            }
          };
          const mutations = new MutationObserver((records) => {
            // A keystroke changes the page too, and brings no cell.
            if (
              records.some(
                ({ addedNodes, removedNodes }) =>
                  [...addedNodes].some(holdsMarked) ||
                  [...removedNodes].some(holdsMarked),
              )
            ) {
              waiting = undefined;
              request();
            }
          });
          const resized = new ResizeObserver(request);
          const controller = new AbortController();
          const { signal } = controller;

          mutations.observe(node, { childList: true, subtree: true });
          resized.observe(node);
          document.addEventListener("scroll", scrolled, {
            signal,
            capture: true,
            passive: true,
          });
          globalThis.addEventListener("resize", request, { signal });
          request();

          return () => {
            controller.abort();
            clearTimeout(resting);
            cancelAnimationFrame(frame);
            mutations.disconnect();
            resized.disconnect();
          };
        }),
        (stop) => Effect.sync(stop),
      );
    }),
  ),
);
