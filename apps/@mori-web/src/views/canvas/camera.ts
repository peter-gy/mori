/**
 * Where the Canvas view's camera looks, as pure functions of boxes and sizes.
 *
 * The camera maps a point on the canvas to the screen as `point * zoom + offset`. The
 * functions here find the camera that fits a box, that lets a reader read a card, and
 * that a canvas opens with, inside the room the view's controls leave free.
 *
 * @module
 */

/** The screen offset of the canvas origin, and the zoom. */
export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** A point, on the canvas or on the screen. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A box in canvas units, or in screen pixels. */
export interface Box extends Point {
  readonly width: number;
  readonly height: number;
}

/** The viewport's size, and the part of it that no control covers. */
export interface Screen {
  readonly width: number;
  readonly height: number;
  readonly room: Box;
}

/** The closest the camera zooms. */
export const maxZoom = 3;

/** The farthest the camera zooms out, unless fitting every card needs more. */
const minZoom = 0.1;

/** Below this zoom, even the canvas's largest text is a smudge. */
const farthest = 0.02;

/** A pane this narrow or this low shows one card at a time, as on a phone. */
export const isCompact = (size: { readonly width: number; readonly height: number }) =>
  size.width <= 560 || size.height <= 420;

export const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), high);

/** The box around `boxes`, or null when there are none. */
export function bounds(boxes: Iterable<Box>): Box | null {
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
}

/** Whether two boxes share any area. */
export const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

/** `box` with `by` times its size added on each side. */
export const around = (box: Box, by: number): Box => ({
  x: box.x - box.width * by,
  y: box.y - box.height * by,
  width: box.width * (1 + by * 2),
  height: box.height * (1 + by * 2),
});

/** Whether `inner` lies within `outer`. */
export const contains = (outer: Box, inner: Box) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/** The canvas point under a point of the viewport. */
export const toCanvas = (camera: Camera, at: Point): Point => ({
  x: (at.x - camera.x) / camera.zoom,
  y: (at.y - camera.y) / camera.zoom,
});

/** The part of the canvas the viewport shows. */
export const seen = (camera: Camera, screen: Omit<Screen, "room">): Box => ({
  ...toCanvas(camera, { x: 0, y: 0 }),
  width: screen.width / camera.zoom,
  height: screen.height / camera.zoom,
});

/** Whether two cameras look at the same place, give or take what a finger moves. */
export const isNear = (a: Camera, b: Camera) =>
  Math.abs(a.zoom / b.zoom - 1) < 0.05 && Math.hypot(a.x - b.x, a.y - b.y) < 24;

/** The camera at `zoom` that keeps the canvas point `anchor` under the point `at`. */
export const holding = (anchor: Point, at: Point, zoom: number): Camera => ({
  zoom,
  x: at.x - anchor.x * zoom,
  y: at.y - anchor.y * zoom,
});

/** The point in the middle of a box. */
export const middle = (box: Box): Point => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});

/** The camera that shows all of `box` in the middle of the room, no closer than `most`. */
export function fitting(box: Box, { room }: Screen, most = 1, margin = 8): Camera {
  const zoom = clamp(
    Math.min(
      (room.width - margin * 2) / Math.max(1, box.width),
      (room.height - margin * 2) / Math.max(1, box.height),
      most,
    ),
    farthest,
    maxZoom,
  );
  return holding(middle(box), middle(room), zoom);
}

/**
 * The camera a person reads `box` with: as wide as the room allows, up to its natural
 * size, from its top when it is taller than the room.
 */
export function reading(box: Box, { room }: Screen): Camera {
  const zoom = clamp(room.width / Math.max(1, box.width), farthest, 1);
  const center = middle(box);
  return box.height * zoom > room.height
    ? holding(
        { x: center.x, y: box.y },
        { x: room.x + room.width / 2, y: room.y },
        zoom,
      )
    : holding(center, middle(room), zoom);
}

/**
 * The card a canvas opens on: the selected one, or the first that has something to show,
 * or the first. A canvas that opened on `before` stays there while cells run, unless that
 * card is still empty.
 */
export function openingOn<
  Card extends { readonly id: string; readonly empty: boolean },
>(
  cards: ReadonlyArray<Card>,
  selected: string | null,
  before: string | null,
): Card | undefined {
  const of = (id: string | null) => cards.find((card) => card.id === id);
  const stays = of(before);
  return (
    of(selected) ??
    (stays?.empty === false ? stays : undefined) ??
    cards.find((card) => !card.empty) ??
    cards[0]
  );
}

/**
 * The camera a canvas opens with: every card when their text can be read, and
 * otherwise `first`, the card a reader starts with.
 */
export function opening(all: Box, first: Box | undefined, screen: Screen): Camera {
  const whole = fitting(all, screen);
  return first === undefined || whole.zoom >= (isCompact(screen) ? 0.5 : 0.25)
    ? whole
    : reading(first, screen);
}

/** How far out the camera zooms on cards that take `all`. */
export const least = (all: Box | null, screen: Screen) =>
  all === null ? minZoom : Math.min(minZoom, fitting(all, screen).zoom);
