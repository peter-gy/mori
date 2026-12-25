import { describe, expect, it } from "@effect/vitest";
import type { Box, Edge, Layout, Node } from "../src/views/graph/layout.ts";
import {
  column,
  connect,
  graphLayout,
  grid,
  layered,
} from "../src/views/graph/layout.ts";
import { forecast } from "./notebooks.ts";

const node = (id: string, width = 120, height = 40, lane?: number): Node =>
  lane === undefined ? { id, width, height } : { id, width, height, lane };
const edge = (from: string, to: string): Edge => ({ from, to, names: [from] });

const box = (layout: Pick<Layout, "boxes">, id: string): Box => {
  const found = layout.boxes.get(id);
  if (found === undefined) {
    throw new Error(`${id} was not placed`);
  }
  return found;
};

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

const expectNoOverlap = (layout: Pick<Layout, "boxes">) => {
  const boxes = [...layout.boxes.values()];
  for (const [at, a] of boxes.entries()) {
    for (const b of boxes.slice(at + 1)) {
      expect(overlaps(a, b), `${a.id} overlaps ${b.id}`).toBe(false);
    }
  }
};

/** Points along an SVG path made of M, L and C commands. */
function sample(d: string) {
  const numbers = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const commands = d.match(/[MLC]/g) ?? [];
  const points: Array<{ x: number; y: number }> = [];
  const steps = Array.from({ length: 21 }, (_, at) => at / 20);
  let at = 0;
  let x = 0;
  let y = 0;
  for (const command of commands) {
    if (command === "M") {
      [x = 0, y = 0] = numbers.slice(at, at + 2);
      at += 2;
      points.push({ x, y });
    } else if (command === "L") {
      const [nx = 0, ny = 0] = numbers.slice(at, at + 2);
      at += 2;
      points.push(...steps.map((t) => ({ x: x + (nx - x) * t, y: y + (ny - y) * t })));
      x = nx;
      y = ny;
    } else {
      const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, nx = 0, ny = 0] = numbers.slice(
        at,
        at + 6,
      );
      at += 6;
      points.push(
        ...steps.map((t) => {
          const u = 1 - t;
          return {
            x: u ** 3 * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * nx,
            y: u ** 3 * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * ny,
          };
        }),
      );
      x = nx;
      y = ny;
    }
  }
  return points;
}

const inside = (point: { x: number; y: number }, box: Box) =>
  point.x > box.x + 1 &&
  point.x < box.x + box.width - 1 &&
  point.y > box.y + 1 &&
  point.y < box.y + box.height - 1;

/** A graph of 24 cells in document order, each reading up to three earlier ones. */
const notebook = () => {
  let seed = 11;
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const nodes = Array.from({ length: 24 }, (_, at) =>
    node(`c${at}`, 200 + Math.round(random() * 300), 40 + Math.round(random() * 300)),
  );
  const edges = nodes
    .slice(1)
    .flatMap((_, at) =>
      Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
        edge(`c${Math.floor(random() * (at + 1))}`, `c${at + 1}`),
      ),
    );
  return { nodes, edges };
};

describe("layered", () => {
  it("places each cell below the cells it reads", () => {
    const drawn = layered(
      [node("rate"), node("growth"), node("forecast"), node("summary")],
      [
        edge("rate", "forecast"),
        edge("growth", "forecast"),
        edge("forecast", "summary"),
      ],
    );

    for (const { from, to } of [
      { from: "rate", to: "forecast" },
      { from: "growth", to: "forecast" },
      { from: "forecast", to: "summary" },
    ]) {
      expect(box(drawn, from).y + box(drawn, from).height).toBeLessThan(
        box(drawn, to).y,
      );
    }
    expect(box(drawn, "rate").layer).toBe(0);
    expect(box(drawn, "summary").layer).toBe(2);
  });

  it("lays layers out from left to right across", () => {
    const drawn = layered(
      [node("rate"), node("forecast"), node("summary")],
      [edge("rate", "forecast"), edge("forecast", "summary")],
      { direction: "right", layerGap: 50 },
    );

    expect(box(drawn, "rate").x + 120 + 50).toBe(box(drawn, "forecast").x);
    expect(box(drawn, "forecast").x + 120 + 50).toBe(box(drawn, "summary").x);
  });

  it("starts each layer after the tallest node above it", () => {
    const drawn = layered(
      [node("table", 600, 400), node("value", 120, 40), node("chart", 500, 300)],
      [edge("table", "chart"), edge("value", "chart")],
      { layerGap: 60 },
    );

    expect(box(drawn, "chart").y).toBe(box(drawn, "table").y + 400 + 60);
    expect(box(drawn, "value").y).toBe(box(drawn, "table").y);
  });

  it("keeps nodes of any size apart in both directions", () => {
    const { nodes, edges } = notebook();

    expectNoOverlap(layered(nodes, edges));
    expectNoOverlap(layered(nodes, edges, { direction: "right" }));
  });

  it("orders a layer so that edges don't cross", () => {
    // In document order the readers come in the opposite order to what they read.
    const drawn = layered(
      [node("a"), node("b"), node("reads-b"), node("reads-a")],
      [edge("a", "reads-a"), edge("b", "reads-b")],
    );

    expect(box(drawn, "a").x < box(drawn, "b").x).toBe(
      box(drawn, "reads-a").x < box(drawn, "reads-b").x,
    );
  });

  it("routes an edge that skips layers around the nodes between", () => {
    const nodes = [
      node("source"),
      node("step1", 400),
      node("step2", 400),
      node("step3", 400),
      node("sink"),
    ];
    const drawn = layered(nodes, [
      edge("source", "step1"),
      edge("step1", "step2"),
      edge("step2", "step3"),
      edge("step3", "sink"),
      edge("source", "sink"),
    ]);
    const skip = drawn.routes.find(
      (route) => route.from === "source" && route.to === "sink",
    );

    expect(skip).toBeDefined();
    for (const point of sample(skip?.d ?? "")) {
      for (const id of ["step1", "step2", "step3"]) {
        expect(inside(point, box(drawn, id)), `passes through ${id}`).toBe(false);
      }
    }
  });

  it("draws every edge clear of the nodes it doesn't connect", () => {
    const { nodes, edges } = notebook();
    const drawn = layered(nodes, edges);

    for (const route of drawn.routes) {
      const others = [...drawn.boxes.values()].filter(
        (other) => other.id !== route.from && other.id !== route.to,
      );
      for (const point of sample(route.d)) {
        const hit = others.find((other) => inside(point, other));
        expect(hit?.id, `${route.from} → ${route.to}`).toBeUndefined();
      }
    }
  });

  it("draws the edge that closes a cycle back against the layers", () => {
    const drawn = layered(
      [node("a"), node("b"), node("c")],
      [edge("a", "b"), edge("b", "a"), edge("b", "c")],
    );

    expect(drawn.routes.map((route) => [route.from, route.to, route.back])).toEqual([
      ["a", "b", false],
      ["b", "a", true],
      ["b", "c", false],
    ]);
    expect(box(drawn, "a").y).toBeLessThan(box(drawn, "b").y);
    // The closing edge ends at the top layer's node.
    const back = drawn.routes[1];
    const end = sample(back?.d ?? "").at(-1);
    expect(end?.y).toBe(box(drawn, "a").y + box(drawn, "a").height);
  });

  it("keeps a note beside the cell it introduces", () => {
    const drawn = layered(
      [node("rate"), node("note", 200, 80), node("forecast"), node("summary")],
      [edge("rate", "forecast"), edge("forecast", "summary")],
      { gap: 30 },
    );

    expect(box(drawn, "note").layer).toBe(box(drawn, "forecast").layer);
    expect(box(drawn, "note").x + 200 + 30).toBe(box(drawn, "forecast").x);
  });

  it("puts an input in the layer just above the cell that reads it", () => {
    const drawn = layered(
      [node("a"), node("b"), node("c"), node("threshold"), node("d")],
      [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("threshold", "d")],
    );

    expect(box(drawn, "threshold").layer).toBe(box(drawn, "d").layer - 1);
  });

  it("places separate computations side by side", () => {
    const drawn = layered(
      [node("a1"), node("a2"), node("b1"), node("b2")],
      [edge("a1", "a2"), edge("b1", "b2")],
    );

    expectNoOverlap(drawn);
    expect(box(drawn, "a1").layer).toBe(0);
    expect(box(drawn, "b1").layer).toBe(0);
    expect(box(drawn, "a2").layer).toBe(1);
  });

  it("keeps each node inside its lane", () => {
    const drawn = layered(
      [node("sql1", 120, 40, 0), node("py1", 120, 40, 1), node("sql2", 300, 40, 0)],
      [edge("sql1", "py1"), edge("py1", "sql2")],
      { lanes: 2 },
    );

    for (const [id, lane] of [
      ["sql1", 0],
      ["py1", 1],
      ["sql2", 0],
    ] as const) {
      const band = drawn.lanes[lane];
      const placed = box(drawn, id);
      expect(band).toBeDefined();
      expect(placed.x).toBeGreaterThanOrEqual(band?.x ?? Infinity);
      expect(placed.x + placed.width).toBeLessThanOrEqual(
        (band?.x ?? 0) + (band?.width ?? 0),
      );
    }
  });

  it("wraps a layer with more nodes than fit side by side", () => {
    const roots = ["a", "b", "c", "d", "e"].map((id) => node(id));
    const drawn = layered(
      [...roots, node("sum")],
      roots.map(({ id }) => edge(id, "sum")),
      {
        perLayer: 2,
      },
    );
    const rows = Map.groupBy(drawn.boxes.values(), (placed) => placed.y);

    expect(Math.max(...[...rows.values()].map((row) => row.length))).toBe(2);
    expect(box(drawn, "sum").y).toBeGreaterThan(
      Math.max(...roots.map(({ id }) => box(drawn, id).y)),
    );
  });

  it("labels an edge with the names it carries, away from other labels", () => {
    const drawn = layered(
      [node("a"), node("b"), node("c")],
      [
        { from: "a", to: "c", names: ["rate"] },
        { from: "b", to: "c", names: ["growth"] },
      ],
    );
    const [first, second] = drawn.routes;

    expect(first?.label).not.toBeNull();
    expect(second?.label).not.toBeNull();
    expect(first?.label).not.toEqual(second?.label);
  });
});

describe("column", () => {
  it("fits a phone's width with rows a finger can hit, each below what it reads", () => {
    const { nodes, edges } = notebook();
    const drawn = column(nodes, edges, 380);

    expect(drawn.width).toBe(380);
    expectNoOverlap(drawn);
    for (const placed of drawn.boxes.values()) {
      expect(placed.x).toBeGreaterThanOrEqual(0);
      expect(placed.x + placed.width).toBeLessThanOrEqual(380);
      expect(placed.width).toBeGreaterThan(200);
      expect(placed.height).toBeGreaterThanOrEqual(44);
    }
    for (const { from, to } of edges) {
      expect(box(drawn, from).y).toBeLessThan(box(drawn, to).y);
    }
  });

  it("runs every edge in the gutter, clear of the nodes between its ends", () => {
    const { nodes, edges } = notebook();
    const drawn = column(nodes, edges, 380);

    for (const route of drawn.routes) {
      const points = [...route.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(
        ([, x, y]) => ({ x: Number(x), y: Number(y) }),
      );
      for (const point of points) {
        expect(point.x).toBeGreaterThanOrEqual(0);
        for (const placed of drawn.boxes.values()) {
          expect(inside(point, placed), `${route.from} → ${route.to}`).toBe(false);
        }
      }
    }
  });

  it("keeps document order where the edges allow it", () => {
    const drawn = column(
      [node("total"), node("note"), node("a"), node("b")],
      [edge("a", "total"), edge("b", "total")],
      380,
    );
    const order = [...drawn.boxes.values()]
      .toSorted((one, other) => one.y - other.y)
      .map((placed) => placed.id);

    expect(order).toEqual(["note", "a", "b", "total"]);
  });

  it("places every node of a cycle", () => {
    const drawn = column(
      [node("a"), node("b"), node("c")],
      [edge("a", "b"), edge("b", "a"), edge("b", "c")],
      380,
    );

    expect(drawn.boxes.size).toBe(3);
    expect(drawn.routes.map((route) => route.back)).toEqual([false, true, false]);
  });
});

describe("graphLayout", () => {
  it("fits a narrow pane at full size, and any other when it shrinks to 80%", () => {
    const { cells, edges } = forecast(["current", "current", "current"]);

    for (const width of [320, 390, 560]) {
      expect(graphLayout(cells, edges, width).width).toBeLessThanOrEqual(width);
    }
    for (const width of [561, 820, 1440]) {
      expect(graphLayout(cells, edges, width).width * 0.8).toBeLessThanOrEqual(width);
    }
  });
});

describe("grid", () => {
  it("lays cells out in reading order", () => {
    const drawn = grid(
      [node("a"), node("b", 200), node("c"), node("d", 120, 90), node("e")],
      { columns: 2, gap: 10 },
    );

    expect(box(drawn, "a")).toMatchObject({ x: 0, y: 0 });
    expect(box(drawn, "b")).toMatchObject({ x: 130, y: 0 });
    expect(box(drawn, "c")).toMatchObject({ x: 0, y: 50 });
    expect(box(drawn, "d")).toMatchObject({ x: 130, y: 50 });
    expect(box(drawn, "e")).toMatchObject({ x: 0, y: 150 });
  });
});

describe("connect", () => {
  it("joins the sides of two boxes that face each other", () => {
    const boxes = new Map([
      ["a", { x: 0, y: 0, width: 100, height: 40 }],
      ["below", { x: 0, y: 200, width: 100, height: 40 }],
      ["beside", { x: 400, y: 0, width: 100, height: 40 }],
    ]);
    const [down, across] = connect(boxes, [edge("a", "below"), edge("a", "beside")]);

    expect(down?.d.startsWith("M50 40 ")).toBe(true);
    expect(down?.d.endsWith(" 50 200")).toBe(true);
    expect(across?.d.startsWith("M100 20 ")).toBe(true);
    expect(across?.d.endsWith(" 400 20")).toBe(true);
  });
});
