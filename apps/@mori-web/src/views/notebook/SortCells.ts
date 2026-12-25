/**
 * Moves notebook cells under a pointer, previews keyboard moves, and animates every
 * change of order on the element that holds the cells.
 *
 * The element's children with `data-cell` are the cells, in document order, and each
 * names its id there. A press on a descendant with `data-cell-handle` starts a drag:
 * a mouse or pen once it travels {@link dragDistance}, a finger once it rests for
 * {@link holdDelay}, so a swipe that starts on the handle still scrolls. The lifted
 * cell follows the pointer, collapses to a preview when it is tall, and its neighbors
 * slide aside to open the slot it would land in, which the child with `data-slot`
 * outlines. Near the scroll container's edges the notebook scrolls. Releasing reports
 * the slot, Escape or a cancelled pointer reports a cancel, and both settle the cells
 * with a short animation.
 *
 * The mount never reorders the DOM itself. It reports `Dropped`, the view renders the
 * new order, and the mount animates each cell from where it was painted to its new
 * place. Any other change of order, a rollback or a peer's move, animates the same
 * way. The `preview` argument shows a keyboard move: the cell shifts to slot `to` and
 * its neighbors make room, until the view drops or cancels it.
 *
 * Motion follows `prefers-reduced-motion`: with reduced motion, cells move at once.
 *
 * @module
 */
import { Mount } from "effect/ui";
import { Effect, Queue, Schema, Stream } from "effect";
import { scroller } from "@mori/render/Approach";

/** How far a mouse or pen travels before a press on a handle becomes a drag. */
export const dragDistance = 5;

/** How long a finger rests on a handle before it lifts the cell. */
export const holdDelay = 250;

/** How far a finger may wander during {@link holdDelay} before the page scrolls instead. */
export const holdTolerance = 8;

/** A lifted cell taller than this shows a preview this tall while it moves. */
const previewHeight = 160;

/** How long cells take to settle into place, in milliseconds. */
const settleTime = 220;

/** The fastest the notebook scrolls under a drag, in pixels per frame. */
const maxScroll = 22;

/** A press on a handle, where and when it began. */
export interface Press {
  readonly pointerType: string;
  readonly x: number;
  readonly y: number;
  readonly time: number;
}

/**
 * Whether a press lifts its cell, keeps waiting, or gives way to scrolling. A finger
 * that moves first scrolls, and a mouse that never travels far clicks.
 */
export function activation(
  press: Press,
  x: number,
  y: number,
  time: number,
): "lift" | "wait" | "abort" {
  const distance = Math.hypot(x - press.x, y - press.y);
  if (press.pointerType === "touch") {
    return distance > holdTolerance
      ? "abort"
      : time - press.time >= holdDelay
        ? "lift"
        : "wait";
  }

  return distance >= dragDistance ? "lift" : "wait";
}

/** A cell's top and height in the list, before any shift. */
export interface Box {
  readonly top: number;
  readonly height: number;
}

/**
 * The index a lifted cell lands at when its middle is at `middle`: one past every
 * other cell whose middle is above it.
 */
export function slotOf(
  boxes: ReadonlyArray<Box>,
  from: number,
  middle: number,
): number {
  let to = 0;
  for (const [index, box] of boxes.entries()) {
    if (index !== from && box.top + box.height / 2 < middle) {
      to++;
    }
  }

  return to;
}

/**
 * How far each cell shifts to show the cell at `from` in slot `to`: the cells it
 * passes move by its height and the gap, and it moves into the room they leave.
 */
export function shifts(
  boxes: ReadonlyArray<Box>,
  from: number,
  to: number,
  gap: number,
): ReadonlyArray<number> {
  const lifted = boxes[from];
  const target = boxes[to];
  if (lifted === undefined || target === undefined) {
    return boxes.map(() => 0);
  }
  const step = lifted.height + gap;

  return boxes.map((box, index) =>
    index === from
      ? to > from
        ? target.top + target.height - (box.top + box.height)
        : to < from
          ? target.top - box.top
          : 0
      : to > from && index > from && index <= to
        ? -step
        : to < from && index >= to && index < from
          ? step
          : 0,
  );
}

/**
 * How fast the notebook scrolls with the pointer at `y`, between the visible top and
 * bottom of its scroll container: faster the deeper into an edge band it reaches.
 */
export function scrollSpeed(y: number, top: number, bottom: number): number {
  const band = Math.min(72, (bottom - top) / 5);
  const depth =
    y < top + band
      ? (y - (top + band)) / band
      : y > bottom - band
        ? (y - (bottom - band)) / band
        : 0;
  const clamped = Math.max(-1, Math.min(1, depth));

  return Math.sign(clamped) * clamped * clamped * maxScroll;
}

/** What the mount reports about a pointer drag. */
export type Sorted =
  | { readonly _tag: "Lifted"; readonly cell: string }
  | { readonly _tag: "Dropped"; readonly cell: string; readonly to: number }
  | { readonly _tag: "Cancelled"; readonly cell: string };

/** A keyboard move the view shows: `cell` previewed in slot `to`. */
const Preview = Schema.NullOr(
  Schema.Struct({ cell: Schema.String, to: Schema.Number }),
);
type Preview = typeof Preview.Type;

interface Pressing extends Press {
  readonly pointerId: number;
  readonly cell: HTMLElement;
  readonly handle: HTMLElement;
  readonly timer: ReturnType<typeof setTimeout> | undefined;
}

interface Drag {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly cell: HTMLElement;
  readonly handle: HTMLElement;
  readonly from: number;
  readonly boxes: ReadonlyArray<Box>;
  readonly gap: number;
  readonly scroller: Element | null;
  readonly startY: number;
  readonly startScroll: number;
  y: number;
  to: number;
  frame: number;
}

const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((id, index) => b[index] === id);

const idOf = (node: HTMLElement) => node.dataset.cell ?? "";

const translate = (node: HTMLElement, y: number) => {
  node.style.transform = Math.abs(y) < 0.5 ? "" : `translate3d(0, ${y}px, 0)`;
};

function sortable(
  list: HTMLElement,
  report: (sorted: Sorted) => void,
  signal: AbortSignal,
) {
  const view = list.ownerDocument.defaultView ?? globalThis.window;
  const reduced = () => view.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cells = () => [...list.querySelectorAll<HTMLElement>(":scope > [data-cell]")];
  const slot = () => list.querySelector<HTMLElement>(":scope > [data-slot]");
  const gapOf = () =>
    Number.parseFloat(view.getComputedStyle(list).getPropertyValue("--nb-gap")) || 0;

  /** Each cell's top as last laid out, and the shift drawn on top of it. */
  const tops = new Map<string, number>();
  const shift = new Map<string, number>();
  let order = cells().map(idOf);
  let pressing: Pressing | undefined;
  let drag: Drag | undefined;
  let keyboard: NonNullable<Preview> | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;

  const measure = () => {
    for (const node of cells()) {
      tops.set(idOf(node), node.offsetTop);
    }
  };
  /** Where each cell was last painted, from its laid-out top and its shift. */
  const painted = () =>
    new Map([...tops].map(([id, top]) => [id, top + (shift.get(id) ?? 0)]));

  const showSlot = (box: Box | undefined, top: number) => {
    const outline = slot();
    if (outline === null) {
      return;
    }
    if (box === undefined) {
      delete outline.dataset.visible;
      return;
    }
    // The outline appears where the cell is, then follows the slot.
    const appearing = outline.dataset.visible === undefined;
    if (appearing) {
      outline.style.transition = "none";
    }
    outline.style.height = `${box.height}px`;
    outline.style.transform = `translate3d(0, ${top}px, 0)`;
    if (appearing) {
      void outline.offsetHeight;
      outline.style.transition = "";
    }
    outline.dataset.visible = "";
  };

  /** Animates every cell from where it was painted to where it is laid out now. */
  const play = (first: ReadonlyMap<string, number>, settling?: HTMLElement) => {
    delete list.dataset.sorting;
    showSlot(undefined, 0);
    const nodes = cells();
    for (const node of nodes) {
      delete node.dataset.lifted;
      delete node.dataset.compact;
      delete node.dataset.settling;
      node.style.transition = "none";
      node.style.transform = "";
    }
    shift.clear();
    tops.clear();
    measure();
    if (reduced()) {
      for (const node of nodes) {
        node.style.transition = "";
      }
      return;
    }
    const moving = nodes.filter((node) => {
      const before = first.get(idOf(node));
      const after = tops.get(idOf(node)) ?? 0;
      if (before === undefined || Math.abs(before - after) < 0.5) {
        node.style.transition = "";
        return false;
      }
      translate(node, before - after);
      return true;
    });
    if (settling !== undefined && moving.includes(settling)) {
      settling.dataset.settling = "";
    }
    // Commit the inverted positions before they transition back to zero.
    void list.offsetHeight;
    for (const node of moving) {
      node.style.transition = `transform ${settleTime}ms var(--ease)`;
      node.style.transform = "";
    }
    setTimeout(() => {
      for (const node of moving) {
        if (node.style.transform === "") {
          node.style.transition = "";
        }
        delete node.dataset.settling;
      }
    }, settleTime + 40);
  };

  const scrollOf = (target: Element | null) =>
    target === null ? view.scrollY : target.scrollTop;

  const follow = () => {
    if (drag === undefined) {
      return;
    }
    const lifted = drag.boxes[drag.from];
    if (lifted === undefined) {
      return;
    }
    const moved = drag.y - drag.startY + scrollOf(drag.scroller) - drag.startScroll;
    translate(drag.cell, moved);
    shift.set(idOf(drag.cell), moved);
    const to = slotOf(drag.boxes, drag.from, lifted.top + lifted.height / 2 + moved);
    if (to === drag.to) {
      return;
    }
    drag.to = to;
    const offsets = shifts(drag.boxes, drag.from, to, drag.gap);
    for (const [index, node] of cells().entries()) {
      if (index !== drag.from) {
        translate(node, offsets[index] ?? 0);
        shift.set(idOf(node), offsets[index] ?? 0);
      }
    }
    showSlot(lifted, lifted.top + (offsets[drag.from] ?? 0));
  };

  const scroll = () => {
    if (drag === undefined) {
      return;
    }
    const area = drag.scroller?.getBoundingClientRect();
    const speed = scrollSpeed(
      drag.y,
      Math.max(area?.top ?? 0, 0),
      Math.min(area?.bottom ?? view.innerHeight, view.innerHeight),
    );
    if (speed !== 0) {
      if (drag.scroller === null) {
        view.scrollBy(0, speed);
      } else {
        drag.scroller.scrollTop += speed;
      }
    }
    follow();
    drag.frame = view.requestAnimationFrame(scroll);
  };

  const release = () => {
    if (pressing !== undefined) {
      clearTimeout(pressing.timer);
      pressing = undefined;
    }
  };

  const lift = (press: Pressing) => {
    release();
    const nodes = cells();
    const from = nodes.indexOf(press.cell);
    if (from < 0) {
      return;
    }
    measure();
    const before = painted();
    press.cell.dataset.lifted = "pointer";
    if (press.cell.offsetHeight > previewHeight * 1.25) {
      press.cell.dataset.compact = "";
    }
    list.dataset.sorting = "pointer";
    measure();
    // A collapsed preview pulls the cells below it up: let them glide there.
    for (const node of nodes) {
      const was = before.get(idOf(node));
      const now = tops.get(idOf(node));
      if (node !== press.cell && was !== undefined && now !== undefined && !reduced()) {
        node.style.transition = "none";
        translate(node, was - now);
      }
    }
    void list.offsetHeight;
    for (const node of nodes) {
      node.style.transition = "";
      if (node !== press.cell) {
        node.style.transform = "";
      }
    }
    const boxes = nodes.map((node) => ({
      top: tops.get(idOf(node)) ?? node.offsetTop,
      height: node.offsetHeight,
    }));
    const area = scroller(list);
    drag = {
      pointerId: press.pointerId,
      pointerType: press.pointerType,
      cell: press.cell,
      handle: press.handle,
      from,
      boxes,
      gap: gapOf(),
      scroller: area,
      startY: press.y,
      startScroll: scrollOf(area),
      y: press.y,
      to: from,
      frame: 0,
    };
    try {
      press.handle.setPointerCapture(press.pointerId);
    } catch {
      // A pointer that already left keeps its implicit capture.
    }
    showSlot(boxes[from], boxes[from]?.top ?? 0);
    report({ _tag: "Lifted", cell: idOf(press.cell) });
    drag.frame = view.requestAnimationFrame(scroll);
  };

  const end = () => {
    if (drag === undefined) {
      return undefined;
    }
    const ended = drag;
    view.cancelAnimationFrame(ended.frame);
    drag = undefined;
    try {
      ended.handle.releasePointerCapture(ended.pointerId);
    } catch {
      // The capture already ended with the pointer.
    }
    return ended;
  };

  const cancel = () => {
    const ended = end();
    if (ended !== undefined) {
      play(painted(), ended.cell);
      report({ _tag: "Cancelled", cell: idOf(ended.cell) });
    }
  };

  const drop = () => {
    const ended = end();
    if (ended === undefined) {
      return;
    }
    if (ended.to === ended.from) {
      play(painted(), ended.cell);
      report({ _tag: "Cancelled", cell: idOf(ended.cell) });
      return;
    }
    // The view renders the new order and the observer below settles the cells. If no
    // new order arrives, the cells settle back where they were.
    clearTimeout(fallback);
    fallback = setTimeout(() => play(painted(), ended.cell), 600);
    ended.cell.dataset.settling = "";
    report({ _tag: "Dropped", cell: idOf(ended.cell), to: ended.to });
  };

  /** The handle a press or a menu request began on, read from the event's path. */
  const handleOf = (event: Event) => {
    const path = event.composedPath();
    return (
      [...list.querySelectorAll<HTMLElement>("[data-cell-handle]")].find((handle) =>
        path.includes(handle),
      ) ?? null
    );
  };
  const options = { signal };

  list.addEventListener(
    "pointerdown",
    (event) => {
      const handle = handleOf(event);
      const cell = handle?.closest<HTMLElement>("[data-cell]");
      if (
        handle === null ||
        cell?.parentElement !== list ||
        drag !== undefined ||
        pressing !== undefined ||
        keyboard !== undefined ||
        event.button !== 0 ||
        !event.isPrimary
      ) {
        return;
      }
      const press: Pressing = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        x: event.clientX,
        y: event.clientY,
        time: event.timeStamp,
        cell,
        handle,
        timer:
          event.pointerType === "touch"
            ? setTimeout(() => pressing === press && lift(press), holdDelay)
            : undefined,
      };
      pressing = press;
      if (event.pointerType !== "touch") {
        try {
          handle.setPointerCapture(event.pointerId);
        } catch {
          // Without capture, moves over a frame are lost, and the drag still works.
        }
      }
    },
    options,
  );
  view.addEventListener(
    "pointermove",
    (event) => {
      if (pressing?.pointerId === event.pointerId) {
        const next = activation(
          pressing,
          event.clientX,
          event.clientY,
          event.timeStamp,
        );
        if (next === "lift") {
          lift(pressing);
        } else if (next === "abort") {
          release();
        }
      }
      if (drag?.pointerId === event.pointerId) {
        drag.y = event.clientY;
        follow();
      }
    },
    options,
  );
  view.addEventListener(
    "pointerup",
    (event) => {
      if (pressing?.pointerId === event.pointerId) {
        release();
      }
      if (drag?.pointerId === event.pointerId) {
        drop();
      }
    },
    options,
  );
  view.addEventListener(
    "pointercancel",
    (event) => {
      if (pressing?.pointerId === event.pointerId) {
        release();
      }
      if (drag?.pointerId === event.pointerId) {
        cancel();
      }
    },
    options,
  );
  // A lifted finger moves the cell, not the page.
  list.addEventListener(
    "touchmove",
    (event) => {
      if (drag?.pointerType === "touch") {
        event.preventDefault();
      }
    },
    { passive: false, signal },
  );
  // A long press on a handle lifts the cell rather than opening the browser's menu.
  list.addEventListener(
    "contextmenu",
    (event) => {
      if (handleOf(event) !== null) {
        event.preventDefault();
      }
    },
    options,
  );
  view.addEventListener(
    "keydown",
    (event) => {
      if (drag !== undefined && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    },
    { capture: true, signal },
  );

  const resized = new ResizeObserver(() => {
    if (drag === undefined && keyboard === undefined && shift.size === 0) {
      measure();
    }
  });
  const observe = () => {
    for (const node of cells()) {
      resized.observe(node);
    }
  };
  const reordered = new MutationObserver(() => {
    const next = cells().map(idOf);
    if (same(next, order)) {
      return;
    }
    const kept = next.length === order.length && next.every((id) => order.includes(id));
    order = next;
    observe();
    clearTimeout(fallback);
    const first = painted();
    const interrupted =
      drag !== undefined || (keyboard !== undefined && !kept)
        ? drag === undefined
          ? keyboard?.cell
          : idOf(drag.cell)
        : undefined;
    const cell =
      drag?.cell ?? list.querySelector<HTMLElement>(":scope > [data-settling]");
    end();
    if (interrupted !== undefined) {
      keyboard = undefined;
    }
    play(first, cell ?? undefined);
    if (interrupted !== undefined) {
      report({ _tag: "Cancelled", cell: interrupted });
    }
  });

  // The observer reports each cell once the page has laid out, which takes the first
  // measure. Measuring here would lay out a page that is still being built.
  observe();
  reordered.observe(list, { childList: true });
  signal.addEventListener("abort", () => {
    release();
    end();
    clearTimeout(fallback);
    resized.disconnect();
    reordered.disconnect();
  });

  return {
    /** Shows a keyboard move, or settles the cells once the view ends it. */
    preview(next: Preview) {
      if (drag !== undefined || pressing !== undefined) {
        return;
      }
      if (next === null) {
        if (keyboard === undefined) {
          return;
        }
        keyboard = undefined;
        // A drop reorders the list first, and the observer settles the cells from
        // their shifts. Otherwise the move was cancelled, and they slide back.
        view.requestAnimationFrame(() => {
          if (keyboard === undefined && shift.size > 0) {
            play(painted());
          }
        });
        return;
      }
      const nodes = cells();
      const lifted = nodes.find((node) => idOf(node) === next.cell);
      if (lifted === undefined) {
        return;
      }
      if (keyboard === undefined) {
        measure();
      }
      keyboard = next;
      lifted.dataset.lifted = "keyboard";
      list.dataset.sorting = "keyboard";
      const boxes = nodes.map((node) => ({
        top: tops.get(idOf(node)) ?? node.offsetTop,
        height: node.offsetHeight,
      }));
      const from = nodes.indexOf(lifted);
      const offsets = shifts(boxes, from, next.to, gapOf());
      for (const [index, node] of nodes.entries()) {
        translate(node, offsets[index] ?? 0);
        shift.set(idOf(node), offsets[index] ?? 0);
      }
      const box = boxes[from];
      if (box === undefined) {
        return;
      }
      const top = box.top + (offsets[from] ?? 0);
      showSlot(box, top);
      // Keep the moving cell in view as it passes the edge of the pane.
      const area = scroller(list)?.getBoundingClientRect() ?? {
        top: 0,
        bottom: view.innerHeight,
      };
      const start = list.getBoundingClientRect().top + top;
      const overflow =
        start < area.top + 48
          ? start - area.top - 48
          : start + Math.min(box.height, 240) > area.bottom - 24
            ? start + Math.min(box.height, 240) - area.bottom + 24
            : 0;
      if (overflow !== 0) {
        const target = scroller(list);
        const options: ScrollToOptions = {
          top: overflow,
          behavior: reduced() ? "auto" : "smooth",
        };
        if (target === null) {
          view.scrollBy(options);
        } else {
          target.scrollBy(options);
        }
      }
    },
  };
}

/**
 * Sorts the cells of the element it mounts on. Reports a pointer drag as it lifts,
 * drops or is cancelled, and shows the keyboard move in `preview`.
 */
export const SortCells = Mount.makeStream(
  "SortCells",
  { args: { preview: Preview } },
  (list: HTMLElement, _initial, changes) =>
    Stream.callback<Sorted>(
      Effect.fnUntraced(function* (queue) {
        const lifetime = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (controller) => Effect.sync(() => controller.abort()),
        );
        const sorter = sortable(
          list,
          (sorted) => Queue.offerUnsafe(queue, sorted),
          lifetime.signal,
        );
        yield* Stream.runForEach(changes, ({ preview }) =>
          Effect.sync(() => sorter.preview(preview)),
        ).pipe(Effect.forkScoped);
      }),
    ),
);
