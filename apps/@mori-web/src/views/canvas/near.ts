/**
 * Which cards of the Canvas view hold their live output.
 *
 * A table or a frame costs hundreds of elements, so a card far from the camera shows a
 * phrase about its result instead, at the size the output will take. The cards that
 * hold an output follow the camera once it rests.
 *
 * @module
 */
import { Context } from "effect";
import { around, overlaps } from "./camera.ts";
import type { Box } from "./camera.ts";

/** Whether every card holds its output at once, as a render that captures them needs. */
export const Whole = Context.Reference<boolean>("web/canvas/Near/Whole", {
  defaultValue: () => false,
});

/** What {@link next} decides from. */
export interface Looking {
  /** The cards whose output costs enough to wait, by id. */
  readonly places: ReadonlyMap<string, Box>;
  /** The part of the canvas on screen. */
  readonly view: Box;
  /** The cards that hold their output now. */
  readonly near: ReadonlySet<string>;
  /** The selected card, which keeps its output and what someone did in it. */
  readonly selected: string | null;
}

/** How many cards on screen may hold an output before all of them show summaries. */
export const most = 24;

/** How many outputs load around the screen, and how many stay once they loaded. */
const ahead = 12;
const kept = 48;

const distance = (a: Box, b: Box) =>
  Math.hypot(
    a.x + a.width / 2 - b.x - b.width / 2,
    a.y + a.height / 2 - b.y - b.height / 2,
  );

/** How many cards with an output worth waiting for are on screen. */
export const onScreen = ({ places, view }: Pick<Looking, "places" | "view">) => {
  let count = 0;
  for (const box of places.values()) {
    count += overlaps(box, view) ? 1 : 0;
  }
  return count;
};

/**
 * The cards to give their output next, closest to the middle of the screen first: those
 * on screen, then those within half a screen of it.
 */
export function wanted({ places, view, near }: Looking): ReadonlyArray<string> {
  const beyond = around(view, 0.5);
  const waiting = [...places].flatMap(([id, box]) =>
    near.has(id) || !overlaps(box, beyond)
      ? []
      : [{ id, shown: overlaps(box, view), distance: distance(box, view) }],
  );
  const order = (a: (typeof waiting)[number], b: (typeof waiting)[number]) =>
    a.distance - b.distance;
  const shown = waiting.filter((card) => card.shown).toSorted(order);
  const beside = waiting.filter((card) => !card.shown).toSorted(order);
  const held = [...places].filter(
    ([id, box]) => near.has(id) && overlaps(box, beyond),
  ).length;
  return [...shown, ...beside.slice(0, Math.max(0, ahead - held - shown.length))].map(
    (card) => card.id,
  );
}

/** The cards that give up their output, farthest first, when too many hold one. */
export function dropped({
  places,
  view,
  near,
  selected,
}: Looking): ReadonlyArray<string> {
  return near.size <= kept
    ? []
    : [...near]
        .flatMap((id) => {
          const box = places.get(id);
          return box === undefined || id === selected || overlaps(box, view)
            ? []
            : [{ id, distance: distance(box, view) }];
        })
        .toSorted((a, b) => b.distance - a.distance)
        .slice(0, near.size - kept)
        .map((card) => card.id);
}
