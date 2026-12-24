/** Patches and frame places, over every canvas and patch of a few nodes. */
import { describe, expect, it } from "vite-plus/test";
import * as Canvas from "../src/config/canvas.ts";

const at = (x: number): Canvas.Position => ({ x, y: 0 });
const frame = (id: string, title = id): Canvas.Frame => ({ id, title, layout: "n" });

const canvas = (input: Partial<Canvas.Canvas>): Canvas.Canvas => ({
  ...Canvas.empty,
  ...input,
});

/** Every choice of one value per list. */
const choices = <A>(
  lists: ReadonlyArray<ReadonlyArray<A>>,
): ReadonlyArray<ReadonlyArray<A>> =>
  lists.reduce<ReadonlyArray<ReadonlyArray<A>>>(
    (found, list) => found.flatMap((chosen) => list.map((item) => [...chosen, item])),
    [[]],
  );

/** One patch with the fields of several that set different ones. */
const joined = (parts: ReadonlyArray<Canvas.Patch>): Canvas.Patch =>
  parts.reduce((earlier, later) => Object.assign(earlier, later), {});

/** A canvas as text that ignores the order its places were set in. */
const read = ({ positions, frames, arrangement }: Canvas.Canvas) =>
  JSON.stringify([
    Object.entries(positions).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    frames,
    arrangement,
  ]);

describe("canvas patches", () => {
  it("gives a frame that comes back the place its patch names, and no earlier one", () => {
    const before = canvas({ positions: { "frame:f": at(1) }, frames: [frame("f")] });
    const again: Canvas.Patch = { remove_frames: ["f"], frames: [frame("f")] };

    expect(Canvas.apply(before, again).positions).toEqual({});
    expect(
      Canvas.apply(before, { ...again, positions: { "frame:f": at(2) } }).positions,
    ).toEqual({ "frame:f": at(2) });
    expect(
      Canvas.apply(
        before,
        Canvas.merge({ remove_frames: ["f"] }, { frames: [frame("f")] }),
      ).positions,
    ).toEqual({});
  });

  it("merges two patches into one that does what both do", () => {
    const canvases = choices<Canvas.Patch>([
      [
        {},
        { positions: { "frame:f": at(1) } },
        { positions: { "frame:f": at(1), n: at(1) } },
      ],
      [{}, { frames: [frame("f")] }, { frames: [frame("g"), frame("f")] }],
    ]).map((parts) => Canvas.apply(Canvas.empty, joined(parts)));
    const patches = choices<Canvas.Patch>([
      [
        {},
        { positions: { "frame:f": at(2) } },
        { positions: { "frame:f": null, n: at(3) } },
        { positions: { n: null } },
      ],
      [
        {},
        { frames: [frame("f", "second")] },
        { frames: [frame("g", "third"), frame("f", "third")] },
      ],
      [{}, { remove_frames: ["f"] }, { remove_frames: ["f", "g"] }],
      [{}, { arrangement: "free" }],
    ]).map(joined);
    const differ = canvases.flatMap((before) =>
      patches.flatMap((earlier) =>
        patches.flatMap((later) => {
          const merged = Canvas.apply(before, Canvas.merge(earlier, later));
          const both = Canvas.apply(Canvas.apply(before, earlier), later);
          return read(merged) === read(both) ? [] : [{ before, earlier, later }];
        }),
      ),
    );

    expect(differ.slice(0, 1)).toEqual([]);
  });
});

describe("frame places", () => {
  it("never puts a frame without a place on another frame", () => {
    const ids = ["a", "b", "c"];
    const cells = new Map([["n", { x: 0, y: 0, width: 100, height: 40 }]]);
    const places: ReadonlyArray<Canvas.Place | undefined> = [
      undefined,
      { below: "cells" },
      { right_of: "n" },
      ...ids.flatMap((id) => [{ below: `frame:${id}` }, { right_of: `frame:${id}` }]),
    ];
    const overlaps = choices([places, places, places]).flatMap((chosen) => {
      const positions = Object.fromEntries(
        chosen.flatMap((place, index) =>
          place === undefined ? [] : [[`frame:${ids[index]}`, place]],
        ),
      );
      const boxes = Canvas.placeFrames({
        cells,
        frames: ids.map((id, index) => ({ id, width: 100 + index * 50, height: 60 })),
        positions,
        free: false,
      });

      expect(boxes.size).toBe(3);
      return ids.flatMap((id, index) =>
        chosen[index] === undefined
          ? ids.flatMap((other) => {
              const [a, b] = [boxes.get(id), boxes.get(other)];

              return other !== id &&
                a !== undefined &&
                b !== undefined &&
                a.x < b.x + b.width &&
                b.x < a.x + a.width &&
                a.y < b.y + b.height &&
                b.y < a.y + a.height
                ? [{ positions, boxes: Object.fromEntries(boxes) }]
                : [];
            })
          : [],
      );
    });

    expect(overlaps.slice(0, 1)).toEqual([]);
  });
});
