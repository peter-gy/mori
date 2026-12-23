/**
 * The Canvas view's stage: the camera, the gestures, and where every node is drawn.
 *
 * The view renders the nodes, edges, toolbar and minimap as elements and names their
 * target places. The stage owns the geometry. It moves the one layer that holds
 * every node with a single transform, so panning and zooming never lay out or
 * repaint the outputs. It glides nodes to new places, draws edges between where the
 * nodes are, and hides nodes far outside the viewport. Pointer, wheel, pinch and key
 * input change the camera without a render, and the stage reports only facts the
 * view keeps: measured node sizes, moved nodes, the selection, a request to open a
 * cell, and the camera once it settles.
 *
 * The camera maps a point on the canvas to the screen as `point * zoom + offset`.
 *
 * @module
 */
import { route } from "../graph/layout.ts";

/** Where a node should be drawn, in canvas units. */
export interface Place {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** An edge as the view arranged it, with its path for when nodes rest at their places. */
interface Link {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly d: string;
  readonly tip: string;
  readonly label: { readonly x: number; readonly y: number } | null;
}

/** The camera: the screen offset of the canvas origin and the zoom. */
interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** What the view tells the stage on every render. */
export interface Scene {
  readonly places: ReadonlyArray<Place>;
  readonly links: ReadonlyArray<Link>;
  /** Whether nodes stay where they are dropped, with edges drawn straight between them. */
  readonly free: boolean;
  /** Whether nodes can be moved. A drag that starts on a node pans otherwise. */
  readonly movable: boolean;
  /** Names the arrangement. A new one glides the nodes and frames the result. */
  readonly arrangement: string;
  readonly selected: string | null;
  /** Whether every node's size is measured, so the places are final. */
  readonly ready: boolean;
  /** Where the camera looked when it last rested: the canvas point at the centre and the zoom. */
  readonly camera: View | null;
  /**
   * Cells to frame once, as Zoom to selection does, named by the request that asked.
   * The stage reports `Framed` with the request's key once the camera rests.
   */
  readonly framed: {
    readonly key: string;
    readonly cells: ReadonlyArray<string>;
  } | null;
}

/** What the stage reports. */
export type Report =
  | {
      readonly _tag: "Measured";
      readonly sizes: ReadonlyArray<{ id: string; width: number; height: number }>;
    }
  | {
      readonly _tag: "Moved";
      readonly positions: ReadonlyArray<{ id: string; x: number; y: number }>;
    }
  | { readonly _tag: "Picked"; readonly ids: ReadonlyArray<string> }
  | { readonly _tag: "Selected"; readonly cell: string | null }
  | { readonly _tag: "Opened"; readonly cell: string }
  | { readonly _tag: "Settled"; readonly camera: View }
  /** The camera rests, painted, after following the framing request `key`. */
  | { readonly _tag: "Framed"; readonly key: string };

/** What the camera looks at: the canvas point at the viewport's centre, and the zoom. */
interface View {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** The closest and farthest the camera zooms. */
const minZoom = 0.1;
const maxZoom = 3;

/** Below this zoom, nodes show a summary instead of their live output. */
const farZoom = 0.12;

const glide = 380;
const reach = 4;
const snapDistance = 7;

interface Drawn {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Gesture =
  | { readonly kind: "idle" }
  | {
      readonly kind: "pressed";
      readonly pointer: number;
      readonly touch: boolean;
      readonly x: number;
      readonly y: number;
      readonly node: string | null;
      readonly cell: string | null;
      readonly shift: boolean;
    }
  | {
      readonly kind: "pan";
      readonly pointer: number;
      x: number;
      y: number;
      readonly samples: Array<{ x: number; y: number; time: number }>;
    }
  | {
      readonly kind: "drag";
      readonly pointer: number;
      readonly x: number;
      readonly y: number;
      readonly origins: ReadonlyMap<string, { x: number; y: number }>;
      moved: boolean;
    }
  | {
      readonly kind: "marquee";
      readonly pointer: number;
      readonly x: number;
      readonly y: number;
      readonly base: ReadonlySet<string>;
    }
  | {
      readonly kind: "pinch";
      readonly distance: number;
      readonly zoom: number;
      readonly anchor: { x: number; y: number };
    };

const ease = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), high);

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

/** Whether a press belongs to a node's live output, as a table's scroll or sort does. */
const live = (target: EventTarget | null) =>
  isElement(target) &&
  (target.closest("[data-live] .canvas-node-output") !== null ||
    target.closest("button, a, input, select, textarea, summary, [contenteditable]") !==
      null);

type Box = { x: number; y: number; width: number; height: number };

/** The box around `boxes`, or null when there are none. */
const bounds = (boxes: Iterable<Box>) => {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const box of boxes) {
    left = Math.min(left, box.x);
    top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  }
  return left === Infinity
    ? null
    : { x: left, y: top, width: right - left, height: bottom - top };
};

/** The direction an arrow key points. */
const arrowOf = (key: string) =>
  key === "ArrowUp"
    ? "up"
    : key === "ArrowDown"
      ? "down"
      : key === "ArrowLeft"
        ? "left"
        : key === "ArrowRight"
          ? "right"
          : undefined;

/** Whether a key event comes from a field or a node's live output, which keep their keys. */
const typing = (target: EventTarget | null) =>
  isElement(target) &&
  (target.closest("input, textarea, select, [contenteditable], [role='textbox']") !==
    null ||
    target.closest("[data-live] .canvas-node-output") !== null);

/** Starts the stage on the view's root element and returns its controls. */
export function stage(root: HTMLElement, report: (report: Report) => void) {
  const viewport = root.querySelector<HTMLElement>("[data-canvas-viewport]");
  const layer = root.querySelector<HTMLElement>("[data-canvas-layer]");
  if (viewport === null || layer === null) {
    throw new Error("The canvas has no viewport or layer");
  }
  const find = <E extends Element>(selector: string) => root.querySelector<E>(selector);
  const motion = globalThis.matchMedia("(prefers-reduced-motion: reduce)");

  let scene: Scene = {
    places: [],
    links: [],
    free: false,
    movable: false,
    arrangement: "",
    selected: null,
    ready: false,
    camera: null,
    framed: null,
  };
  let camera: Camera = { x: 0, y: 0, zoom: 1 };
  let width = viewport.clientWidth;
  let height = viewport.clientHeight;
  let revealed = false;
  let gesture: Gesture = { kind: "idle" };
  let space = false;
  let frame = 0;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let rest: ReturnType<typeof setTimeout> | undefined;
  let measure: ReturnType<typeof setTimeout> | undefined;
  let cameraMotion: number | null = null;
  let gliding: {
    readonly from: ReadonlyMap<string, { x: number; y: number }>;
    readonly start: number;
  } | null = null;
  /** The selection this stage last asked for, so its own choice doesn't move the camera. */
  let asked: string | null | undefined;
  /** The framing request the camera last followed. */
  let framedKey: string | null = null;
  /** The framing request to report once the camera's motion ends. */
  let resting: string | null = null;
  const picked = new Set<string>();
  const drawn = new Map<string, Drawn>();
  const targets = new Map<string, Place>();
  const elements = new Map<string, HTMLElement>();
  const sizes = new Map<string, { width: number; height: number }>();
  const touches = new Map<number, { x: number; y: number }>();
  const paths = new Map<Element, string>();

  // Geometry --------------------------------------------------------------------

  const toCanvas = (x: number, y: number) => ({
    x: (x - camera.x) / camera.zoom,
    y: (y - camera.y) / camera.zoom,
  });
  const local = (event: { clientX: number; clientY: number }) => {
    const box = viewport.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const visible = () => {
    const corner = toCanvas(0, 0);
    return {
      x: corner.x,
      y: corner.y,
      width: width / camera.zoom,
      height: height / camera.zoom,
    };
  };
  const framing = (
    box: { x: number; y: number; width: number; height: number },
    margin = 48,
    most = 1,
  ): Camera => {
    const zoom = clamp(
      Math.min(
        (width - margin * 2) / Math.max(1, box.width),
        (height - margin * 2) / Math.max(1, box.height),
        most,
      ),
      minZoom,
      maxZoom,
    );
    return {
      zoom,
      x: width / 2 - (box.x + box.width / 2) * zoom,
      y: height / 2 - (box.y + box.height / 2) * zoom,
    };
  };

  // Drawing ---------------------------------------------------------------------

  const element = (id: string) => elements.get(id);
  const scan = () => {
    elements.clear();
    for (const node of layer.querySelectorAll<HTMLElement>("[data-node]")) {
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
      }
    }
    for (const [id, node] of elements) {
      if (!drawn.has(id)) {
        const target = targets.get(id);
        if (target !== undefined) {
          drawn.set(id, {
            x: target.x,
            y: target.y,
            width: target.width,
            height: target.height,
          });
          if (revealed && !motion.matches) {
            node.animate([{ opacity: 0 }, { opacity: 1 }], {
              duration: 240,
              easing: "ease-out",
            });
          }
          // A new frame is brought into view once its tiles have their size.
          if (revealed && framed(id)) {
            setTimeout(() => focus([id]), 260);
          }
        }
      }
      position(id);
      node.toggleAttribute("data-picked", picked.has(id));
    }
    links();
  };
  const position = (id: string) => {
    const node = element(id);
    const at = drawn.get(id);
    if (node === undefined) {
      return;
    }
    if (at === undefined) {
      node.removeAttribute("data-placed");
      return;
    }
    node.style.transform = `translate(${at.x}px, ${at.y}px)`;
    node.setAttribute("data-placed", "");
  };
  const set = (target: Element | null, name: string, value: string) => {
    if (target !== null && paths.get(target) !== `${name}=${value}`) {
      paths.set(target, `${name}=${value}`);
      target.setAttribute(name, value);
    }
  };
  /** Draws each edge on its arranged path, or straight between nodes that are moving. */
  const links = (
    straight = gliding !== null || gesture.kind === "drag" || scene.free,
  ) => {
    for (const link of scene.links) {
      const group = find(`[data-edge="${CSS.escape(link.key)}"]`);
      const label = find(`[data-edge-label="${CSS.escape(link.key)}"]`);
      const from = drawn.get(link.from);
      const to = drawn.get(link.to);
      if (group === null || from === undefined || to === undefined) {
        continue;
      }
      const drawnPath = straight ? route(from, to) : null;
      set(group.querySelector("[data-line]"), "d", drawnPath?.d ?? link.d);
      set(group.querySelector("[data-tip]"), "d", drawnPath?.tip ?? link.tip);
      const spot = drawnPath === null ? link.label : drawnPath.middle;
      if (label !== null) {
        set(label, "transform", spot === null ? "" : `translate(${spot.x} ${spot.y})`);
        label.toggleAttribute("data-hidden", spot === null);
      }
    }
  };
  const cull = () => {
    const view = visible();
    const margin = Math.max(view.width, view.height) * 0.5;
    for (const [id, node] of elements) {
      const at = drawn.get(id);
      const out =
        at !== undefined &&
        (at.x > view.x + view.width + margin ||
          at.x + at.width < view.x - margin ||
          at.y > view.y + view.height + margin ||
          at.y + at.height < view.y - margin);
      if (node.hasAttribute("data-culled") !== out) {
        node.toggleAttribute("data-culled", out);
      }
    }
  };
  const minimap = () => {
    const canvas = find<HTMLCanvasElement>("[data-canvas-minimap]");
    if (canvas === null || canvas.clientWidth === 0) {
      return;
    }
    const ratio = globalThis.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
    }
    const context = canvas.getContext("2d");
    const view = visible();
    const world = bounds([...drawn.values(), view]);
    if (context === null || world === null) {
      return;
    }
    const scale = Math.min((w - 8) / world.width, (h - 8) / world.height);
    const ox = (w - world.width * scale) / 2 - world.x * scale;
    const oy = (h - world.height * scale) / 2 - world.y * scale;
    canvas.dataset.scale = String(scale);
    canvas.dataset.ox = String(ox);
    canvas.dataset.oy = String(oy);
    const style = getComputedStyle(canvas);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, w, h);
    for (const [id, at] of drawn) {
      const status = element(id)?.dataset.status ?? "current";
      context.fillStyle = style.getPropertyValue(`--minimap-${status}`) || "#ccc";
      context.fillRect(
        ox + at.x * scale,
        oy + at.y * scale,
        Math.max(1.5, at.width * scale),
        Math.max(1.5, at.height * scale),
      );
      if (id === scene.selected) {
        context.strokeStyle = style.getPropertyValue("--minimap-selected");
        context.lineWidth = 1.5;
        context.strokeRect(
          ox + at.x * scale - 1,
          oy + at.y * scale - 1,
          at.width * scale + 2,
          at.height * scale + 2,
        );
      }
    }
    context.strokeStyle = style.getPropertyValue("--minimap-view");
    context.lineWidth = 1;
    context.strokeRect(
      Math.round(ox + view.x * scale) + 0.5,
      Math.round(oy + view.y * scale) + 0.5,
      Math.round(view.width * scale),
      Math.round(view.height * scale),
    );
  };
  const paint = () => {
    frame = 0;
    layer.style.transform = `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.zoom})`;
    let spacing = 24 * camera.zoom;
    while (spacing < 14) {
      spacing *= 2;
    }
    viewport.style.backgroundSize = `${spacing}px ${spacing}px`;
    viewport.style.backgroundPosition = `${camera.x}px ${camera.y}px`;
    const level = camera.zoom < farZoom ? "far" : "near";
    if (root.dataset.zoom !== level) {
      root.dataset.zoom = level;
    }
    const label = find("[data-zoom-label]");
    const percent = `${Math.round(camera.zoom * 100)}%`;
    if (label !== null && label.textContent !== percent) {
      label.textContent = percent;
    }
    cull();
    minimap();
  };
  const redraw = () => {
    if (frame === 0) {
      frame = requestAnimationFrame(paint);
    }
  };
  /** Marks the camera as moving, so the layer composites, and reports where it rests. */
  const moved = () => {
    if (!root.hasAttribute("data-moving")) {
      root.setAttribute("data-moving", "");
    }
    clearTimeout(rest);
    clearTimeout(settle);
    rest = setTimeout(() => {
      root.removeAttribute("data-moving");
      root.style.setProperty("--canvas-zoom", String(camera.zoom));
    }, 160);
    settle = setTimeout(() => {
      const center = toCanvas(width / 2, height / 2);
      report({
        _tag: "Settled",
        camera: { x: Math.round(center.x), y: Math.round(center.y), zoom: camera.zoom },
      });
    }, 500);
    redraw();
  };
  const look = (next: Camera) => {
    camera = {
      x: next.x,
      y: next.y,
      zoom: clamp(next.zoom, minZoom, maxZoom),
    };
    moved();
  };
  const zoomAt = (zoom: number, at: { x: number; y: number }) => {
    const next = clamp(zoom, minZoom, maxZoom);
    const point = toCanvas(at.x, at.y);
    look({ zoom: next, x: at.x - point.x * next, y: at.y - point.y * next });
  };
  /**
   * Paints where the camera rests and reports the framing request it followed, so a
   * reader of the viewport sees the framed cells even when frames are slow.
   */
  const rested = () => {
    if (resting !== null) {
      const key = resting;
      resting = null;
      cancelAnimationFrame(frame);
      paint();
      report({ _tag: "Framed", key });
    }
  };
  /** Moves the camera to `next`, through the zoom levels between at an even pace. */
  const fly = (next: Camera, duration = 420) => {
    if (cameraMotion !== null) {
      cancelAnimationFrame(cameraMotion);
      cameraMotion = null;
    }
    if (motion.matches || width === 0) {
      look(next);
      rested();
      return;
    }
    const from = camera;
    const center = (c: Camera) => ({
      x: (width / 2 - c.x) / c.zoom,
      y: (height / 2 - c.y) / c.zoom,
    });
    const a = center(from);
    const b = center(next);
    const start = performance.now();
    const step = (now: number) => {
      const t = easeInOut(Math.min(1, (now - start) / duration));
      const zoom = from.zoom * (next.zoom / from.zoom) ** t;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      look({ zoom, x: width / 2 - x * zoom, y: height / 2 - y * zoom });
      cameraMotion = t < 1 ? requestAnimationFrame(step) : null;
      if (cameraMotion === null) {
        rested();
      }
    };
    cameraMotion = requestAnimationFrame(step);
  };
  const stop = () => {
    if (cameraMotion !== null) {
      cancelAnimationFrame(cameraMotion);
      cameraMotion = null;
    }
    rested();
  };
  const fit = (animate = true) => {
    const box = bounds(targets.values());
    if (box !== null && width > 0) {
      const next = framing(box, 56, 1);
      if (animate) {
        fly(next);
      } else {
        look(next);
      }
    }
  };
  /** Flies to the drawn nodes of `ids`, and returns whether any is drawn. */
  const focus = (ids: Iterable<string>) => {
    const box = bounds(
      [...ids].flatMap((id) => {
        const at = drawn.get(id);
        return at === undefined ? [] : [at];
      }),
    );
    if (box !== null) {
      fly(framing(box, 64, 1.25));
    }
    return box !== null;
  };
  /**
   * Frames the cells of a framing request the camera has not followed yet, and reports
   * it once the camera rests, at once when none of its cells is drawn.
   */
  const follow = () => {
    const framed = scene.framed;
    if (framed !== null && framed.key !== framedKey) {
      framedKey = framed.key;
      resting = framed.key;
      if (!focus(framed.cells)) {
        rested();
      }
    }
  };
  /** Brings a node into view, centring it when any part of it is outside. */
  const reveal = (id: string) => {
    const at = targets.get(id) ?? drawn.get(id);
    if (at === undefined || width === 0) {
      return;
    }
    const view = visible();
    const inside =
      at.x >= view.x &&
      at.y >= view.y &&
      at.x + at.width <= view.x + view.width &&
      at.y + at.height <= view.y + view.height;
    if (inside) {
      return;
    }
    const zoom = Math.max(
      camera.zoom,
      Math.min(0.85, (width - 96) / at.width, (height - 96) / at.height),
    );
    const top = at.height * zoom > height - 64;
    fly({
      zoom,
      x: width / 2 - (at.x + at.width / 2) * zoom,
      y: top ? 40 - at.y * zoom : height / 2 - (at.y + at.height / 2) * zoom,
    });
  };

  // Placement -------------------------------------------------------------------

  const glideStep = (now: number) => {
    if (gliding === null) {
      return;
    }
    const t = ease(Math.min(1, (now - gliding.start) / glide));
    for (const [id, target] of targets) {
      const from = gliding.from.get(id);
      const at = drawn.get(id);
      if (from === undefined || at === undefined) {
        continue;
      }
      at.x = from.x + (target.x - from.x) * t;
      at.y = from.y + (target.y - from.y) * t;
      position(id);
    }
    if (t >= 1) {
      gliding = null;
      root.removeAttribute("data-gliding");
    }
    links();
    redraw();
    if (gliding !== null) {
      requestAnimationFrame(glideStep);
    }
  };
  const place = (animate: boolean) => {
    const from = new Map<string, { x: number; y: number }>();
    let changed = false;
    for (const [id, target] of targets) {
      const at = drawn.get(id);
      if (at === undefined) {
        drawn.set(id, {
          x: target.x,
          y: target.y,
          width: target.width,
          height: target.height,
        });
        position(id);
        continue;
      }
      at.width = sizes.get(id)?.width ?? target.width;
      at.height = sizes.get(id)?.height ?? target.height;
      if (Math.abs(at.x - target.x) > 0.5 || Math.abs(at.y - target.y) > 0.5) {
        changed = true;
      }
      from.set(id, { x: at.x, y: at.y });
    }
    if (changed && animate && !motion.matches && gesture.kind !== "drag") {
      const begin = gliding === null;
      gliding = { from, start: performance.now() };
      root.setAttribute("data-gliding", "");
      if (begin) {
        requestAnimationFrame(glideStep);
      }
      return;
    }
    if (gesture.kind !== "drag") {
      for (const [id, target] of targets) {
        const at = drawn.get(id);
        if (at !== undefined) {
          at.x = target.x;
          at.y = target.y;
          position(id);
        }
      }
    }
    links();
    redraw();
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
    const same = next.size === picked.size && [...next].every((id) => picked.has(id));
    picked.clear();
    for (const id of next) {
      picked.add(id);
    }
    for (const [id, node] of elements) {
      node.toggleAttribute("data-picked", picked.has(id));
    }
    if (!same) {
      report({ _tag: "Picked", ids: [...picked] });
    }
  };

  const guides = (
    lines: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>,
  ) => {
    const svg = find<SVGSVGElement>("[data-canvas-guides]");
    if (svg === null) {
      return;
    }
    svg.replaceChildren(
      ...lines.map((line) => {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "line");
        path.setAttribute("x1", String(line.x1));
        path.setAttribute("y1", String(line.y1));
        path.setAttribute("x2", String(line.x2));
        path.setAttribute("y2", String(line.y2));
        return path;
      }),
    );
  };
  /**
   * Snaps the moving nodes' box to the edges and centres of the nodes around it, and
   * returns the shift with the guides it lines up on.
   */
  const snap = (
    moving: ReadonlySet<string>,
    box: { x: number; y: number; width: number; height: number },
  ) => {
    const threshold = snapDistance / camera.zoom;
    const view = visible();
    const others = [...drawn].filter(
      ([id, at]) =>
        !moving.has(id) &&
        at.x < view.x + view.width &&
        at.x + at.width > view.x &&
        at.y < view.y + view.height &&
        at.y + at.height > view.y,
    );
    const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const axis = (
      ours: ReadonlyArray<number>,
      theirs: (at: Drawn) => ReadonlyArray<number>,
    ) => {
      let best: { shift: number; value: number } | null = null;
      for (const [, at] of others) {
        for (const value of theirs(at)) {
          for (const own of ours) {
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
    const x = axis([box.x, box.x + box.width / 2, box.x + box.width], (at) => [
      at.x,
      at.x + at.width / 2,
      at.x + at.width,
    ]);
    const y = axis([box.y, box.y + box.height / 2, box.y + box.height], (at) => [
      at.y,
      at.y + at.height / 2,
      at.y + at.height,
    ]);
    const dx = x?.shift ?? 0;
    const dy = y?.shift ?? 0;
    if (x !== null) {
      const matching = others.filter(([, at]) =>
        [at.x, at.x + at.width / 2, at.x + at.width].some(
          (v) => Math.abs(v - x.value) < 0.5,
        ),
      );
      const top = Math.min(box.y + dy, ...matching.map(([, at]) => at.y));
      const bottom = Math.max(
        box.y + dy + box.height,
        ...matching.map(([, at]) => at.y + at.height),
      );
      lines.push({ x1: x.value, y1: top - 16, x2: x.value, y2: bottom + 16 });
    }
    if (y !== null) {
      const matching = others.filter(([, at]) =>
        [at.y, at.y + at.height / 2, at.y + at.height].some(
          (v) => Math.abs(v - y.value) < 0.5,
        ),
      );
      const left = Math.min(box.x + dx, ...matching.map(([, at]) => at.x));
      const right = Math.max(
        box.x + dx + box.width,
        ...matching.map(([, at]) => at.x + at.width),
      );
      lines.push({ x1: left - 16, y1: y.value, x2: right + 16, y2: y.value });
    }
    return { dx, dy, lines };
  };

  const marquee = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const box = find<HTMLElement>("[data-canvas-marquee]");
    if (box === null) {
      return;
    }
    const left = Math.min(from.x, to.x);
    const top = Math.min(from.y, to.y);
    box.style.transform = `translate(${left}px, ${top}px)`;
    box.style.width = `${Math.abs(to.x - from.x)}px`;
    box.style.height = `${Math.abs(to.y - from.y)}px`;
    box.toggleAttribute("data-active", true);
  };

  const onPointerDown = (event: PointerEvent) => {
    if (isElement(event.target) && event.target.closest("[data-canvas-minimap]")) {
      return;
    }
    stop();
    const at = local(event);
    if (event.pointerType === "touch") {
      touches.set(event.pointerId, at);
      if (touches.size === 2) {
        if (gesture.kind === "drag") {
          guides([]);
          for (const id of gesture.origins.keys()) {
            element(id)?.removeAttribute("data-dragging");
          }
        }
        root.removeAttribute("data-gesture");
        const [a, b] = [...touches.values()];
        if (a !== undefined && b !== undefined) {
          const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          gesture = {
            kind: "pinch",
            distance: Math.hypot(a.x - b.x, a.y - b.y),
            zoom: camera.zoom,
            anchor: toCanvas(middle.x, middle.y),
          };
        }
        return;
      }
    }
    if (live(event.target) && event.button !== 1 && !space) {
      return;
    }
    if (event.button === 1 || (event.button === 0 && space)) {
      event.preventDefault();
      gesture = {
        kind: "pan",
        pointer: event.pointerId,
        x: at.x,
        y: at.y,
        samples: [],
      };
      root.setAttribute("data-gesture", "pan");
      viewport.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button !== 0) {
      return;
    }
    gesture = {
      kind: "pressed",
      pointer: event.pointerId,
      touch: event.pointerType === "touch",
      x: at.x,
      y: at.y,
      node: nodeAt(event.target),
      cell: cellAt(event.target),
      shift: event.shiftKey,
    };
    viewport.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent) => {
    const at = local(event);
    if (event.pointerType === "touch" && touches.has(event.pointerId)) {
      touches.set(event.pointerId, at);
    }
    if (gesture.kind === "pinch") {
      const [a, b] = [...touches.values()];
      if (a === undefined || b === undefined) {
        return;
      }
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoom = clamp(
        gesture.zoom *
          (Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, gesture.distance)),
        minZoom,
        maxZoom,
      );
      look({
        zoom,
        x: middle.x - gesture.anchor.x * zoom,
        y: middle.y - gesture.anchor.y * zoom,
      });
      return;
    }
    if (
      gesture.kind === "idle" ||
      ("pointer" in gesture && gesture.pointer !== event.pointerId)
    ) {
      return;
    }
    if (gesture.kind === "pressed") {
      if (
        Math.hypot(at.x - gesture.x, at.y - gesture.y) < (gesture.touch ? 8 : reach)
      ) {
        return;
      }
      const node = gesture.node;
      if (node === null || !scene.movable || (gesture.touch && !scene.free)) {
        if (gesture.shift && !gesture.touch) {
          gesture = {
            kind: "marquee",
            pointer: gesture.pointer,
            x: gesture.x,
            y: gesture.y,
            base: new Set(picked),
          };
          root.setAttribute("data-gesture", "marquee");
        } else {
          gesture = {
            kind: "pan",
            pointer: gesture.pointer,
            x: gesture.x,
            y: gesture.y,
            samples: [],
          };
          root.setAttribute("data-gesture", "pan");
        }
      } else {
        const moving = picked.has(node) ? [...picked] : [node];
        if (!picked.has(node)) {
          pick([node]);
        }
        const origins = new Map(
          moving.flatMap((id) => {
            const box = drawn.get(id);
            return box === undefined ? [] : [[id, { x: box.x, y: box.y }] as const];
          }),
        );
        gesture = {
          kind: "drag",
          pointer: gesture.pointer,
          x: gesture.x,
          y: gesture.y,
          origins,
          moved: false,
        };
        root.setAttribute("data-gesture", "drag");
        gliding = null;
        for (const id of origins.keys()) {
          element(id)?.setAttribute("data-dragging", "");
        }
      }
    }
    if (gesture.kind === "pan") {
      look({
        ...camera,
        x: camera.x + at.x - gesture.x,
        y: camera.y + at.y - gesture.y,
      });
      gesture.x = at.x;
      gesture.y = at.y;
      gesture.samples.push({ x: at.x, y: at.y, time: event.timeStamp });
      if (gesture.samples.length > 6) {
        gesture.samples.shift();
      }
      return;
    }
    if (gesture.kind === "drag") {
      gesture.moved = true;
      const dx = (at.x - gesture.x) / camera.zoom;
      const dy = (at.y - gesture.y) / camera.zoom;
      const moving = new Set(gesture.origins.keys());
      const box = bounds(
        [...gesture.origins].flatMap(([id, origin]) => {
          const size = drawn.get(id);
          return size === undefined
            ? []
            : [
                {
                  x: origin.x + dx,
                  y: origin.y + dy,
                  width: size.width,
                  height: size.height,
                },
              ];
        }),
      );
      const snapped =
        box === null || event.altKey ? { dx: 0, dy: 0, lines: [] } : snap(moving, box);
      for (const [id, origin] of gesture.origins) {
        const box = drawn.get(id);
        if (box !== undefined) {
          box.x = Math.round(origin.x + dx + snapped.dx);
          box.y = Math.round(origin.y + dy + snapped.dy);
          position(id);
        }
      }
      guides(snapped.lines);
      links(true);
      redraw();
      return;
    }
    if (gesture.kind === "marquee") {
      marquee({ x: gesture.x, y: gesture.y }, at);
      const a = toCanvas(gesture.x, gesture.y);
      const b = toCanvas(at.x, at.y);
      const area = {
        left: Math.min(a.x, b.x),
        right: Math.max(a.x, b.x),
        top: Math.min(a.y, b.y),
        bottom: Math.max(a.y, b.y),
      };
      const hits = [...drawn].flatMap(([id, box]) =>
        box.x < area.right &&
        box.x + box.width > area.left &&
        box.y < area.bottom &&
        box.y + box.height > area.top
          ? [id]
          : [],
      );
      pick([...gesture.base, ...hits]);
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    touches.delete(event.pointerId);
    if (gesture.kind === "pinch") {
      if (touches.size < 2) {
        gesture = { kind: "idle" };
      }
      return;
    }
    if (gesture.kind === "idle" || gesture.pointer !== event.pointerId) {
      return;
    }
    const ended = gesture;
    gesture = { kind: "idle" };
    root.removeAttribute("data-gesture");
    if (viewport.hasPointerCapture(event.pointerId)) {
      viewport.releasePointerCapture(event.pointerId);
    }
    if (ended.kind === "pressed") {
      if (event.type === "pointercancel") {
        return;
      }
      const node = ended.node;
      if (node === null) {
        pick([]);
        ask(null);
        viewport.focus({ preventScroll: true });
      } else if (ended.cell !== null && ended.cell !== node && !ended.shift) {
        // A tile in a frame selects its cell.
        pick([]);
        ask(ended.cell);
      } else if (ended.shift) {
        const next = new Set(picked);
        if (next.has(node)) {
          next.delete(node);
        } else {
          next.add(node);
        }
        pick(next);
      } else {
        pick([]);
        ask(node);
        element(node)?.focus({ preventScroll: true });
      }
      return;
    }
    if (ended.kind === "pan") {
      // A cancelled pointer leaves the camera where it is, without inertia.
      if (event.type === "pointercancel") {
        return;
      }
      const first = ended.samples[0];
      const last = ended.samples.at(-1);
      if (
        first !== undefined &&
        last !== undefined &&
        last.time > first.time &&
        event.timeStamp - last.time < 60 &&
        !motion.matches
      ) {
        let vx = (last.x - first.x) / (last.time - first.time);
        let vy = (last.y - first.y) / (last.time - first.time);
        if (Math.hypot(vx, vy) > 0.25) {
          let time = performance.now();
          const coast = (now: number) => {
            const dt = now - time;
            time = now;
            const decay = Math.exp(-dt / 240);
            look({ ...camera, x: camera.x + vx * dt, y: camera.y + vy * dt });
            vx *= decay;
            vy *= decay;
            cameraMotion =
              Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(coast) : null;
          };
          cameraMotion = requestAnimationFrame(coast);
        }
      }
      return;
    }
    if (ended.kind === "drag") {
      guides([]);
      for (const id of ended.origins.keys()) {
        element(id)?.removeAttribute("data-dragging");
      }
      if (!ended.moved) {
        return;
      }
      // The browser cancels a pointer it takes over, as for a scroll or a system
      // gesture. The drag then commits nothing and its cells go back to where it found
      // them, as they do when the canvas stopped taking changes meanwhile.
      if (event.type === "pointercancel" || !scene.movable) {
        for (const [id, origin] of ended.origins) {
          const box = drawn.get(id);
          if (box !== undefined) {
            box.x = origin.x;
            box.y = origin.y;
            position(id);
          }
        }
        links(true);
        redraw();
        return;
      }
      const ids = scene.free ? [...ended.origins.keys()] : [...drawn.keys()];
      for (const id of ended.origins.keys()) {
        const box = drawn.get(id);
        const target = targets.get(id);
        if (box !== undefined && target !== undefined) {
          targets.set(id, { ...target, x: box.x, y: box.y });
        }
      }
      report({
        _tag: "Moved",
        positions: ids.flatMap((id) => {
          const box = drawn.get(id);
          return box === undefined
            ? []
            : [{ id, x: Math.round(box.x), y: Math.round(box.y) }];
        }),
      });
      return;
    }
    if (ended.kind === "marquee") {
      find("[data-canvas-marquee]")?.removeAttribute("data-active");
      const only = picked.size === 1 ? [...picked][0] : undefined;
      if (only !== undefined) {
        ask(only);
      }
    }
  };

  const onWheel = (event: WheelEvent) => {
    if (isElement(event.target) && event.target.closest("[data-canvas-chrome]")) {
      return;
    }
    const zooming = event.ctrlKey || event.metaKey;
    // A node's live output scrolls itself while it can.
    if (!zooming && isElement(event.target)) {
      for (
        let node: Element | null = event.target;
        node !== null && node !== viewport;
        node = node.parentElement
      ) {
        if (node.closest("[data-live] .canvas-node-output") === null) {
          break;
        }
        const scrolls =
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
        if (scrolls && /(auto|scroll)/.test(getComputedStyle(node).overflow)) {
          return;
        }
      }
    }
    event.preventDefault();
    stop();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
    if (zooming) {
      const delta = clamp(event.deltaY * unit, -60, 60);
      zoomAt(camera.zoom * Math.exp(-delta * 0.0085), local(event));
      return;
    }
    const dx = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
    const dy = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY;
    look({ ...camera, x: camera.x - dx * unit, y: camera.y - dy * unit });
  };

  let gestureZoom = 1;
  const onGestureStart = (event: Event) => {
    event.preventDefault();
    gestureZoom = camera.zoom;
  };
  const onGestureChange = (event: Event) => {
    event.preventDefault();
    const scale = (event as Event & { scale?: number }).scale ?? 1;
    const point = event as Event & { clientX?: number; clientY?: number };
    zoomAt(
      gestureZoom * scale,
      local({ clientX: point.clientX ?? 0, clientY: point.clientY ?? 0 }),
    );
  };

  /** The nearest node from `id` toward `direction`, preferring the cells it is linked to. */
  const toward = (id: string, direction: "up" | "down" | "left" | "right") => {
    const from = drawn.get(id);
    if (from === undefined) {
      return undefined;
    }
    const [ux, uy] =
      direction === "up"
        ? [0, -1]
        : direction === "down"
          ? [0, 1]
          : direction === "left"
            ? [-1, 0]
            : [1, 0];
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
      const across = Math.abs(dx * uy - dy * ux);
      const score =
        along + across * 1.6 - (linked.has(other) ? Math.min(along, 400) * 0.6 : 0);
      if (best === undefined || score < best.score) {
        best = { id: other, score };
      }
    }
    return best?.id;
  };
  const nearestToCenter = () => {
    const center = toCanvas(width / 2, height / 2);
    let best: { id: string; distance: number } | undefined;
    for (const [id, box] of drawn) {
      if (framed(id)) {
        continue;
      }
      const distance = Math.hypot(
        box.x + box.width / 2 - center.x,
        box.y + box.height / 2 - center.y,
      );
      if (best === undefined || distance < best.distance) {
        best = { id, distance };
      }
    }
    return best?.id;
  };
  const nudge = (dx: number, dy: number) => {
    if (!scene.movable) {
      return;
    }
    const ids =
      picked.size > 0 ? [...picked] : scene.selected === null ? [] : [scene.selected];
    const positions = ids.flatMap((id) => {
      const box = drawn.get(id);
      if (box === undefined) {
        return [];
      }
      box.x += dx;
      box.y += dy;
      position(id);
      return [{ id, x: box.x, y: box.y }];
    });
    if (positions.length > 0) {
      links(true);
      redraw();
      report({
        _tag: "Moved",
        positions: scene.free
          ? positions
          : [...drawn].map(([id, box]) => ({ id, x: box.x, y: box.y })),
      });
    }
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
    const center = { x: width / 2, y: height / 2 };
    const direction = arrowOf(key);
    if (direction !== undefined && inside) {
      event.preventDefault();
      if (event.shiftKey) {
        const step = event.altKey ? 1 : 12;
        nudge(
          direction === "left" ? -step : direction === "right" ? step : 0,
          direction === "up" ? -step : direction === "down" ? step : 0,
        );
        return;
      }
      const current =
        scene.selected !== null && drawn.has(scene.selected)
          ? scene.selected
          : undefined;
      const next =
        current === undefined ? nearestToCenter() : toward(current, direction);
      if (next !== undefined) {
        pick([]);
        ask(next);
        reveal(next);
        element(next)?.focus({ preventScroll: true });
      }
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
    if (event.shiftKey && event.code === "Digit1") {
      event.preventDefault();
      fit();
    } else if (event.shiftKey && event.code === "Digit2") {
      event.preventDefault();
      focus(
        picked.size > 0
          ? picked
          : scene.selected === null
            ? targets.keys()
            : [scene.selected],
      );
    } else if (event.shiftKey && event.code === "Digit0") {
      event.preventDefault();
      zoomTo(1);
    } else if (key === "+" || key === "=") {
      event.preventDefault();
      zoomTo(camera.zoom * 1.25, center);
    } else if (key === "-" || key === "_") {
      event.preventDefault();
      zoomTo(camera.zoom / 1.25, center);
    }
  };
  const zoomTo = (zoom: number, at = { x: width / 2, y: height / 2 }) => {
    const next = clamp(zoom, minZoom, maxZoom);
    const point = toCanvas(at.x, at.y);
    fly({ zoom: next, x: at.x - point.x * next, y: at.y - point.y * next }, 220);
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === " ") {
      space = false;
      root.removeAttribute("data-space");
    }
  };
  const onBlur = () => {
    space = false;
    root.removeAttribute("data-space");
  };
  const onClick = (event: MouseEvent) => {
    const control = isElement(event.target)
      ? event.target.closest("[data-camera]")
      : null;
    switch (control?.getAttribute("data-camera")) {
      case "in":
        zoomTo(camera.zoom * 1.25);
        break;
      case "out":
        zoomTo(camera.zoom / 1.25);
        break;
      case "reset":
        zoomTo(1);
        break;
      case "fit":
        fit();
        break;
      case "selection":
        focus(
          picked.size > 0
            ? picked
            : scene.selected === null
              ? targets.keys()
              : [scene.selected],
        );
        break;
      default:
    }
  };
  const onDoubleClick = (event: MouseEvent) => {
    const node = cellAt(event.target);
    if (node !== null && !live(event.target)) {
      report({ _tag: "Opened", cell: node });
    }
  };
  const onMinimap = (event: PointerEvent) => {
    const canvas = minimapElement;
    if (canvas === null || (event.type === "pointermove" && event.buttons === 0)) {
      return;
    }
    event.preventDefault();
    const box = canvas.getBoundingClientRect();
    const scale = Number(canvas.dataset.scale ?? "0");
    if (scale === 0) {
      return;
    }
    const x = (event.clientX - box.left - Number(canvas.dataset.ox)) / scale;
    const y = (event.clientY - box.top - Number(canvas.dataset.oy)) / scale;
    const next = {
      ...camera,
      x: width / 2 - x * camera.zoom,
      y: height / 2 - y * camera.zoom,
    };
    if (event.type === "pointerdown") {
      canvas.setPointerCapture(event.pointerId);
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
    cancelAnimationFrame(frame);
    paint();
  };

  const resize = new ResizeObserver((entries) => {
    let changed = false;
    for (const entry of entries) {
      const target = entry.target;
      if (target === viewport) {
        const next = entry.contentRect;
        const was = { width, height };
        width = next.width;
        height = next.height;
        if (was.width > 0 && revealed) {
          look({
            ...camera,
            x: camera.x + (width - was.width) / 2,
            y: camera.y + (height - was.height) / 2,
          });
        }
        start();
        continue;
      }
      if (!isHtml(target) || target.dataset.node === undefined) {
        continue;
      }
      const box = entry.borderBoxSize[0];
      const size = {
        width: Math.round(box?.inlineSize ?? target.offsetWidth),
        height: Math.round(box?.blockSize ?? target.offsetHeight),
      };
      const known = sizes.get(target.dataset.node);
      if (
        known === undefined ||
        known.width !== size.width ||
        known.height !== size.height
      ) {
        sizes.set(target.dataset.node, size);
        const at = drawn.get(target.dataset.node);
        if (at !== undefined) {
          at.width = size.width;
          at.height = size.height;
        }
        changed = true;
      }
    }
    if (changed) {
      clearTimeout(measure);
      measure = setTimeout(() => {
        report({
          _tag: "Measured",
          sizes: [...sizes].map(([id, size]) => ({ id, ...size })),
        });
      }, 50);
      links();
      redraw();
    }
  });
  const mutations = new MutationObserver(scan);

  /** Shows the canvas once its places are final, from the saved camera or framed. */
  const start = () => {
    if (revealed || !scene.ready || width === 0 || targets.size === 0) {
      return;
    }
    revealed = true;
    place(false);
    const saved = scene.camera;
    if (saved === null) {
      fit(false);
    } else {
      look({
        zoom: saved.zoom,
        x: width / 2 - saved.x * saved.zoom,
        y: height / 2 - saved.y * saved.zoom,
      });
      // A saved view that shows none of the nodes, as after the notebook changed
      // elsewhere, frames them instead.
      const view = visible();
      const shows = [...targets.values()].some(
        (box) =>
          box.x < view.x + view.width &&
          box.x + box.width > view.x &&
          box.y < view.y + view.height &&
          box.y + box.height > view.y,
      );
      if (!shows) {
        fit(false);
      }
    }
    paint();
    root.style.setProperty("--canvas-zoom", String(camera.zoom));
    root.setAttribute("data-ready", "");
    if (scene.selected !== null) {
      reveal(scene.selected);
    }
    follow();
  };

  viewport.addEventListener("pointerdown", onPointerDown);
  viewport.addEventListener("pointermove", onPointerMove);
  viewport.addEventListener("pointerup", onPointerUp);
  viewport.addEventListener("pointercancel", onPointerUp);
  viewport.addEventListener("wheel", onWheel, { passive: false });
  viewport.addEventListener("gesturestart", onGestureStart);
  viewport.addEventListener("gesturechange", onGestureChange);
  viewport.addEventListener("dblclick", onDoubleClick);
  viewport.addEventListener("scroll", onScroll);
  root.addEventListener("keydown", onKeyDown);
  root.addEventListener("keyup", onKeyUp);
  root.addEventListener("click", onClick);
  globalThis.addEventListener("blur", onBlur);
  const minimapElement = find<HTMLCanvasElement>("[data-canvas-minimap]");
  minimapElement?.addEventListener("pointerdown", onMinimap);
  minimapElement?.addEventListener("pointermove", onMinimap);
  resize.observe(viewport);
  mutations.observe(layer, { childList: true });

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
      if (!revealed) {
        for (const [id, target] of targets) {
          drawn.set(id, {
            x: target.x,
            y: target.y,
            width: sizes.get(id)?.width ?? target.width,
            height: sizes.get(id)?.height ?? target.height,
          });
          position(id);
        }
        start();
        return;
      }
      // A new arrangement that moves no node, as Free seeded from the current
      // places, keeps the camera.
      const rearranged =
        previous.arrangement !== next.arrangement &&
        [...targets].some(([id, target]) => {
          const at = drawn.get(id);
          return at !== undefined && Math.hypot(at.x - target.x, at.y - target.y) > 1;
        });
      place(true);
      if (rearranged) {
        fit();
      }
      if (next.selected !== previous.selected) {
        if (next.selected !== null && next.selected !== asked) {
          reveal(next.selected);
        }
        asked = undefined;
        redraw();
      }
      follow();
    },
    dispose() {
      cancelAnimationFrame(frame);
      stop();
      clearTimeout(settle);
      clearTimeout(rest);
      clearTimeout(measure);
      gliding = null;
      resize.disconnect();
      mutations.disconnect();
      viewport.removeEventListener("pointerdown", onPointerDown);
      viewport.removeEventListener("pointermove", onPointerMove);
      viewport.removeEventListener("pointerup", onPointerUp);
      viewport.removeEventListener("pointercancel", onPointerUp);
      viewport.removeEventListener("wheel", onWheel);
      viewport.removeEventListener("gesturestart", onGestureStart);
      viewport.removeEventListener("gesturechange", onGestureChange);
      viewport.removeEventListener("dblclick", onDoubleClick);
      viewport.removeEventListener("scroll", onScroll);
      root.removeEventListener("keydown", onKeyDown);
      root.removeEventListener("keyup", onKeyUp);
      root.removeEventListener("click", onClick);
      globalThis.removeEventListener("blur", onBlur);
      minimapElement?.removeEventListener("pointerdown", onMinimap);
      minimapElement?.removeEventListener("pointermove", onMinimap);
    },
  };
}
