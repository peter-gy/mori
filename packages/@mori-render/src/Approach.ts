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
 * viewport.
 *
 * It goes by the styles alone, since measuring whether something overflows can lay out
 * the page. An element that only sets `overflow-x: auto` computes `overflow-y: auto` too,
 * so one that scrolls sideways around an output has to say `overflow: auto hidden`.
 */
export function scroller(node: Element): Element | null {
  for (
    let parent = node.parentElement;
    parent !== null;
    parent = parent.parentElement
  ) {
    const { overflowY } = getComputedStyle(parent);

    if (overflowY === "auto" || overflowY === "scroll") {
      return parent;
    }
  }

  return null;
}

/**
 * Waits until `node` comes near the visible part of its scroll container.
 *
 * It looks for the container once the browser reports the element's place, which it does
 * after a layout. Looking as the element mounts would lay out the page once for that.
 */
export const near = (node: Element): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    let observer: IntersectionObserver;
    const watch = (root: Element | null, elsewhere: () => void) => {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            resume(Effect.void);
          } else {
            elsewhere();
          }
        },
        { root, rootMargin: margin },
      );
      observer.observe(node);
    };

    watch(null, () => {
      observer.disconnect();
      watch(scroller(node), () => {});
    });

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
 * and without `to`. It asks `at` for a few of them, however many there are, so it can miss
 * one that stands out of order, such as a cell someone drags.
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
 * An observer would check each of a thousand waiting cells in every frame of a scroll.
 * While a scroll goes on this looks a few times a second, since drawing what came near
 * takes longer than a frame has, and finds the cells by {@link reaching}. Once the page
 * rests, or its size or elements change, it looks at each one, wherever it stands.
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
          const look = (scrolling: boolean) => {
            cancelAnimationFrame(frame);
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
            const top = area.top - ahead;
            const bottom = area.bottom + ahead;
            let near: ReadonlyArray<Element>;
            if (scrolling) {
              const { from, to } = reaching(
                elements.length,
                (index) => elements[index].getBoundingClientRect(),
                { top, bottom },
              );
              near = elements.splice(from, to - from);
            } else {
              near = elements.filter((element) => {
                const place = element.getBoundingClientRect();
                return place.bottom > top && place.top < bottom;
              });
              waiting = elements.filter((element) => !near.includes(element));
            }
            const found = near.flatMap(
              (element) => element.getAttribute("data-near") ?? [],
            );
            if (found.length > 0) {
              Queue.offerUnsafe(queue, found);
            }
          };
          const request = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => look(false));
          };
          const scrolled = () => {
            clearTimeout(resting);
            resting = setTimeout(request, rest);
            if (frame === 0 && performance.now() - looked >= pace) {
              frame = requestAnimationFrame(() => look(true));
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
          // It reports the first size once the page is laid out, so mounting measures
          // nothing.
          const resized = new ResizeObserver(() => look(false));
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
