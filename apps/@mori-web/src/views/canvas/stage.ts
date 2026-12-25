/**
 * The Canvas view's stage: the camera, the gestures, and where every node is drawn.
 *
 * The view renders the nodes, edges and controls as elements and names their target
 * places. The stage owns the geometry and reports only facts the view keeps: measured
 * node sizes, the cards that come near, moved nodes, the selection, and a request to open
 * a cell. It keeps where the camera looks through `places`, for the next visit.
 *
 * A gesture changes two transforms and nothing else, so the browser's compositor moves
 * the picture it already has. The layer carries the camera. The sheet inside it carries
 * the zoom the outputs are drawn at, which follows the camera when it rests, or when the
 * camera leaves half to twice that zoom. Everything that costs layout or paint waits for
 * the camera to rest: sharp text, summaries for a far view, the outputs of cards that
 * came near, and the places that a new size moves.
 *
 * A mouse drags cards, pans the ground, and zooms with the wheel. A finger pans from
 * anywhere, two pinch around the point between them, a tap selects, a double tap goes to
 * a card and back, and only a selected card moves under a finger.
 *
 * @module
 */
import { route } from "../graph/layout.ts";
import * as Camera from "./camera.ts";
import type { Box, Point } from "./camera.ts";
import * as Near from "./near.ts";
import type { Place as Kept } from "./place.ts";

/** Where a node should be drawn, in canvas units. */
export interface Place extends Box {
  readonly id: string;
  /** Whether the card has nothing to show yet. */
  readonly empty: boolean;
}

/** An edge as the view arranged it, with its path for when nodes rest at their places. */
interface Link {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly d: string;
  readonly tip: string;
  readonly label: Point | null;
}

/** What the view asks of the stage, once, named by `key`. */
interface Request {
  readonly key: string;
  /**
   * `frame` fits the named cells, `read` shows the first of them to read, `fit` shows
   * every card, `actual` zooms to 100%, and `pick` and `unpick` change what a frame
   * would hold.
   */
  readonly act: "frame" | "read" | "fit" | "actual" | "pick" | "unpick";
  readonly cells: ReadonlyArray<string>;
}

/** What the view tells the stage on every render. */
export interface Scene {
  /** The cards in document order, then the frames. */
  readonly places: ReadonlyArray<Place>;
  readonly links: ReadonlyArray<Link>;
  /** Whether nodes stay where they are dropped. */
  readonly free: boolean;
  /** Whether nodes can be moved. A drag that starts on a node pans otherwise. */
  readonly movable: boolean;
  /** Names the arrangement. A new one glides the nodes and frames the result. */
  readonly arrangement: string;
  readonly selected: string | null;
  /** Whether the sizes that need measuring are measured, so the canvas can show. */
  readonly ready: boolean;

  /** The latest request. The stage reports `Framed` with its key once the camera rests. */
  readonly request: Request | null;
}

/** What the stage reports. */
export type Report =
  | {
      readonly _tag: "Measured";
      readonly sizes: ReadonlyArray<{ id: string; width: number; height: number }>;
    }
  /** The cards that should hold their live output now. */
  | { readonly _tag: "Neared"; readonly ids: ReadonlyArray<string> }
  | {
      readonly _tag: "Moved";
      readonly positions: ReadonlyArray<{ id: string; x: number; y: number }>;
    }
  | { readonly _tag: "Picked"; readonly ids: ReadonlyArray<string> }
  | { readonly _tag: "Selected"; readonly cell: string | null }
  | { readonly _tag: "Opened"; readonly cell: string }
  /** The node a menu that opens next is about, or null for the canvas. */
  | { readonly _tag: "Aimed"; readonly node: string | null }

  /** The camera rests, painted, after following the request `key`. */
  | { readonly _tag: "Framed"; readonly key: string };

/** Below this zoom, nodes show a summary instead of their live output. */
const farZoom = 0.12;

/** How long the camera holds still before the canvas draws itself anew for it. */
const restAfter = 120;

const glide = 380;

/** How far cards that are framed on purpose zoom in. */
const closest = 1.25;

/** The most nodes that glide to a new place. More of them move at once. */
const gliders = 48;
const reach = 4;
const touchReach = 8;
const snapDistance = 7;

/** A touch this long names the card its menu is about, and one that opens it is no tap. */
const aimAfter = 300;
const menuAfter = 480;
const doubleTap = 320;

interface Drawn {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How a press may go on, by what it started on. */
interface Press {
  readonly pointer: number;
  readonly touch: boolean;
  readonly at: Point;
  readonly time: number;
  readonly node: string | null;
  readonly cell: string | null;
  readonly shift: boolean;
  /** Whether a control or a live output takes the press if it ends as a tap. */
  readonly live: boolean;
}

type Gesture =
  | { readonly kind: "idle" }
  | ({ readonly kind: "pressed" } & Press)
  | {
      readonly kind: "pan";
      readonly pointer: number;
      last: Point;
      readonly samples: Array<Point & { time: number }>;
    }
  | {
      readonly kind: "drag";
      readonly pointer: number;
      readonly start: Point;
      readonly origins: ReadonlyMap<string, Point>;
      /** The edges that follow the drag. */
      readonly links: ReadonlyArray<Link>;
      at: Point;
      loose: boolean;
      moved: boolean;
    }
  | {
      readonly kind: "marquee";
      readonly pointer: number;
      readonly start: Point;
      readonly base: ReadonlySet<string>;
      at: Point;
    }
  | {
      readonly kind: "pinch";
      readonly distance: number;
      readonly zoom: number;
      readonly anchor: Point;
    };

const ease = "cubic-bezier(0.33, 1, 0.68, 1)";
const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/** Whether an event's target is an element, which it is for pointer, wheel and key events. */
const isElement = (target: EventTarget | null): target is Element =>
  target !== null && "closest" in target;

/** Whether an element carries `dataset`, as every HTML element does. */
const isHtml = (target: Element): target is HTMLElement => "dataset" in target;

/** The node an event happened in. */
const nodeAt = (target: EventTarget | null) => {
  const node = isElement(target) ? target.closest("[data-node]") : null;
  return node === null ? null : node.getAttribute("data-node");
};

/** Whether a place belongs to a frame rather than a cell's node. */
const framed = (id: string) => id.startsWith("frame:");

/** The cell an event happened in: a frame's tile, or a cell's node. */
const cellAt = (target: EventTarget | null) => {
  const tile = isElement(target) ? target.closest("[data-cell]") : null;
  if (tile !== null) {
    return tile.getAttribute("data-cell");
  }
  const node = nodeAt(target);
  return node === null || framed(node) ? null : node;
};

const liveOutput = "[data-live] .canvas-node-output";

/** Whether a press belongs to a node's live output, as a table's scroll or sort does. */
const live = (target: EventTarget | null) =>
  isElement(target) &&
  (target.closest(liveOutput) !== null ||
    target.closest("button, a, input, select, textarea, summary, [contenteditable]") !==
      null);

/** Whether a field takes a press that moves, as a slider does. */
const field = (target: EventTarget | null) =>
  isElement(target) &&
  target.closest("input, select, textarea, [contenteditable]") !== null;

/** Whether a key event comes from a field or a node's live output, which keep their keys. */
const typing = (target: EventTarget | null) =>
  isElement(target) &&
  (target.closest("input, textarea, select, [contenteditable], [role='textbox']") !==
    null ||
    target.closest(liveOutput) !== null);

/** The controls and menus over the canvas, which keep their own presses. */
const chrome = (target: EventTarget | null) =>
  isElement(target) && target.closest("[data-canvas-chrome]") !== null;

const arrows = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
} as const;
const isArrow = (key: string): key is keyof typeof arrows => Object.hasOwn(arrows, key);

/** Whether an output still loads, so its card keeps the size it was given. */
const loading = (node: Element) =>
  node.querySelector(
    ".relation-table[data-incomplete], .media-frame:not([data-settled]), .media-vega:not([data-settled])",
  ) !== null;

const translate = ({ x, y }: Point) => `translate(${x}px, ${y}px)`;

/**
 * Moves `node` by an animation that never plays. Chromium lists the page's layers again
 * for each transform a style sets, which takes longer the more a canvas holds, and only
 * tells the compositor about one an animation sets.
 */
const carrier = (node: Element) => {
  const effect = new KeyframeEffect(node, null, { duration: 1000, fill: "both" });
  const animation = new Animation(effect);
  animation.pause();
  return {
    to: (transform: string) =>
      effect.setKeyframes({ transform: [transform, transform] }),
    drop: () => animation.cancel(),
  };
};

/** The lines of a box that others snap to: its edges and its middle. */
const across = (at: Box) => [at.x, at.x + at.width / 2, at.x + at.width];
const down = (at: Box) => [at.y, at.y + at.height / 2, at.y + at.height];

const set = (target: Element | null, name: string, value: string) => {
  if (target !== null && target.getAttribute(name) !== value) {
    target.setAttribute(name, value);
  }
};

/** Whether an output under the wheel scrolls itself that way. */
const scrolls = (event: WheelEvent) => {
  if (!isElement(event.target) || event.target.closest(liveOutput) === null) {
    return false;
  }
  for (
    let node: Element | null = event.target;
    node !== null && node.closest(liveOutput) !== null;
    node = node.parentElement
  ) {
    const can =
      (event.deltaY !== 0 &&
        node.scrollHeight > node.clientHeight + 1 &&
        (event.deltaY < 0
          ? node.scrollTop > 0
          : node.scrollTop + node.clientHeight < node.scrollHeight - 1)) ||
      (event.deltaX !== 0 &&
        node.scrollWidth > node.clientWidth + 1 &&
        (event.deltaX < 0
          ? node.scrollLeft > 0
          : node.scrollLeft + node.clientWidth < node.scrollWidth - 1));
    if (can && /(auto|scroll)/.test(getComputedStyle(node).overflow)) {
      return true;
    }
  }
  return false;
};
// A swipe from the screen's edge goes back in the browser. Over the canvas it pans.
const onTouchStart = (event: TouchEvent) => {
  const x = event.touches[0]?.clientX ?? Number.NaN;
  if (event.cancelable && (x < 24 || x > globalThis.innerWidth - 24)) {
    event.preventDefault();
  }
};

/**
 * Starts the stage on the view's root element and returns its controls. With `whole`,
 * every card holds its output at once, for a render that captures the canvas. The camera
 * starts at the place `places` recalls, and keeps each one it rests at.
 */
export function stage(
  root: HTMLElement,
  whole: boolean,
  places: {
    readonly recall: () => Kept | null;
    readonly keep: (place: Kept) => void;
  },
  report: (report: Report) => void,
) {
  const must = (name: string) => {
    const found = root.querySelector<HTMLElement>(`[data-canvas-${name}]`);
    if (found === null) {
      throw new Error(`The canvas has no ${name}`);
    }
    return found;
  };
  const viewport = must("viewport");
  const ground = must("ground");
  const layer = must("layer");
  const sheet = must("sheet");
  const map = must("minimap");
  /** Takes the place the controls, bars and sheets leave free. */
  const free = must("room");
  const find = <E extends Element>(selector: string) => root.querySelector<E>(selector);
  const picture = map.querySelector("canvas");
  const mapView = map.querySelector<HTMLElement>("[data-map-view]");
  const zoomLabel = find("[data-zoom-label]");
  const guideLines = find("[data-canvas-guides]");
  const marqueeBox = find<HTMLElement>("[data-canvas-marquee]");
  const reduced = globalThis.matchMedia("(prefers-reduced-motion: reduce)");
  const dark = globalThis.matchMedia("(prefers-color-scheme: dark)");

  let scene: Scene = {
    places: [],
    links: [],
    free: false,
    movable: false,
    arrangement: "",
    selected: null,
    ready: false,
    request: null,
  };
  let camera: Camera.Camera = { x: 0, y: 0, zoom: 1 };
  /** The zoom the sheet draws at. */
  let baked = 1;
  /** Where the camera may look before the cards out of sight are chosen anew. */
  let known: Box | null = null;
  /** The spacing the ground's dots are drawn with. */
  let spacing = 0;
  let width = viewport.clientWidth;
  let height = viewport.clientHeight;
  let origin: Point = { x: 0, y: 0 };
  let room: Box = { x: 0, y: 0, width, height };
  let lowest = Camera.least(null, { width, height, room });
  let revealed = false;
  /**
   * What the camera keeps showing while cards change their places and sizes, until
   * someone moves it: the view the canvas opened with, every card, or a new frame.
   */
  let holds: "opening" | "all" | { readonly frame: string } | null = null;
  /** The card the canvas opened on. */
  let opened: string | null = null;
  /** The visit to a new frame, which waits for the frame to be placed. */
  let visiting: ReturnType<typeof setTimeout> | undefined;
  let gesture: Gesture = { kind: "idle" };
  let space = false;
  let frame = 0;
  let moved = false;
  let movedAt = 0;
  let resting: ReturnType<typeof setTimeout> | undefined;

  let measuring: ReturnType<typeof setTimeout> | undefined;
  let aiming: ReturnType<typeof setTimeout> | undefined;
  let gliding: ReturnType<typeof setTimeout> | undefined;
  let approaching = 0;
  /** Moves the camera on its own and says whether it goes on. */
  let motion: ((now: number) => boolean) | null = null;
  /** Where the camera flies to, while it does. */
  let goal: Camera.Camera | null = null;
  /** The selection this stage last asked for, so its own choice doesn't move the camera. */
  let asked: string | null | undefined;
  /** The request the camera last followed, and the one to report once it rests. */
  let followed: string | null = null;
  let answering: string | null = null;
  /** How far {@link anchor} has shifted the canvas, which a flight takes into account. */
  let drift: Point = { x: 0, y: 0 };
  /** Where the camera was before it went to a card or to the overview. */
  let before: Camera.Camera | null = null;
  let lastTap: { node: string | null; at: Point; time: number; went: boolean } | null =
    null;
  let mapScale: { scale: number; x: number; y: number } | null = null;
  const carried = {
    layer: carrier(layer),
    ground: carrier(ground),
    map: mapView === null ? null : carrier(mapView),
  };
  /** What moves the nodes a drag holds. */
  const carries = new Map<string, ReturnType<typeof carrier>>();
  const picked = new Set<string>();
  const near = new Set<string>();
  const drawn = new Map<string, Drawn>();
  const targets = new Map<string, Place>();
  const elements = new Map<string, HTMLElement>();
  const edges = new Map<
    string,
    {
      group: Element;
      line: Element | null;
      tip: Element | null;
      label: Element | null;
    }
  >();
  const sizes = new Map<string, { width: number; height: number }>();
  /** The cards whose output was loading when their size changed. */
  const unsettled = new Set<Element>();
  let settling: ReturnType<typeof setTimeout> | undefined;
  const glides = new Map<string, Animation>();
  const touches = new Map<number, Point>();

  // Geometry --------------------------------------------------------------------

  /** Reads where the viewport is, which a gesture then keeps. */
  const locate = () => {
    const box = viewport.getBoundingClientRect();
    origin = { x: box.left, y: box.top };
  };
  const local = (event: { clientX: number; clientY: number }): Point => ({
    x: event.clientX - origin.x,
    y: event.clientY - origin.y,
  });
  const visible = () => Camera.seen(camera, { width, height });
  /** The viewport's size and the room the controls, bars and sheets over it leave. */
  const screen = (): Camera.Screen => ({ width, height, room });
  /** The middle of that room, which is where the camera looks. */
  const middle = () => Camera.middle(room);
  const measureRoom = () => {
    width = viewport.clientWidth;
    height = viewport.clientHeight;
    room = {
      x: free.offsetLeft,
      y: free.offsetTop,
      width: Math.max(80, free.offsetWidth),
      height: Math.max(80, free.offsetHeight),
    };
    lowest = Camera.least(Camera.bounds(targets.values()), screen());
  };
  const compact = () => Camera.isCompact({ width, height });

  // Drawing ---------------------------------------------------------------------

  const element = (id: string) => elements.get(id);
  const position = (id: string) => {
    const node = elements.get(id);
    const at = drawn.get(id);
    if (node === undefined) {
      return;
    }
    if (at === undefined) {
      node.removeAttribute("data-placed");
      return;
    }
    const transform = translate(at);
    const carry = carries.get(id);
    if (carry !== undefined) {
      carry.to(transform);
      return;
    }
    if (node.style.transform !== transform) {
      node.style.transform = transform;
    }
    if (!node.hasAttribute("data-placed")) {
      node.setAttribute("data-placed", "");
    }
  };
  const scan = () => {
    elements.clear();
    for (const node of sheet.querySelectorAll<HTMLElement>(":scope > [data-node]")) {
      const id = node.dataset.node;
      if (id !== undefined) {
        elements.set(id, node);
        resize.observe(node);
      }
    }
    for (const id of drawn.keys()) {
      if (!elements.has(id)) {
        drawn.delete(id);
        sizes.delete(id);
        picked.delete(id);
        near.delete(id);
      }
    }
    for (const [id, node] of elements) {
      const target = targets.get(id);
      if (!drawn.has(id) && target !== undefined) {
        drawn.set(id, {
          x: target.x,
          y: target.y,
          width: target.width,
          height: target.height,
        });
        if (revealed && !reduced.matches) {
          node.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 240,
            easing: "ease-out",
          });
        }
        // A new frame is brought into view, unless someone moves the camera first.
        if (revealed && framed(id)) {
          clearTimeout(visiting);
          visiting = setTimeout(() => {
            focus([id]);
            holds = { frame: id };
          }, 260);
        }
      }
      position(id);
      if (node.hasAttribute("data-picked") !== picked.has(id)) {
        node.toggleAttribute("data-picked", picked.has(id));
      }
    }
    edges.clear();
    for (const group of sheet.querySelectorAll("[data-edge]")) {
      edges.set(group.getAttribute("data-edge") ?? "", {
        group,
        line: group.querySelector("[data-line]"),
        tip: group.querySelector("[data-tip]"),
        label: null,
      });
    }
    for (const label of sheet.querySelectorAll("[data-edge-label]")) {
      const edge = edges.get(label.getAttribute("data-edge-label") ?? "");
      if (edge !== undefined) {
        edge.label = label;
      }
    }
  };
  /** Draws edges on their arranged paths, or straight between nodes that a drag moves. */
  const links = (shown: ReadonlyArray<Link> = scene.links, straight = false) => {
    for (const link of shown) {
      const edge = edges.get(link.key);
      const from = drawn.get(link.from);
      const to = drawn.get(link.to);
      if (edge === undefined || from === undefined || to === undefined) {
        continue;
      }
      const path = straight ? route(from, to) : null;
      set(edge.line, "d", path?.d ?? link.d);
      set(edge.tip, "d", path?.tip ?? link.tip);
      if (edge.label !== null) {
        const spot = path === null ? link.label : path.middle;
        if (spot !== null) {
          const text = edge.label.firstElementChild;
          set(text, "x", String(spot.x));
          set(text, "y", String(spot.y));
        }
        edge.label.toggleAttribute("data-hidden", spot === null);
      }
    }
  };
  /** Draws the minimap's cards, which change with the canvas and not with the camera. */
  const drawMap = () => {
    const w = map.clientWidth;
    const h = map.clientHeight;
    const world = Camera.bounds(drawn.values());
    const context = picture?.getContext("2d");
    if (w === 0 || world === null || picture === null || !context) {
      mapScale = null;
      return;
    }
    const ratio = globalThis.devicePixelRatio || 1;
    picture.width = Math.round(w * ratio);
    picture.height = Math.round(h * ratio);
    const scale = Math.min((w - 16) / world.width, (h - 16) / world.height);
    mapScale = {
      scale,
      x: (w - world.width * scale) / 2 - world.x * scale,
      y: (h - world.height * scale) / 2 - world.y * scale,
    };
    const style = getComputedStyle(map);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, w, h);
    for (const [id, at] of drawn) {
      const status = elements.get(id)?.dataset.status ?? "current";
      const box = {
        x: mapScale.x + at.x * scale,
        y: mapScale.y + at.y * scale,
        width: Math.max(1.5, at.width * scale),
        height: Math.max(1.5, at.height * scale),
      };
      context.fillStyle = style.getPropertyValue(`--minimap-${status}`) || "#ccc";
      context.fillRect(box.x, box.y, box.width, box.height);
      if (id === scene.selected) {
        context.strokeStyle = style.getPropertyValue("--minimap-selected");
        context.lineWidth = 1.5;
        context.strokeRect(box.x - 1, box.y - 1, box.width + 2, box.height + 2);
      }
    }
    lookOnMap();
  };
  const lookOnMap = () => {
    if (mapScale === null || mapView === null) {
      return;
    }
    const { scale, x, y } = mapScale;
    const view = visible();
    carried.map?.to(translate({ x: x + view.x * scale, y: y + view.y * scale }));
    mapView.style.width = `${view.width * scale}px`;
    mapView.style.height = `${view.height * scale}px`;
  };
  /** The cards whose output waits until the camera comes near. */
  const heavy = () => {
    const found = new Map<string, Box>();
    for (const [id, node] of elements) {
      const at = drawn.get(id);
      if (at !== undefined && node.hasAttribute("data-heavy")) {
        found.set(id, at);
      }
    }
    return found;
  };
  /**
   * Hides the cards more than two screens away. The browser sorts every card it shows
   * whenever one of them repaints, as an HTML output does each time it moves.
   */
  const cull = () => {
    const view = visible();
    const shown = Camera.around(view, 2);
    known = Camera.around(view, 1);
    for (const [id, node] of elements) {
      const at = drawn.get(id);
      const away = !whole && at !== undefined && !Camera.overlaps(at, shown);
      if (node.hasAttribute("data-away") !== away) {
        node.toggleAttribute("data-away", away);
      }
    }
    for (const link of scene.links) {
      const from = drawn.get(link.from);
      const to = drawn.get(link.to);
      const edge = edges.get(link.key);
      const box = from && to ? Camera.bounds([from, to]) : null;
      const away = !whole && box !== null && !Camera.overlaps(box, shown);
      if (edge !== undefined && edge.group.hasAttribute("data-away") !== away) {
        edge.group.toggleAttribute("data-away", away);
        edge.label?.toggleAttribute("data-away", away);
      }
    }
  };
  /** Focuses a card, which has to show before it can. */
  const enter = (id: string) => {
    const node = elements.get(id);
    node?.removeAttribute("data-away");
    node?.focus({ preventScroll: true });
  };
  /** Draws the sheet at the camera's zoom, so its text is sharp. */
  const bake = () => {
    if (baked !== camera.zoom) {
      baked = camera.zoom;
      sheet.style.transform = `scale(${baked})`;
    }
    cull();
  };
  /**
   * Sizes names for the camera's zoom, and shows outputs or summaries. Both style every
   * card, so they wait until the camera rests.
   */
  const level = () => {
    const zoom = String(camera.zoom);
    if (root.dataset.scale !== zoom) {
      root.dataset.scale = zoom;
      root.style.setProperty("--canvas-zoom", zoom);
    }
    const crowded =
      !whole && Near.onScreen({ places: heavy(), view: visible() }) > Near.most;
    const shown = camera.zoom < farZoom || crowded ? "far" : "near";
    if (root.dataset.zoom !== shown) {
      root.dataset.zoom = shown;
    }
  };
  const paint = () => {
    const ratio = camera.zoom / baked;
    if (ratio > 2 || ratio < 0.5) {
      bake();
    } else if (known === null || !Camera.contains(known, visible())) {
      cull();
    }
    carried.layer.to(
      `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.zoom / baked})`,
    );
    let gap = 24 * camera.zoom;
    while (gap < 14) {
      gap *= 2;
    }
    if (gap !== spacing) {
      spacing = gap;
      ground.style.backgroundSize = `${gap}px ${gap}px`;
    }
    carried.ground.to(
      `translate3d(${(camera.x % gap) - gap}px, ${(camera.y % gap) - gap}px, 0)`,
    );
    const percent = `${Math.round(camera.zoom * 100)}%`;
    if (zoomLabel !== null && zoomLabel.textContent !== percent) {
      zoomLabel.textContent = percent;
    }
    lookOnMap();
  };
  const tick = (now: number) => {
    frame = 0;
    if (motion !== null && !motion(now)) {
      motion = null;
      goal = null;
      arrived();
    }
    if (gesture.kind === "drag") {
      drag(gesture);
    } else if (gesture.kind === "marquee") {
      marquee(gesture);
    }
    if (moved) {
      moved = false;
      paint();
    }
    if (motion !== null) {
      redraw();
    }
  };
  const redraw = () => {
    if (frame === 0) {
      frame = requestAnimationFrame(tick);
    }
  };
  /** Draws what waited for the camera, once it has held still. */
  const rest = () => {
    const held = performance.now() - movedAt;
    if (held < restAfter - 4) {
      resting = setTimeout(rest, restAfter - held);
      return;
    }
    resting = undefined;
    // Whole device pixels keep text on the grid it was drawn for.
    const ratio = globalThis.devicePixelRatio || 1;
    camera = {
      zoom: camera.zoom,
      x: Math.round(camera.x * ratio) / ratio,
      y: Math.round(camera.y * ratio) / ratio,
    };
    bake();
    level();
    paint();
    root.removeAttribute("data-moving");
    remember();
    approach();
  };
  /** The card someone looks at: the selected one in view, or the closest to the middle. */
  const looked = () => {
    const chosen = scene.selected === null ? undefined : drawn.get(scene.selected);
    return scene.selected !== null &&
      chosen !== undefined &&
      Camera.overlaps(chosen, visible())
      ? scene.selected
      : nearestToCenter();
  };
  /** Keeps where the camera looks, from the corner of the card someone looks at. */
  const remember = () => {
    const center = Camera.toCanvas(camera, middle());
    const card = looked();
    const at = card === undefined ? undefined : drawn.get(card);
    if (
      revealed &&
      holds !== "opening" &&
      !whole &&
      card !== undefined &&
      at !== undefined
    ) {
      places.keep({
        card,
        x: Math.round(center.x - at.x),
        y: Math.round(center.y - at.y),
        zoom: camera.zoom,
        selected: scene.selected,
      });
    }
  };
  const look = (next: Camera.Camera) => {
    camera = next;
    moved = true;
    movedAt = performance.now();
    if (resting === undefined) {
      root.setAttribute("data-moving", "");
      resting = setTimeout(rest, restAfter);
    }
    redraw();
  };
  const zoomed = (zoom: number) => Camera.clamp(zoom, lowest, Camera.maxZoom);
  const zoomAt = (zoom: number, at: Point) =>
    look(Camera.holding(Camera.toCanvas(camera, at), at, zoomed(zoom)));

  /**
   * Gives the cards near the resting camera their output, two at a time, so a tap
   * between them is answered.
   */
  const approach = () => {
    if (approaching === 0 && revealed && !whole) {
      approaching = requestAnimationFrame(() => {
        approaching = 0;
        if (resting !== undefined || root.dataset.zoom === "far") {
          return;
        }
        if ([...near].some((id) => element(id)?.hasAttribute("data-pending"))) {
          approach();
          return;
        }
        const looking = {
          places: heavy(),
          view: visible(),
          near,
          selected: scene.selected,
        };
        const next = Near.wanted(looking).slice(0, 2);
        const gone = next.length === 0 ? Near.dropped(looking) : [];
        if (next.length + gone.length === 0) {
          return;
        }
        for (const id of next) {
          near.add(id);
        }
        for (const id of gone) {
          near.delete(id);
        }
        report({ _tag: "Neared", ids: [...near] });
        approach();
      });
    }
  };

  // Camera ----------------------------------------------------------------------

  /**
   * Paints where the camera arrived and reports the request it followed, so a reader of
   * the viewport sees the framed cells even when frames are slow.
   */
  const arrived = () => {
    if (answering !== null) {
      const key = answering;
      answering = null;
      moved = false;
      paint();
      report({ _tag: "Framed", key });
    }
  };
  const stop = () => {
    clearTimeout(visiting);
    holds = null;
    motion = null;
    goal = null;
    arrived();
  };
  /** Moves the camera to `next`, through the zoom levels between at an even pace. */
  const fly = (next: Camera.Camera, duration = 420) => {
    clearTimeout(visiting);
    holds = null;
    motion = null;
    goal = null;
    if (reduced.matches || width === 0) {
      look(next);
      arrived();
      return;
    }
    const from = camera;
    const center = middle();
    const a = Camera.toCanvas(from, center);
    const b = Camera.toCanvas(next, center);
    const start = performance.now();
    const began = drift;
    goal = next;
    motion = (now) => {
      const passed = Camera.clamp((now - start) / duration, 0, 1);
      const t = easeInOut(passed);
      look(
        Camera.holding(
          {
            x: a.x + (b.x - a.x) * t + drift.x - began.x,
            y: a.y + (b.y - a.y) * t + drift.y - began.y,
          },
          center,
          from.zoom * (next.zoom / from.zoom) ** t,
        ),
      );
      return passed < 1;
    };
    look(from);
  };
  const fit = () => {
    const all = Camera.bounds(targets.values());
    if (all !== null && width > 0) {
      fly(Camera.fitting(all, screen()));
      holds = "all";
    }
  };
  /** Flies to the drawn nodes of `ids`, if any is drawn. */
  const focus = (ids: Iterable<string>) => {
    const box = Camera.bounds(
      [...ids].flatMap((id) => {
        const at = drawn.get(id);
        return at === undefined ? [] : [at];
      }),
    );
    if (box !== null) {
      fly(Camera.fitting(box, screen(), closest, 16));
    }
  };
  /** Flies to one card, at the size it reads at. */
  const read = (id: string) => {
    const box = drawn.get(id);
    if (box !== undefined && width > 0) {
      fly(Camera.reading(box, screen()), 340);
    }
  };
  const zoomTo = (zoom: number) => {
    const center = middle();
    fly(Camera.holding(Camera.toCanvas(camera, center), center, zoomed(zoom)), 220);
  };
  /** Whether the camera shows every card, or is on its way there. */
  const isFitted = () => {
    const all = Camera.bounds(targets.values());
    return all !== null && Camera.isNear(goal ?? camera, Camera.fitting(all, screen()));
  };
  const nearestToCenter = () => {
    const center = Camera.toCanvas(camera, middle());
    let best: { id: string; distance: number } | undefined;
    for (const [id, box] of drawn) {
      const distance = Math.hypot(
        Math.max(box.x - center.x, 0, center.x - box.x - box.width),
        Math.max(box.y - center.y, 0, center.y - box.y - box.height),
      );
      if (!framed(id) && (best === undefined || distance < best.distance)) {
        best = { id, distance };
      }
    }
    return best?.id;
  };
  /** Shows every card, or goes back to where the camera was before. */
  const overview = () => {
    if (!isFitted()) {
      before = camera;
      fit();
      return;
    }
    const card = scene.selected ?? scene.places[0]?.id;
    if (before !== null) {
      fly(before);
      before = null;
    } else if (card !== undefined) {
      read(card);
    }
  };
  /** Selects and shows the card `by` steps along in the document. */
  const turn = (by: 1 | -1) => {
    const cards = scene.places.filter((place) => !framed(place.id));
    const current = scene.selected ?? nearestToCenter();
    const at = cards.findIndex((place) => place.id === current);
    const next = cards[(at + by + cards.length) % cards.length];
    if (next !== undefined) {
      pick([]);
      ask(next.id);
      read(next.id);
    }
  };
  const actual = () => zoomTo(1);
  const selection = () => {
    if (picked.size === 0 && scene.selected !== null && compact()) {
      read(scene.selected);
      return;
    }
    focus(
      picked.size > 0
        ? picked
        : scene.selected === null
          ? targets.keys()
          : [scene.selected],
    );
  };
  /**
   * Follows a request the camera has not followed yet, and reports it once the camera
   * rests, at once when none of its cells is drawn.
   */
  const follow = () => {
    const request = scene.request;
    if (request === null || request.key === followed) {
      return;
    }
    followed = request.key;
    answering = request.key;
    const [first] = request.cells;
    switch (request.act) {
      case "fit":
        fit();
        break;
      case "actual":
        actual();
        break;
      case "read":
        before = camera;
        if (first !== undefined) {
          read(first);
        }
        break;
      case "frame":
        focus(request.cells);
        break;
      case "pick":
        pick([...picked, ...request.cells]);
        break;
      case "unpick":
        pick([...picked].filter((id) => !request.cells.includes(id)));
    }
    if (motion === null) {
      arrived();
    }
  };
  /** Brings a node into view, centring it when any part of it is outside. */
  const reveal = (id: string) => {
    const at = targets.get(id) ?? drawn.get(id);
    if (at === undefined || width === 0) {
      return;
    }
    const view = visible();
    if (Camera.contains(view, at)) {
      return;
    }
    if (compact()) {
      read(id);
      return;
    }
    const { room } = screen();
    const zoom = Math.max(
      camera.zoom,
      Math.min(0.85, room.width / at.width, room.height / at.height),
    );
    const tall = at.height * zoom > room.height;
    fly(
      Camera.holding(
        { x: at.x + at.width / 2, y: tall ? at.y : at.y + at.height / 2 },
        { x: room.x + room.width / 2, y: tall ? room.y : room.y + room.height / 2 },
        zoom,
      ),
    );
  };

  // Placement -------------------------------------------------------------------

  /** Where a node is on screen now, which differs from its place while it glides. */
  const shownAt = (id: string, at: Point): Point => {
    const node = elements.get(id);
    if (node === undefined || !glides.has(id)) {
      return { x: at.x, y: at.y };
    }
    const { e, f } = new DOMMatrixReadOnly(getComputedStyle(node).transform);
    return { x: e, y: f };
  };
  /** Puts every node at its target, gliding those on screen from where they were. */
  const place = (animate: boolean) => {
    if (gesture.kind === "drag") {
      return;
    }
    const view = visible();
    const moving: Array<{ id: string; from: Point; to: Point }> = [];
    for (const [id, target] of targets) {
      const at = drawn.get(id);
      const next = {
        x: target.x,
        y: target.y,
        width: target.width,
        height: target.height,
      };
      if (
        at !== undefined &&
        (Math.abs(at.x - next.x) > 0.5 || Math.abs(at.y - next.y) > 0.5) &&
        (Camera.overlaps(at, view) || Camera.overlaps(next, view))
      ) {
        moving.push({ id, from: shownAt(id, at), to: next });
      }
      drawn.set(id, next);
      position(id);
    }
    cull();
    for (const { id } of moving) {
      elements.get(id)?.removeAttribute("data-away");
    }
    if (animate && !reduced.matches && moving.length > 0 && moving.length <= gliders) {
      root.setAttribute("data-gliding", "");
      clearTimeout(gliding);
      gliding = setTimeout(() => root.removeAttribute("data-gliding"), glide);
      for (const { id, from, to } of moving) {
        glides.get(id)?.cancel();
        const animation = elements
          .get(id)
          ?.animate([{ transform: translate(from) }, { transform: translate(to) }], {
            duration: glide,
            easing: ease,
          });
        if (animation !== undefined) {
          glides.set(id, animation);
          animation.addEventListener("finish", () => {
            if (glides.get(id) === animation) {
              glides.delete(id);
            }
          });
        }
      }
    }
    links();
    drawMap();
  };
  /**
   * Shifts the canvas under the camera so the card someone looks at stays where it is
   * when other cards take a new size.
   */
  const anchor = () => {
    const id = looked();
    const at = id === undefined ? undefined : drawn.get(id);
    const target = id === undefined ? undefined : targets.get(id);
    if (at === undefined || target === undefined) {
      return;
    }
    const dx = target.x - at.x;
    const dy = target.y - at.y;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
      return;
    }
    for (const [other, box] of drawn) {
      box.x += dx;
      box.y += dy;
      position(other);
    }
    // The camera moves within this frame, and so does everything that looks somewhere.
    const shifted = (from: Camera.Camera): Camera.Camera => ({
      ...from,
      x: from.x - dx * from.zoom,
      y: from.y - dy * from.zoom,
    });
    camera = shifted(camera);
    before = before === null ? null : shifted(before);
    drift = { x: drift.x + dx, y: drift.y + dy };
    if (gesture.kind === "pinch") {
      const { x, y } = gesture.anchor;
      gesture = { ...gesture, anchor: { x: x + dx, y: y + dy } };
    }
    paint();
  };

  // Input -----------------------------------------------------------------------

  const ask = (cell: string | null) => {
    if (cell !== scene.selected) {
      asked = cell;
      report({ _tag: "Selected", cell });
    }
  };
  const pick = (ids: Iterable<string>) => {
    const next = new Set(ids);
    if (next.size === picked.size && [...next].every((id) => picked.has(id))) {
      return;
    }
    for (const id of new Set([...picked, ...next])) {
      elements.get(id)?.toggleAttribute("data-picked", next.has(id));
    }
    picked.clear();
    for (const id of next) {
      picked.add(id);
    }
    report({ _tag: "Picked", ids: [...picked] });
  };

  const guides = (
    lines: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>,
  ) => {
    if (lines.length === 0 && guideLines?.childElementCount === 0) {
      return;
    }
    guideLines?.replaceChildren(
      ...lines.map((line) => {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "line");
        for (const [name, value] of Object.entries(line)) {
          path.setAttribute(name, String(value));
        }
        return path;
      }),
    );
  };
  /**
   * Snaps the moving nodes' box to the edges and centres of the nodes around it, and
   * returns the shift with the guides it lines up on.
   */
  const snap = (moving: ReadonlyMap<string, unknown>, box: Box) => {
    const threshold = snapDistance / camera.zoom;
    const view = visible();
    const others = [...drawn].flatMap(([id, at]) =>
      !moving.has(id) && Camera.overlaps(at, view) ? [at] : [],
    );
    const closest = (side: (at: Box) => ReadonlyArray<number>) => {
      let best: { shift: number; value: number } | null = null;
      for (const at of others) {
        for (const value of side(at)) {
          for (const own of side(box)) {
            const shift = value - own;
            if (
              Math.abs(shift) <= threshold &&
              (best === null || Math.abs(shift) < Math.abs(best.shift))
            ) {
              best = { shift, value };
            }
          }
        }
      }
      return best;
    };
    const x = closest(across);
    const y = closest(down);
    const at = { ...box, x: box.x + (x?.shift ?? 0), y: box.y + (y?.shift ?? 0) };
    const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const matching = (side: (at: Box) => ReadonlyArray<number>, value: number) =>
      others.filter((other) => side(other).some((v) => Math.abs(v - value) < 0.5));
    if (x !== null) {
      const line = Camera.bounds([at, ...matching(across, x.value)]) ?? at;
      lines.push({
        x1: x.value,
        y1: line.y - 16,
        x2: x.value,
        y2: line.y + line.height + 16,
      });
    }
    if (y !== null) {
      const line = Camera.bounds([at, ...matching(down, y.value)]) ?? at;
      lines.push({
        x1: line.x - 16,
        y1: y.value,
        x2: line.x + line.width + 16,
        y2: y.value,
      });
    }
    return { dx: at.x - box.x, dy: at.y - box.y, lines };
  };

  /** Draws the nodes a drag holds where the pointer took them. */
  const drag = (held: Extract<Gesture, { kind: "drag" }>) => {
    const dx = (held.at.x - held.start.x) / camera.zoom;
    const dy = (held.at.y - held.start.y) / camera.zoom;
    const box = Camera.bounds(
      [...held.origins].flatMap(([id, from]) => {
        const size = drawn.get(id);
        return size === undefined
          ? []
          : [
              {
                x: from.x + dx,
                y: from.y + dy,
                width: size.width,
                height: size.height,
              },
            ];
      }),
    );
    const snapped =
      box === null || held.loose
        ? { dx: 0, dy: 0, lines: [] }
        : snap(held.origins, box);
    if (!held.moved) {
      held.moved = true;
      // Every other arrangement turns into Free, whose edges run straight.
      if (!scene.free) {
        links(scene.links, true);
      }
    }
    for (const [id, from] of held.origins) {
      const at = drawn.get(id);
      if (at !== undefined) {
        at.x = Math.round(from.x + dx + snapped.dx);
        at.y = Math.round(from.y + dy + snapped.dy);
        position(id);
      }
    }
    guides(snapped.lines);
    links(held.links, true);
  };
  const marquee = (held: Extract<Gesture, { kind: "marquee" }>) => {
    const area = {
      x: Math.min(held.start.x, held.at.x),
      y: Math.min(held.start.y, held.at.y),
      width: Math.abs(held.at.x - held.start.x),
      height: Math.abs(held.at.y - held.start.y),
    };
    if (marqueeBox !== null) {
      marqueeBox.style.transform = translate(area);
      marqueeBox.style.width = `${area.width}px`;
      marqueeBox.style.height = `${area.height}px`;
      marqueeBox.toggleAttribute("data-active", true);
    }
    const within = {
      ...Camera.toCanvas(camera, area),
      width: area.width / camera.zoom,
      height: area.height / camera.zoom,
    };
    pick([
      ...held.base,
      ...[...drawn].flatMap(([id, at]) => (Camera.overlaps(at, within) ? [id] : [])),
    ]);
  };

  /** Ends a drag's marks on the nodes it held. */
  const release = (held: Extract<Gesture, { kind: "drag" }>) => {
    guides([]);
    for (const id of held.origins.keys()) {
      element(id)?.removeAttribute("data-dragging");
      const carry = carries.get(id);
      carries.delete(id);
      position(id);
      carry?.drop();
    }
  };
  /** Puts back the nodes a drag moved without committing it. */
  const cancel = (held: Extract<Gesture, { kind: "drag" }>) => {
    release(held);
    for (const [id, from] of held.origins) {
      const at = drawn.get(id);
      if (at !== undefined) {
        at.x = from.x;
        at.y = from.y;
        position(id);
      }
    }
    links();
  };
  const begin = (next: Gesture) => {
    gesture = next;
    // The mark sets the cursor, which every element inherits. Fingers have none, so
    // their gestures start without styling the whole canvas.
    if (next.kind === "idle" || next.kind === "pressed" || touches.size > 0) {
      root.removeAttribute("data-gesture");
    } else {
      root.setAttribute("data-gesture", next.kind);
    }
  };
  const capture = (pointer: number) => {
    // The pointer may have gone since its event was sent.
    try {
      viewport.setPointerCapture(pointer);
    } catch {
      begin({ kind: "idle" });
    }
  };
  const aim = (node: string | null) => report({ _tag: "Aimed", node });

  const onPointerDown = (event: PointerEvent) => {
    if (chrome(event.target)) {
      return;
    }
    locate();
    stop();
    clearTimeout(aiming);
    const at = local(event);
    const touch = event.pointerType === "touch";
    if (touch) {
      // A pointer the browser took for a scroll may never have reported its end.
      if (event.isPrimary) {
        touches.clear();
      }
      touches.set(event.pointerId, at);
      const [a, b] = [...touches.values()];
      if (touches.size === 2 && a !== undefined && b !== undefined) {
        if (gesture.kind === "drag") {
          cancel(gesture);
        }
        for (const pointer of touches.keys()) {
          capture(pointer);
        }
        begin({
          kind: "pinch",
          distance: Math.hypot(a.x - b.x, a.y - b.y),
          zoom: camera.zoom,
          anchor: Camera.toCanvas(camera, {
            x: (a.x + b.x) / 2,
            y: (a.y + b.y) / 2,
          }),
        });
        return;
      }
      if (touches.size > 2) {
        return;
      }
    }
    if (event.button === 2 || (event.button === 0 && event.ctrlKey)) {
      aim(nodeAt(event.target));
      return;
    }
    if (event.button === 1 || (event.button === 0 && space)) {
      event.preventDefault();
      begin({ kind: "pan", pointer: event.pointerId, last: at, samples: [] });
      capture(event.pointerId);
      return;
    }
    const taken = live(event.target);
    // A finger can pan from an output, which keeps its taps and its own scrolling. A
    // mouse and a field keep the whole press.
    if (event.button !== 0 || (taken && (!touch || field(event.target)))) {
      return;
    }
    const node = nodeAt(event.target);
    begin({
      kind: "pressed",
      pointer: event.pointerId,
      touch,
      at,
      time: event.timeStamp,
      node,
      cell: cellAt(event.target),
      shift: event.shiftKey,
      live: taken,
    });
    if (touch) {
      aiming = setTimeout(() => aim(node), aimAfter);
    }
  };

  /** Turns a press that moved into the gesture it became. */
  const start = (press: Extract<Gesture, { kind: "pressed" }>, at: Point) => {
    clearTimeout(aiming);
    const node = press.node;
    const holds =
      node !== null &&
      scene.movable &&
      !press.live &&
      (!press.touch || node === scene.selected || picked.has(node));
    if (node !== null && holds) {
      const moving = picked.has(node) ? [...picked] : [node];
      if (!press.touch && !picked.has(node)) {
        pick([node]);
      }
      const origins = new Map(
        moving.flatMap((id) => {
          const box = drawn.get(id);
          return box === undefined ? [] : [[id, { x: box.x, y: box.y }] as const];
        }),
      );
      begin({
        kind: "drag",
        pointer: press.pointer,
        start: press.at,
        origins,
        links: scene.links.filter(
          (link) => origins.has(link.from) || origins.has(link.to),
        ),
        at,
        loose: false,
        moved: false,
      });
      for (const id of origins.keys()) {
        glides.get(id)?.cancel();
        glides.delete(id);
        const held = element(id);
        if (held !== undefined) {
          held.setAttribute("data-dragging", "");
          carries.set(id, carrier(held));
        }
      }
    } else if (press.shift && !press.touch) {
      begin({
        kind: "marquee",
        pointer: press.pointer,
        start: press.at,
        base: new Set(picked),
        at,
      });
    } else {
      begin({ kind: "pan", pointer: press.pointer, last: press.at, samples: [] });
    }
    capture(press.pointer);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (gesture.kind === "idle") {
      return;
    }
    const at = local(event);
    if (touches.has(event.pointerId)) {
      touches.set(event.pointerId, at);
    }
    if (gesture.kind === "pinch") {
      const [a, b] = [...touches.values()];
      if (a !== undefined && b !== undefined) {
        const apart = Math.hypot(a.x - b.x, a.y - b.y);
        look(
          Camera.holding(
            gesture.anchor,
            { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
            zoomed((gesture.zoom * apart) / Math.max(1, gesture.distance)),
          ),
        );
      }
      return;
    }
    if (gesture.pointer !== event.pointerId) {
      return;
    }
    if (gesture.kind === "pressed") {
      const far = Math.hypot(at.x - gesture.at.x, at.y - gesture.at.y);
      if (far < (gesture.touch ? touchReach : reach)) {
        return;
      }
      start(gesture, at);
    }
    if (gesture.kind === "pan") {
      const { last, samples } = gesture;
      look({ ...camera, x: camera.x + at.x - last.x, y: camera.y + at.y - last.y });
      gesture.last = at;
      samples.push({ ...at, time: event.timeStamp });
      if (samples.length > 6) {
        samples.shift();
      }
    } else if (gesture.kind === "drag") {
      gesture.at = at;
      gesture.loose = event.altKey;
      redraw();
    } else if (gesture.kind === "marquee") {
      gesture.at = at;
      redraw();
    }
  };

  /** Lets the camera run on after a pan and slow down. */
  const coast = (samples: ReadonlyArray<Point & { time: number }>, time: number) => {
    const first = samples[0];
    const last = samples.at(-1);
    if (
      first === undefined ||
      last === undefined ||
      last.time <= first.time ||
      time - last.time > 60 ||
      reduced.matches
    ) {
      return;
    }
    let vx = (last.x - first.x) / (last.time - first.time);
    let vy = (last.y - first.y) / (last.time - first.time);
    if (Math.hypot(vx, vy) <= 0.25) {
      return;
    }
    let then = performance.now();
    motion = (now) => {
      // The first frame may have begun before the finger lifted.
      const passed = Math.max(0, now - then);
      then = Math.max(then, now);
      look({ ...camera, x: camera.x + vx * passed, y: camera.y + vy * passed });
      const decay = Math.exp(-passed / 240);
      vx *= decay;
      vy *= decay;
      return Math.hypot(vx, vy) > 0.02;
    };
    redraw();
  };

  /** What a tap or a click on the canvas does. */
  const tap = (press: Press, now: number) => {
    const { node, cell, shift, touch, at } = press;
    if (shift && node !== null) {
      const next = new Set(picked);
      if (!next.delete(node)) {
        next.add(node);
      }
      pick(next);
      return;
    }
    const again =
      touch &&
      lastTap !== null &&
      lastTap.node === node &&
      now - lastTap.time < doubleTap &&
      Math.hypot(at.x - lastTap.at.x, at.y - lastTap.at.y) < 32
        ? lastTap
        : null;
    if (again !== null) {
      lastTap = null;
      // The first tap may have gone to the card already.
      if (!again.went) {
        zoomToggle(node);
      }
      return;
    }
    let went = false;
    if (node === null) {
      pick([]);
      ask(null);
      viewport.focus({ preventScroll: true });
    } else if (framed(node) && cell === null) {
      pick([node]);
    } else {
      pick([]);
      ask(cell ?? node);
      if (cell === node) {
        enter(node);
      }
      const box = drawn.get(node);
      // A finger on the overview goes to the card it names.
      if (
        touch &&
        box !== undefined &&
        camera.zoom < Camera.reading(box, screen()).zoom * 0.6
      ) {
        before = camera;
        read(node);
        went = true;
      }
    }
    lastTap = { node, at, time: now, went };
  };
  /** Goes to a card, or back to where the camera was when it shows the card already. */
  const zoomToggle = (node: string | null) => {
    const box = node === null ? undefined : drawn.get(node);
    if (node === null || box === undefined) {
      overview();
      return;
    }
    if (!Camera.isNear(camera, Camera.reading(box, screen()))) {
      before = camera;
      read(node);
    } else if (before !== null) {
      fly(before);
      before = null;
    } else {
      fit();
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    clearTimeout(aiming);
    touches.delete(event.pointerId);
    const cancelled = event.type === "pointercancel";
    if (gesture.kind === "pinch") {
      // The finger that stays goes on as a pan.
      const [left] = [...touches];
      begin(
        left === undefined
          ? { kind: "idle" }
          : { kind: "pan", pointer: left[0], last: left[1], samples: [] },
      );
      return;
    }
    if (gesture.kind === "idle" || gesture.pointer !== event.pointerId) {
      return;
    }
    const ended = gesture;
    // The last move may still wait for its frame.
    if (!cancelled && ended.kind === "drag") {
      ended.at = local(event);
      drag(ended);
    } else if (!cancelled && ended.kind === "marquee") {
      ended.at = local(event);
      marquee(ended);
    }
    begin({ kind: "idle" });
    if (viewport.hasPointerCapture(event.pointerId)) {
      viewport.releasePointerCapture(event.pointerId);
    }
    switch (ended.kind) {
      case "pressed":
        // A press this long opened a menu.
        if (
          !cancelled &&
          !ended.live &&
          !(ended.touch && event.timeStamp - ended.time > menuAfter)
        ) {
          tap(ended, event.timeStamp);
        }
        return;
      case "pan":
        // A cancelled pointer leaves the camera where it is, without inertia.
        if (!cancelled) {
          coast(ended.samples, event.timeStamp);
        }
        return;
      case "drag":
        // The browser cancels a pointer it takes over, as for a scroll or a system
        // gesture. The drag then commits nothing and its cells go back to where it
        // found them, as they do when the canvas stopped taking changes meanwhile.
        if (cancelled || !scene.movable) {
          cancel(ended);
        } else if (ended.moved) {
          release(ended);
          for (const id of ended.origins.keys()) {
            const at = drawn.get(id);
            const target = targets.get(id);
            if (at !== undefined && target !== undefined) {
              targets.set(id, { ...target, x: at.x, y: at.y });
            }
          }
          drawMap();
          commit(ended.origins.keys());
        } else {
          release(ended);
        }
        return;
      case "marquee": {
        marqueeBox?.removeAttribute("data-active");
        const only = picked.size === 1 ? [...picked][0] : undefined;
        if (only !== undefined && !framed(only)) {
          ask(only);
        }
      }
    }
  };
  /** Reports the places of moved nodes, or of every node when Free starts from them. */
  const commit = (ids: Iterable<string>) =>
    report({
      _tag: "Moved",
      positions: [...(scene.free ? ids : drawn.keys())].flatMap((id) => {
        const at = drawn.get(id);
        return at === undefined
          ? []
          : [{ id, x: Math.round(at.x), y: Math.round(at.y) }];
      }),
    });

  const onWheel = (event: WheelEvent) => {
    if (chrome(event.target)) {
      return;
    }
    const zooming = event.ctrlKey || event.metaKey;
    if (!zooming && scrolls(event)) {
      return;
    }
    event.preventDefault();
    stop();
    if (resting === undefined) {
      locate();
    }
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
    if (zooming) {
      const delta = Camera.clamp(event.deltaY * unit, -60, 60);
      zoomAt(camera.zoom * Math.exp(-delta * 0.0085), local(event));
      return;
    }
    const sideways = event.shiftKey && event.deltaX === 0;
    const dx = sideways ? event.deltaY : event.deltaX;
    const dy = sideways ? 0 : event.deltaY;
    look({ ...camera, x: camera.x - dx * unit, y: camera.y - dy * unit });
  };

  // Safari reports a trackpad's pinch as gesture events, which zoom the page.
  let gestureZoom = 1;
  const onGestureStart = (event: Event) => {
    event.preventDefault();
    stop();
    locate();
    gestureZoom = camera.zoom;
  };
  const onGestureChange = (event: Event) => {
    event.preventDefault();
    if (touches.size > 0) {
      return;
    }
    const pinched = event as Event & {
      scale?: number;
      clientX?: number;
      clientY?: number;
    };
    zoomAt(
      gestureZoom * (pinched.scale ?? 1),
      local({ clientX: pinched.clientX ?? 0, clientY: pinched.clientY ?? 0 }),
    );
  };
  /** The nearest node from `id` toward `key`, preferring the cells it is linked to. */
  const toward = (id: string, key: keyof typeof arrows) => {
    const from = drawn.get(id);
    if (from === undefined) {
      return undefined;
    }
    const [ux, uy] = arrows[key];
    const linked = new Set(
      scene.links.flatMap((link) =>
        link.from === id ? [link.to] : link.to === id ? [link.from] : [],
      ),
    );
    const cx = from.x + from.width / 2;
    const cy = from.y + from.height / 2;
    let best: { id: string; score: number } | undefined;
    for (const [other, box] of drawn) {
      if (other === id || framed(other)) {
        continue;
      }
      const dx = box.x + box.width / 2 - cx;
      const dy = box.y + box.height / 2 - cy;
      const along = dx * ux + dy * uy;
      if (along <= 8) {
        continue;
      }
      const score =
        along +
        Math.abs(dx * uy - dy * ux) * 1.6 -
        (linked.has(other) ? Math.min(along, 400) * 0.6 : 0);
      if (best === undefined || score < best.score) {
        best = { id: other, score };
      }
    }
    return best?.id;
  };
  const nudge = (dx: number, dy: number) => {
    const ids =
      picked.size > 0 ? [...picked] : scene.selected === null ? [] : [scene.selected];
    if (!scene.movable || !ids.some((id) => drawn.has(id))) {
      return;
    }
    holds = null;
    for (const id of ids) {
      const at = drawn.get(id);
      if (at !== undefined) {
        at.x += dx;
        at.y += dy;
        position(id);
      }
    }
    links(scene.links, true);
    drawMap();
    commit(ids);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (typing(event.target) || event.defaultPrevented) {
      return;
    }
    const inside = isElement(event.target) && viewport.contains(event.target);
    const key = event.key;
    if (key === " " && inside) {
      event.preventDefault();
      if (!space) {
        space = true;
        root.setAttribute("data-space", "");
      }
      return;
    }
    if (!inside && !(isElement(event.target) && root.contains(event.target))) {
      return;
    }
    if (isArrow(key) && inside) {
      event.preventDefault();
      if (event.shiftKey) {
        const step = event.altKey ? 1 : 12;
        const [x, y] = arrows[key];
        nudge(x * step, y * step);
        return;
      }
      const next =
        scene.selected !== null && drawn.has(scene.selected)
          ? toward(scene.selected, key)
          : nearestToCenter();
      if (next !== undefined) {
        pick([]);
        ask(next);
        reveal(next);
        enter(next);
      }
      return;
    }
    if (inside && (key === "ContextMenu" || (key === "F10" && event.shiftKey))) {
      aim(nodeAt(event.target) ?? scene.selected);
      return;
    }
    const opened = cellAt(event.target) ?? scene.selected;
    if (key === "Enter" && inside && opened !== null) {
      event.preventDefault();
      report({ _tag: "Opened", cell: opened });
      return;
    }
    if (key === "Escape" && inside) {
      event.preventDefault();
      pick([]);
      ask(null);
      viewport.focus({ preventScroll: true });
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const act =
      event.shiftKey && event.code === "Digit1"
        ? fit
        : event.shiftKey && event.code === "Digit2"
          ? selection
          : event.shiftKey && event.code === "Digit0"
            ? actual
            : key === "+" || key === "="
              ? () => zoomTo(camera.zoom * 1.25)
              : key === "-" || key === "_"
                ? () => zoomTo(camera.zoom / 1.25)
                : undefined;
    if (act !== undefined) {
      event.preventDefault();
      act();
    }
  };
  const letGo = () => {
    space = false;
    root.removeAttribute("data-space");
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === " ") {
      letGo();
    }
  };
  const controls = new Map<string, () => void>([
    ["in", () => zoomTo(camera.zoom * 1.25)],
    ["out", () => zoomTo(camera.zoom / 1.25)],
    ["reset", actual],
    ["fit", fit],
    ["selection", selection],
    ["overview", overview],
    ["previous", () => turn(-1)],
    ["next", () => turn(1)],
  ]);
  const onClick = (event: MouseEvent) => {
    const control = isElement(event.target)
      ? event.target.closest("[data-camera]")?.getAttribute("data-camera")
      : undefined;
    controls.get(control ?? "")?.();
  };
  let lastPointer = "";
  const onPress = (event: PointerEvent) => {
    lastPointer = event.pointerType;
  };
  const onDoubleClick = (event: MouseEvent) => {
    const node = cellAt(event.target);
    if (node !== null && lastPointer !== "touch" && !live(event.target)) {
      report({ _tag: "Opened", cell: node });
    }
  };
  const onMinimap = (event: PointerEvent) => {
    if (mapScale === null || (event.type === "pointermove" && event.buttons === 0)) {
      return;
    }
    event.preventDefault();
    const box = map.getBoundingClientRect();
    const at = {
      x: (event.clientX - box.left - mapScale.x) / mapScale.scale,
      y: (event.clientY - box.top - mapScale.y) / mapScale.scale,
    };
    const next = Camera.holding(at, middle(), camera.zoom);
    if (event.type === "pointerdown") {
      map.setPointerCapture(event.pointerId);
      fly(next, 260);
    } else {
      stop();
      look(next);
    }
  };
  // Focus, find in page and `scrollIntoView` scroll the clipped viewport. The
  // camera takes the scroll over, so the content stays where the scroll put it.
  const onScroll = () => {
    const dx = viewport.scrollLeft;
    const dy = viewport.scrollTop;
    if (dx === 0 && dy === 0) {
      return;
    }
    viewport.scrollLeft = 0;
    viewport.scrollTop = 0;
    stop();
    look({ ...camera, x: camera.x - dx, y: camera.y - dy });
    moved = false;
    paint();
  };

  const measured = () => {
    measuring = undefined;
    report({
      _tag: "Measured",
      sizes: [...sizes].map(([id, size]) => ({ id, ...size })),
    });
  };
  /**
   * Keeps what the camera looks at in the middle when the pane changes its size, or a
   * bar or a sheet covers another part of it.
   */
  const refit = () => {
    const was = { width, height, middle: middle() };
    measureRoom();
    if (!revealed || was.width === 0) {
      open();
      return;
    }
    const { x, y } = middle();
    const next = {
      ...camera,
      x: camera.x + x - was.middle.x,
      y: camera.y + y - was.middle.y,
    };
    if (holds === "opening") {
      look(afresh());
      drawMap();
    } else if (holds === "all") {
      fit();
      drawMap();
    } else if (was.width !== width || was.height !== height) {
      look(next);
      drawMap();
    } else if (x !== was.middle.x || y !== was.middle.y) {
      fly(next, 220);
    }
  };
  const resize = new ResizeObserver((entries) => {
    let changed = false;
    let resized = false;
    for (const entry of entries) {
      const target = entry.target;
      if (target === viewport || target === free) {
        resized = true;
        continue;
      }
      const box = entry.borderBoxSize[0];
      changed =
        measure(target, box === undefined ? null : [box.inlineSize, box.blockSize]) ||
        changed;
    }
    if (resized) {
      refit();
    }
    if (changed) {
      clearTimeout(measuring);
      if (revealed) {
        measuring = setTimeout(measured, 50);
      } else {
        measured();
      }
    }
  });
  /**
   * Takes a card's size and says whether it is a new one. An output that still loads is
   * asked again, since it may settle at the very size its card was given.
   */
  const measure = (
    node: Element,
    size: readonly [width: number, height: number] | null,
  ): boolean => {
    const id = isHtml(node) ? node.dataset.node : undefined;
    if (
      id === undefined ||
      !isHtml(node) ||
      node.hasAttribute("data-pending") ||
      node.hasAttribute("data-away")
    ) {
      return false;
    }
    if (loading(node)) {
      unsettled.add(node);
      if (settling === undefined) {
        settling = setTimeout(settle, 150);
      }
      return false;
    }
    const [width, height] = size ?? [node.offsetWidth, node.offsetHeight];
    const next = { width: Math.round(width), height: Math.round(height) };
    const known = sizes.get(id);
    if (known?.width === next.width && known.height === next.height) {
      return false;
    }
    sizes.set(id, next);
    return true;
  };
  const settle = () => {
    settling = undefined;
    const nodes = [...unsettled];
    unsettled.clear();
    let changed = false;
    for (const node of nodes) {
      changed = (node.isConnected && measure(node, null)) || changed;
    }
    if (changed) {
      measured();
    }
  };

  /** The camera the canvas opens with, on the selected card or the first. */
  const afresh = () => {
    const all = Camera.bounds(targets.values());
    const first = Camera.openingOn(
      scene.places.filter((place) => !framed(place.id)),
      scene.selected,
      opened,
    );
    opened = first?.id ?? null;
    return all === null
      ? camera
      : whole
        ? Camera.fitting(all, screen())
        : Camera.opening(all, first, screen());
  };
  /** Shows the canvas once its places are known, where the camera was or afresh. */
  const open = () => {
    if (revealed || !scene.ready || width === 0 || targets.size === 0) {
      return;
    }
    if (whole && sheet.querySelector("[data-pending]") !== null) {
      cancelAnimationFrame(approaching);
      approaching = requestAnimationFrame(open);
      return;
    }
    revealed = true;
    place(false);
    const left = whole ? null : places.recall();
    const card = left === null ? undefined : targets.get(left.card);
    holds = left === null || card === undefined ? "opening" : null;
    camera =
      left === null || card === undefined
        ? afresh()
        : Camera.holding(
            { x: card.x + left.x, y: card.y + left.y },
            middle(),
            zoomed(left.zoom),
          );
    bake();
    level();
    paint();
    root.setAttribute("data-ready", "");
    // A cell selected since the last visit comes into view, and any other stays put.
    if (
      holds === null &&
      scene.selected !== null &&
      scene.selected !== left?.selected
    ) {
      reveal(scene.selected);
    }
    follow();
    approach();
  };

  const listening = new AbortController();
  const { signal } = listening;
  const active = { signal, passive: false };
  root.addEventListener("pointerdown", onPress, { signal, capture: true });
  viewport.addEventListener("pointerdown", onPointerDown, { signal });
  viewport.addEventListener("pointermove", onPointerMove, { signal });
  viewport.addEventListener("pointerup", onPointerUp, { signal });
  viewport.addEventListener("pointercancel", onPointerUp, { signal });
  viewport.addEventListener("wheel", onWheel, active);
  viewport.addEventListener("touchstart", onTouchStart, active);
  viewport.addEventListener("gesturestart", onGestureStart, active);
  viewport.addEventListener("gesturechange", onGestureChange, active);
  viewport.addEventListener("dblclick", onDoubleClick, { signal });
  viewport.addEventListener("scroll", onScroll, { signal });
  root.addEventListener("keydown", onKeyDown, { signal });
  root.addEventListener("keyup", onKeyUp, { signal });
  root.addEventListener("click", onClick, { signal });
  globalThis.addEventListener("blur", letGo, { signal });
  map.addEventListener("pointerdown", onMinimap, { signal });
  map.addEventListener("pointermove", onMinimap, { signal });
  dark.addEventListener("change", drawMap, { signal });
  measureRoom();
  resize.observe(viewport);
  resize.observe(free);

  return {
    /** Takes the view's latest scene. */
    update(next: Scene) {
      const previous = scene;
      scene = next;
      targets.clear();
      for (const target of next.places) {
        targets.set(target.id, target);
      }
      scan();
      if (width > 0) {
        lowest = Camera.least(Camera.bounds(targets.values()), screen());
      }
      if (whole && next.places.some((place) => !near.has(place.id))) {
        for (const { id } of next.places) {
          near.add(id);
        }
        report({ _tag: "Neared", ids: [...near] });
      }
      if (!revealed) {
        for (const [id, target] of targets) {
          drawn.set(id, { ...target });
          position(id);
        }
        open();
        return;
      }
      const arranged = previous.arrangement !== next.arrangement;
      if (arranged) {
        clearTimeout(visiting);
        holds = null;
      }
      if (!arranged && holds === null && gesture.kind !== "drag") {
        anchor();
      }
      // A new arrangement that moves no node, as Free seeded from the current places,
      // keeps the camera.
      const rearranged =
        arranged &&
        [...targets].some(([id, target]) => {
          const at = drawn.get(id);
          return at !== undefined && Math.hypot(at.x - target.x, at.y - target.y) > 1;
        });
      place(holds !== "opening");
      if (holds === "opening") {
        const next = afresh();
        if (!Camera.isNear(camera, next)) {
          look(next);
        }
      } else if (rearranged || (holds === "all" && !isFitted())) {
        fit();
      } else if (holds !== null && holds !== "all") {
        const { frame } = holds;
        const box = drawn.get(frame);
        if (
          box !== undefined &&
          !Camera.isNear(goal ?? camera, Camera.fitting(box, screen(), closest, 16))
        ) {
          focus([frame]);
          holds = { frame };
        }
      }
      if (next.selected !== previous.selected) {
        if (next.selected !== null && next.selected !== asked) {
          reveal(next.selected);
        }
        asked = undefined;
      }
      follow();
      approach();
    },
    dispose() {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(approaching);
      stop();
      remember();
      for (const timer of [resting, measuring, settling, aiming, gliding, visiting]) {
        clearTimeout(timer);
      }
      for (const carry of [...Object.values(carried), ...carries.values()]) {
        carry?.drop();
      }
      resize.disconnect();
      listening.abort();
    },
  };
}
