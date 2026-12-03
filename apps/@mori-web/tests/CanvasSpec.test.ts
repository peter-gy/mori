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

    expect("spec" in parsed).toBe(true);
    if ("spec" in parsed) {
      expect(Spec.ids(parsed.spec)).toEqual(["overview", "inputs"]);
      expect(Spec.cells(parsed.spec.frames[0]?.layout ?? "")).toEqual([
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

  it("keeps frames with the same title apart", () => {
    const frame = { title: "Same", layout: "growth" };
    expect(Spec.ids({ frames: [frame, frame, { ...frame, id: "mine" }] })).toEqual([
      "same",
      "same-2",
      "mine",
    ]);
  });

  it("frames picked cells as a row, or a grid three wide once there are more", () => {
    expect(Spec.frameOf("Few", ["a", "b"]).layout).toEqual({ row: ["a", "b"] });
    expect(Spec.frameOf("Many", ["a", "b", "c", "d"]).layout).toEqual({
      grid: ["a", "b", "c", "d"],
      columns: 3,
    });
  });
});

describe("frames on the canvas", () => {
  const spec: Spec.Spec = {
    frames: [
      { title: "Overview", layout: { row: ["forecast", "summary"] } },
      { title: "Inputs", layout: "growth" },
    ],
  };

  it("stacks frames in a column to the right of every cell", () => {
    const { places } = arrange(snapshot, "down", sizes, new Map(), spec);
    const cells = ["growth", "forecast", "summary"].map((id) => places.get(id));
    const right = Math.max(...cells.map((box) => (box?.x ?? 0) + (box?.width ?? 0)));
    const overview = places.get("frame:overview");
    const inputs = places.get("frame:inputs");

    expect(overview?.x).toBeGreaterThan(right);
    expect(inputs?.x).toBe(overview?.x);
    expect(inputs?.y).toBeGreaterThan((overview?.y ?? 0) + 300);
  });

  it("puts a frame where the spec or a drag in Free places it", () => {
    const placed: Spec.Spec = {
      frames: [
        {
          title: "Overview",
          layout: { row: ["forecast", "summary"] },
          at: { x: -500, y: 20 },
        },
        { title: "Inputs", layout: "growth" },
      ],
    };
    const dragged = new Map([["frame:inputs", { x: 10, y: 900 }]]);

    expect(
      arrange(snapshot, "across", sizes, new Map(), placed).places.get(
        "frame:overview",
      ),
    ).toMatchObject({ x: -500, y: 20 });
    expect(
      arrange(snapshot, "free", sizes, dragged, placed).places.get("frame:inputs"),
    ).toMatchObject({ x: 10, y: 900 });
    expect(
      arrange(snapshot, "down", sizes, dragged, placed).places.get("frame:inputs"),
    ).not.toMatchObject({ x: 10, y: 900 });
  });
});
