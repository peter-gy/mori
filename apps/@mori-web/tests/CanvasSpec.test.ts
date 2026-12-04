import { describe, expect, it } from "@effect/vitest";
import { arrange } from "../src/views/canvas/arrange.ts";
import * as Spec from "../src/views/canvas/spec.ts";
import { forecast } from "./notebooks.ts";

const snapshot = forecast(["current", "current", "current"]);
const sizes = new Map([
  ["growth", { width: 260, height: 80 }],
  ["forecast", { width: 400, height: 120 }],
  ["summary", { width: 400, height: 120 }],
  ["frame:overview", { width: 900, height: 300 }],
  ["frame:inputs", { width: 300, height: 200 }],
]);

describe("canvas spec", () => {
  it("reads nested rows, columns, grids and sized tiles", () => {
    const parsed = Spec.parse(
      JSON.stringify({
        frames: [
          {
            title: "Overview",
            layout: {
              row: [
                { cell: "forecast", width: 640 },
                { column: ["summary", "growth"] },
              ],
            },
          },
          { title: "Inputs", layout: { grid: ["growth"], columns: 2 } },
        ],
      }),
    );

    expect("frames" in parsed).toBe(true);
    if ("frames" in parsed) {
      expect(parsed.frames.map((frame) => frame.id)).toEqual(["overview", "inputs"]);
      expect(Spec.cells(parsed.frames[0]?.layout ?? "")).toEqual([
        "forecast",
        "summary",
        "growth",
      ]);
    }
  });

  it("explains text that is not a spec", () => {
    expect(Spec.parse("{ frames: [] }")).toMatchObject({
      problem: expect.stringMatching(/^Not JSON/),
    });
    expect(Spec.parse('{ "frames": [{ "title": "No layout" }] }')).toMatchObject({
      problem: expect.stringContaining('"row", "column" or "grid"'),
    });
    expect(
      Spec.parse(
        '{ "frames": [{ "title": "Wide", "layout": { "grid": [], "columns": 40 } }] }',
      ),
    ).toHaveProperty("problem");
  });

  it("gives each frame without an id one of its own from its title", () => {
    const frame = { title: "Same", layout: "growth" };
    const parsed = Spec.parse(
      JSON.stringify({ frames: [frame, frame, { ...frame, id: "same-3" }] }),
    );
    expect("frames" in parsed && parsed.frames.map((entry) => entry.id)).toEqual([
      "same",
      "same-2",
      "same-3",
    ]);
  });

  it("refuses two frames that name the same id", () => {
    const frame = { id: "one", title: "One", layout: "growth" };
    expect(Spec.parse(JSON.stringify({ frames: [frame, frame] }))).toHaveProperty(
      "problem",
    );
  });

  it("frames picked cells as a row, or a grid three wide once there are more", () => {
    expect(Spec.frameOf("few", "Few", ["a", "b"]).layout).toEqual({ row: ["a", "b"] });
    expect(Spec.frameOf("many", "Many", ["a", "b", "c", "d"]).layout).toEqual({
      grid: ["a", "b", "c", "d"],
      columns: 3,
    });
  });
});

describe("frames on the canvas", () => {
  const frames: ReadonlyArray<Spec.Frame> = [
    { id: "overview", title: "Overview", layout: { row: ["forecast", "summary"] } },
    { id: "inputs", title: "Inputs", layout: "growth" },
  ];

  it("stacks frames in a column to the right of every cell", () => {
    const { places } = arrange(snapshot, "down", sizes, new Map(), frames);
    const cells = ["growth", "forecast", "summary"].map((id) => places.get(id));
    const right = Math.max(...cells.map((box) => (box?.x ?? 0) + (box?.width ?? 0)));
    const overview = places.get("frame:overview");
    const inputs = places.get("frame:inputs");

    expect(overview?.x).toBeGreaterThan(right);
    expect(inputs?.x).toBe(overview?.x);
    expect(inputs?.y).toBeGreaterThan((overview?.y ?? 0) + 300);
  });

  it("puts a frame at its point in Free, and beside the cells otherwise", () => {
    const dragged = { "frame:inputs": { x: 10, y: 900 } };

    expect(
      arrange(snapshot, "free", sizes, new Map(), frames, dragged).places.get(
        "frame:inputs",
      ),
    ).toMatchObject({ x: 10, y: 900 });
    expect(
      arrange(snapshot, "down", sizes, new Map(), frames, dragged).places.get(
        "frame:inputs",
      ),
    ).not.toMatchObject({ x: 10, y: 900 });
  });

  it("keeps a relative place in every arrangement", () => {
    const positions = {
      "frame:overview": { below: "summary" },
      "frame:inputs": { right_of: "frame:overview" },
    };
    for (const arrangement of [
      "down",
      "across",
      "engines",
      "document",
      "free",
    ] as const) {
      const { places } = arrange(
        snapshot,
        arrangement,
        sizes,
        new Map(),
        frames,
        positions,
      );
      const summary = places.get("summary");
      const overview = places.get("frame:overview");
      expect(overview, arrangement).toMatchObject({
        x: summary?.x,
        y: (summary?.y ?? 0) + (summary?.height ?? 0) + 80,
      });
      expect(places.get("frame:inputs"), arrangement).toMatchObject({
        x: (overview?.x ?? 0) + 900 + 160,
        y: overview?.y,
      });
    }
  });

  it("stacks a frame without a place below the one before it, wherever that one sits", () => {
    const { places } = arrange(snapshot, "free", sizes, new Map(), frames, {
      "frame:overview": { x: 2000, y: 1500 },
    });
    expect(places.get("frame:inputs")).toMatchObject({ x: 2000, y: 1500 + 300 + 80 });
  });
});
