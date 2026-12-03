/**
 * Draws a notebook's dependency graph in layers: the Graph view's rows and the
 * Canvas view's arrangements share these functions.
 *
 * {@link layered} ranks every node below the nodes it reads, orders each layer so
 * edges cross less, and places nodes of any size so that edges run as straight as
 * the layer allows. An edge that spans several layers passes between the nodes in
 * them, and one that closes a cycle runs back against the flow. A node without
 * edges, such as a note, sits beside the next connected cell in document order, so
 * prose stays near the result it explains. {@link grid} lays nodes out in document
 * order, and {@link connect} draws edges between boxes placed anywhere.
 *
 * Every function is pure and measures in the caller's units: the Graph view passes
 * fixed node sizes, and the Canvas view passes the sizes it measured.
 *
 * @module
 */
import type * as Snapshot from "@mori/view/Snapshot";

/** A position in layout units. */
interface Point {
  readonly x: number;
  readonly y: number;
}

/** A node to place, in document order. */
export interface Node {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  /** The lane the node stays in, numbered from 0. Lanes need {@link Options.lanes}. */
  readonly lane?: number;
}

/** A dependency from the node that defines `names` to the node that reads them. */
export interface Edge {
  readonly from: string;
  readonly to: string;
  readonly names: ReadonlyArray<string>;
}

/** Where layers advance: rows from the top, or columns from the left. */
type Direction = "down" | "right";

/** How {@link layered} spaces what it places. */
export interface Options {
  /** Where the layers advance. Defaults to `down`. */
  readonly direction?: Direction;
  /** The space between neighbours in a layer. */
  readonly gap?: number;
  /** The space between layers. */
  readonly layerGap?: number;
  /** The space between edges that pass through a layer side by side. */
  readonly edgeGap?: number;
  /** The most nodes in one layer, which wraps onto further layers when exceeded. */
  readonly perLayer?: number;
  /** Keeps each node in its lane, side by side across the layers. */
  readonly lanes?: number;
  /** The space between lanes. */
  readonly laneGap?: number;
  /** The margin around the drawing. */
  readonly padding?: number;
}

/** A placed node. `layer` is 0 for grid and free placements. */
export interface Box {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly layer: number;
}

/** A drawn dependency. */
export interface Route {
  readonly from: string;
  readonly to: string;
  readonly names: ReadonlyArray<string>;
  /** The SVG path from the reading end of `from` to `to`. */
  readonly d: string;
  /** An open arrowhead at `to`. */
  readonly tip: string;
  /** Where the names sit along the path, or null when no spot stays clear of other labels. */
  readonly label: Point | null;
  /** Whether the edge closes a cycle and runs against the layers. */
  readonly back: boolean;
}

/** The band a lane occupies. */
export interface Lane {
  readonly lane: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A complete drawing: its boxes, its routes, its lanes, and its size. */
export interface Layout {
  readonly boxes: ReadonlyMap<string, Box>;
  readonly routes: ReadonlyArray<Route>;
  readonly lanes: ReadonlyArray<Lane>;
  readonly width: number;
  readonly height: number;
}

/** The text an edge's label shows. */
export const labelText = (names: ReadonlyArray<string>) => {
  const text = names.join(", ");
  return text.length > 28 ? `${text.slice(0, 27)}…` : text;
};

/** The size of a label in the canvas's 11 pixel monospace face, with its padding. */
const labelSize = (names: ReadonlyArray<string>) => ({
  width: labelText(names).length * 6.7 + 12,
  height: 18,
});

interface Vertex {
  readonly key: number;
  /** The node this vertex draws, or null for a point an edge passes through. */
  readonly node: Node | null;
  readonly index: number;
  rank: number;
  lane: number;
  /** Where the vertex starts in its layer before ordering. */
  seed: number;
  order: number;
  center: number;
}

/** A vertex that draws a node. */
interface Real extends Vertex {
  readonly node: Node;
}

interface Chain {
  readonly edge: Edge;
  /** The vertices the edge visits in the direction of the layers. */
  readonly path: Array<Vertex>;
  readonly back: boolean;
}

/** The item `at` counts from the end when negative, which the caller knows exists. */
const nth = <T>(items: ReadonlyArray<T>, at: number): T => {
  const item = items.at(at);
  if (item === undefined) {
    throw new RangeError(`No item at ${at}`);
  }
  return item;
};

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

/** Merges edges between the same pair and drops self-loops and edges to unknown nodes. */
function normalize(edges: ReadonlyArray<Edge>, known: ReadonlyMap<string, unknown>) {
  const merged = new Map<string, Edge>();
  for (const edge of edges) {
    if (edge.from === edge.to || !known.has(edge.from) || !known.has(edge.to)) {
      continue;
    }
    const key = JSON.stringify([edge.from, edge.to]);
    const found = merged.get(key);
    merged.set(
      key,
      found === undefined
        ? edge
        : { ...found, names: [...new Set([...found.names, ...edge.names])] },
    );
  }
  return [...merged.values()];
}

/**
 * Finds the edges that close cycles: a depth-first walk in document order marks an
 * edge back when it reaches a node still on the walk's stack.
 */
function backEdges(nodes: ReadonlyArray<Node>, edges: ReadonlyArray<Edge>) {
  const out = new Map<string, Array<Edge>>();
  const index = new Map(nodes.map((node, at) => [node.id, at]));
  for (const edge of edges) {
    const list = out.get(edge.from) ?? [];
    list.push(edge);
    out.set(edge.from, list);
  }
  for (const list of out.values()) {
    list.sort((a, b) => (index.get(a.to) ?? 0) - (index.get(b.to) ?? 0));
  }
  const state = new Map<string, 1 | 2>();
  const back = new Set<Edge>();
  for (const root of nodes) {
    if (state.has(root.id)) {
      continue;
    }
    const stack: Array<{ id: string; next: number }> = [{ id: root.id, next: 0 }];
    state.set(root.id, 1);
    while (stack.length > 0) {
      const top = stack.at(-1);
      if (top === undefined) {
        break;
      }
      const edge = out.get(top.id)?.[top.next];
      if (edge === undefined) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }
      top.next += 1;
      const seen = state.get(edge.to);
      if (seen === 1) {
        back.add(edge);
      } else if (seen === undefined) {
        state.set(edge.to, 1);
        stack.push({ id: edge.to, next: 0 });
      }
    }
  }
  return back;
}

/**
 * Ranks nodes by the longest path from a node that reads nothing, then moves each
 * such source down to just above its nearest reader, so an input sits by the cells
 * that use it. A node without edges takes the rank of its anchor, the next
 * connected node in document order.
 */
function rank(
  nodes: ReadonlyArray<Node>,
  arcs: ReadonlyArray<readonly [string, string]>,
) {
  const preds = new Map<string, Array<string>>();
  const succs = new Map<string, Array<string>>();
  for (const [from, to] of arcs) {
    preds.set(to, [...(preds.get(to) ?? []), from]);
    succs.set(from, [...(succs.get(from) ?? []), to]);
  }
  const ranks = new Map<string, number>();
  const pending = new Map(
    nodes.map((node) => [node.id, preds.get(node.id)?.length ?? 0]),
  );
  const order: Array<string> = [];
  const ready = nodes.flatMap((node) => (pending.get(node.id) === 0 ? [node.id] : []));
  const index = new Map(nodes.map((node, at) => [node.id, at]));
  while (ready.length > 0) {
    ready.sort((a, b) => (index.get(a) ?? 0) - (index.get(b) ?? 0));
    const id = ready.shift() ?? "";
    order.push(id);
    const own =
      Math.max(-1, ...(preds.get(id) ?? []).map((p) => ranks.get(p) ?? 0)) + 1;
    ranks.set(id, own);
    for (const next of succs.get(id) ?? []) {
      const left = (pending.get(next) ?? 1) - 1;
      pending.set(next, left);
      if (left === 0) {
        ready.push(next);
      }
    }
  }
  for (const id of order.toReversed()) {
    const below = succs.get(id) ?? [];
    if ((preds.get(id) ?? []).length === 0 && below.length > 0) {
      ranks.set(id, Math.min(...below.map((next) => ranks.get(next) ?? 0)) - 1);
    }
  }
  const connected = nodes.filter((node) => preds.has(node.id) || succs.has(node.id));
  const anchors = new Map<string, number>();
  const attached = new Map<string, string>();
  if (connected.length === 0) {
    // Without any edges, the nodes fill a square of layers in document order.
    const side = Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
    nodes.forEach((node, at) => {
      ranks.set(node.id, Math.floor(at / side));
      anchors.set(node.id, at);
    });
    return { ranks, anchors, attached };
  }
  for (const [at, node] of nodes.entries()) {
    if (preds.has(node.id) || succs.has(node.id)) {
      continue;
    }
    const anchor =
      nodes.slice(at + 1).find((other) => preds.has(other.id) || succs.has(other.id)) ??
      nodes
        .slice(0, at)
        .findLast((other) => preds.has(other.id) || succs.has(other.id));
    ranks.set(node.id, anchor === undefined ? 0 : (ranks.get(anchor.id) ?? 0));
    anchors.set(
      node.id,
      anchor === undefined ? at : (index.get(anchor.id) ?? at) - 0.5,
    );
    if (anchor !== undefined) {
      attached.set(node.id, anchor.id);
    }
  }
  const lowest = Math.min(...ranks.values());
  for (const [id, value] of ranks) {
    ranks.set(id, value - lowest);
  }
  return { ranks, anchors, attached };
}

/**
 * How many crossings swapping neighbours `a` and `b` removes: the crossings between
 * their own edges with `a` on the left, less those with `b` on the left.
 */
function swapGain(
  a: Vertex,
  b: Vertex,
  above: Map<Vertex, Array<Vertex>>,
  below: Map<Vertex, Array<Vertex>>,
) {
  let gain = 0;
  for (const near of [above, below]) {
    for (const x of near.get(a) ?? []) {
      for (const y of near.get(b) ?? []) {
        gain += Math.sign(x.order - y.order);
      }
    }
  }
  return gain;
}

/** How many pairs of segments between two adjacent layers cross. */
function crossings(lower: ReadonlyArray<Vertex>, below: Map<Vertex, Array<Vertex>>) {
  const pairs: Array<readonly [number, number]> = [];
  for (const vertex of lower) {
    for (const next of below.get(vertex) ?? []) {
      pairs.push([vertex.order, next.order]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let count = 0;
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      if (pairs[i][0] < pairs[j][0] && pairs[i][1] > pairs[j][1]) {
        count++;
      }
    }
  }
  return count;
}

/**
 * Fits centers to the wanted positions in order, at least `separation` apart, with
 * the least weighted squared error: pool adjacent violators on the centers less
 * their minimum offsets.
 */
function pool(
  wanted: ReadonlyArray<number>,
  weights: ReadonlyArray<number>,
  separation: ReadonlyArray<number>,
) {
  const offsets = [0];
  for (const gap of separation) {
    offsets.push((offsets.at(-1) ?? 0) + gap);
  }
  const blocks: Array<{ value: number; weight: number; size: number }> = [];
  for (const [at, want] of wanted.entries()) {
    blocks.push({ value: want - offsets[at], weight: weights[at], size: 1 });
    for (
      let last = blocks.at(-1), prev = blocks.at(-2);
      last !== undefined && prev !== undefined && prev.value > last.value;
      last = blocks.at(-1), prev = blocks.at(-2)
    ) {
      blocks.length -= 2;
      const weight = prev.weight + last.weight;
      blocks.push({
        value: (prev.value * prev.weight + last.value * last.weight) / weight,
        weight,
        size: prev.size + last.size,
      });
    }
  }
  return blocks
    .flatMap((block) => Array.from({ length: block.size }, () => block.value))
    .map((value, at) => value + offsets[at]);
}

/** Places nodes in layers. See the module description. */
export function layered(
  nodes: ReadonlyArray<Node>,
  edges: ReadonlyArray<Edge>,
  options: Options = {},
): Layout {
  const direction = options.direction ?? "down";
  const gap = options.gap ?? 24;
  const layerGap = options.layerGap ?? 56;
  const laneGap = options.laneGap ?? 48;
  const padding = options.padding ?? 0;
  const lanes = options.lanes ?? 1;
  const edgeGap = options.edgeGap ?? Math.min(16, gap);
  const lanePad = options.lanes === undefined ? 0 : 20;
  const cross = (node: Node) => (direction === "down" ? node.width : node.height);
  const main = (node: Node) => (direction === "down" ? node.height : node.width);
  const index = new Map(nodes.map((node, at) => [node.id, at]));
  const kept = normalize(edges, index);
  const back = backEdges(nodes, kept);
  const forward = kept.map((edge) =>
    back.has(edge) ? ([edge.to, edge.from] as const) : ([edge.from, edge.to] as const),
  );
  const { ranks, anchors, attached } = rank(nodes, forward);

  let key = 0;
  const vertices = new Map<string, Real>();
  const real = (id: string) => {
    const found = vertices.get(id);
    if (found === undefined) {
      throw new Error(`No node ${id}`);
    }
    return found;
  };
  for (const [at, node] of nodes.entries()) {
    vertices.set(node.id, {
      key: key++,
      node,
      index: at,
      rank: ranks.get(node.id) ?? 0,
      lane: Math.min(Math.max(0, node.lane ?? 0), lanes - 1),
      seed: anchors.get(node.id) ?? at,
      order: 0,
      center: 0,
    });
  }

  // A layer with more nodes than `perLayer` wraps onto the following rows, ordered
  // first by where the nodes they read sit.
  if (options.perLayer !== undefined) {
    const perLayer = Math.max(1, options.perLayer);
    const byRank: Array<Array<Real>> = [];
    for (const vertex of vertices.values()) {
      (byRank[vertex.rank] ??= []).push(vertex);
    }
    const seen = new Map<string, number>();
    let next = 0;
    for (const layer of byRank) {
      const row = (layer ?? []).map((vertex) => {
        const above = forward
          .filter(([, to]) => to === vertex.node.id)
          .flatMap(([from]) => {
            const at = seen.get(from);
            return at === undefined ? [] : [at];
          });
        return { vertex, weight: above.length === 0 ? vertex.seed : median(above) };
      });
      row.sort((a, b) => a.weight - b.weight || a.vertex.seed - b.vertex.seed);
      for (const [at, { vertex }] of row.entries()) {
        seen.set(vertex.node.id, at % perLayer);
        vertex.rank = next + Math.floor(at / perLayer);
        vertex.seed = at % perLayer;
      }
      next += Math.max(1, Math.ceil(row.length / perLayer));
    }
  }

  // Edges that span layers pass through a vertex in each layer between.
  const chains: Array<Chain> = kept.map((edge, at) => {
    const [from, to] = forward[at];
    const start = real(from);
    const end = real(to);
    const path: Array<Vertex> = [start];
    for (let layer = start.rank + 1; layer < end.rank; layer++) {
      path.push({
        key: key++,
        node: null,
        index: start.index,
        rank: layer,
        lane: start.lane,
        seed: start.seed + 0.25 + (end.seed - start.seed) * 0.01,
        order: 0,
        center: 0,
      });
    }
    path.push(end);
    return { edge, path, back: back.has(edge) };
  });

  const layers: Array<Array<Vertex>> = [];
  for (const vertex of [
    ...vertices.values(),
    ...chains.flatMap((c) => c.path.slice(1, -1)),
  ]) {
    (layers[vertex.rank] ??= []).push(vertex);
  }
  for (const [at, layer] of layers.entries()) {
    layers[at] = (layer ?? []).toSorted(
      (a, b) => a.lane - b.lane || a.seed - b.seed || a.key - b.key,
    );
  }
  const above = new Map<Vertex, Array<Vertex>>();
  const below = new Map<Vertex, Array<Vertex>>();
  for (const chain of chains) {
    for (let at = 0; at + 1 < chain.path.length; at++) {
      const upper = chain.path[at];
      const lower = chain.path[at + 1];
      below.set(upper, [...(below.get(upper) ?? []), lower]);
      above.set(lower, [...(above.get(lower) ?? []), upper]);
    }
  }
  const number = () => {
    for (const layer of layers) {
      layer.forEach((vertex, at) => {
        vertex.order = at;
      });
    }
  };
  const total = () => layers.reduce((sum, layer) => sum + crossings(layer, below), 0);

  // Order each layer by the median position of its neighbours, sweeping down and up,
  // then swap neighbours while that removes crossings. The best order found wins.
  number();
  let best = layers.map((layer) => [...layer]);
  let fewest = total();
  for (let sweep = 0; sweep < 16 && fewest > 0; sweep++) {
    const down = sweep % 2 === 0;
    const sequence = down
      ? layers.keys().toArray().slice(1)
      : layers.keys().toArray().toReversed().slice(1);
    for (const at of sequence) {
      const layer = layers[at];
      const weight = new Map(
        layer.map((vertex) => {
          const near = (down ? above : below).get(vertex) ?? [];
          return [
            vertex,
            near.length === 0 ? vertex.order : median(near.map((other) => other.order)),
          ];
        }),
      );
      layer.sort(
        (a, b) =>
          a.lane - b.lane ||
          (weight.get(a) ?? 0) - (weight.get(b) ?? 0) ||
          a.order - b.order,
      );
      layer.forEach((vertex, order) => {
        vertex.order = order;
      });
    }
    let improved = true;
    for (let round = 0; improved && round < 4; round++) {
      improved = false;
      for (const layer of layers) {
        for (let i = 0; i + 1 < layer.length; i++) {
          const a = layer[i];
          const b = layer[i + 1];
          if (a.lane === b.lane && swapGain(a, b, above, below) > 0) {
            layer[i] = b;
            layer[i + 1] = a;
            a.order = i + 1;
            b.order = i;
            improved = true;
          }
        }
      }
    }
    const count = total();
    if (count < fewest) {
      fewest = count;
      best = layers.map((layer) => [...layer]);
    }
  }
  for (const [at, layer] of best.entries()) {
    layers[at] = layer;
  }
  number();

  // Lanes are as wide as their widest layer needs, side by side.
  const size = (vertex: Vertex) => (vertex.node === null ? 0 : cross(vertex.node));
  const separation = (a: Vertex, b: Vertex) =>
    (size(a) + size(b)) / 2 +
    (a.node !== null && b.node !== null
      ? gap
      : a.node === null && b.node === null
        ? edgeGap
        : (gap + edgeGap) / 2);
  const laneWidth = Array.from({ length: lanes }, () => 0);
  for (const layer of layers) {
    for (let lane = 0; lane < lanes; lane++) {
      const members = layer.filter((vertex) => vertex.lane === lane);
      const width =
        members.length === 0
          ? 0
          : size(members[0]) / 2 +
            size(nth(members, -1)) / 2 +
            members
              .slice(1)
              .reduce((sum, vertex, at) => sum + separation(members[at], vertex), 0);
      laneWidth[lane] = Math.max(laneWidth[lane], width);
    }
  }
  const laneStart: Array<number> = [];
  let cursor = 0;
  for (let lane = 0; lane < lanes; lane++) {
    laneWidth[lane] = Math.max(laneWidth[lane], 120) + lanePad * 2;
    laneStart.push(cursor);
    cursor += laneWidth[lane] + laneGap;
  }
  const bounded = options.lanes !== undefined;
  const bounds = (layer: ReadonlyArray<Vertex>) => {
    const lo: Array<number> = [];
    const hi: Array<number> = [];
    for (const [at, vertex] of layer.entries()) {
      const prev = layer[at - 1];
      lo.push(
        prev === undefined || prev.lane !== vertex.lane
          ? laneStart[vertex.lane] + lanePad + size(vertex) / 2
          : lo[at - 1] + separation(prev, vertex),
      );
    }
    for (let at = layer.length - 1; at >= 0; at--) {
      const vertex = layer[at];
      const next = layer[at + 1];
      hi[at] =
        next === undefined || next.lane !== vertex.lane
          ? laneStart[vertex.lane] + laneWidth[vertex.lane] - lanePad - size(vertex) / 2
          : hi[at + 1] - separation(vertex, next);
    }
    return { lo, hi };
  };
  const place = (
    layer: Array<Vertex>,
    wanted: ReadonlyArray<number>,
    weights: ReadonlyArray<number>,
  ) => {
    const centers = pool(
      wanted,
      weights,
      layer.slice(1).map((vertex, at) => separation(layer[at], vertex)),
    );
    const { lo, hi } = bounds(layer);
    layer.forEach((vertex, at) => {
      vertex.center = bounded
        ? Math.min(Math.max(centers[at], lo[at]), hi[at])
        : centers[at];
    });
  };
  for (const layer of layers) {
    const { lo } = bounds(layer);
    if (bounded) {
      layer.forEach((vertex, at) => {
        vertex.center = lo[at];
      });
    } else {
      const width = layer.length === 0 ? 0 : nth(lo, -1) - lo[0];
      layer.forEach((vertex, at) => {
        vertex.center = lo[at] - lo[0] - width / 2;
      });
    }
  }

  // Each node moves toward the weighted mean of its neighbours. Long edges weigh
  // more, so they run straight between the nodes they pass.
  const pull = (a: Vertex, b: Vertex) =>
    a.node === null && b.node === null ? 8 : a.node === null || b.node === null ? 2 : 1;
  for (let round = 0; round < 10; round++) {
    const sides: ReadonlyArray<"above" | "below" | "both"> =
      round === 9 ? ["both"] : ["above", "below"];
    for (const side of sides) {
      const sequence = side === "below" ? layers.toReversed() : layers;
      for (const layer of sequence) {
        const wanted: Array<number> = [];
        const weights: Array<number> = [];
        for (const vertex of layer) {
          const near =
            side === "above"
              ? (above.get(vertex) ?? [])
              : side === "below"
                ? (below.get(vertex) ?? [])
                : [...(above.get(vertex) ?? []), ...(below.get(vertex) ?? [])];
          const weight = near.reduce((sum, other) => sum + pull(vertex, other), 0);
          const anchor =
            vertex.node === null ? undefined : attached.get(vertex.node.id);
          const host = anchor === undefined ? undefined : vertices.get(anchor);
          wanted.push(
            host !== undefined
              ? host.center - (size(host) + size(vertex)) / 2 - gap
              : weight === 0
                ? vertex.center
                : near.reduce(
                    (sum, other) => sum + other.center * pull(vertex, other),
                    0,
                  ) / weight,
          );
          weights.push(host !== undefined ? 1 : weight === 0 ? 0.5 : weight);
        }
        place(layer, wanted, weights);
      }
    }
  }

  // Nodes land on whole units so their edges stay crisp.
  for (const vertex of layers.flat()) {
    vertex.center = Math.round(vertex.center - size(vertex) / 2) + size(vertex) / 2;
  }

  // Each layer is as thick as its thickest node, and nodes align to its start.
  const thickness = layers.map((layer) =>
    Math.max(
      0,
      ...layer.flatMap((vertex) => (vertex.node === null ? [] : [main(vertex.node)])),
    ),
  );
  const start: Array<number> = [];
  let along = 0;
  for (const value of thickness) {
    start.push(along);
    along += value + layerGap;
  }
  const extent = Math.max(0, along - layerGap);
  const all = layers.flat();
  const lowest = bounded
    ? 0
    : Math.min(0, ...all.map((vertex) => vertex.center - size(vertex) / 2));
  const highest = bounded
    ? cursor - laneGap
    : Math.max(0, ...all.map((vertex) => vertex.center + size(vertex) / 2));
  const shift = Math.round(padding - lowest);
  const point = (m: number, c: number): Point =>
    direction === "down"
      ? { x: c + shift, y: m + padding }
      : { x: m + padding, y: c + shift };

  const boxes = new Map<string, Box>();
  for (const vertex of vertices.values()) {
    const node = vertex.node;
    const corner = point(start[vertex.rank], vertex.center - cross(node) / 2);
    boxes.set(node.id, {
      id: node.id,
      x: corner.x,
      y: corner.y,
      width: node.width,
      height: node.height,
      layer: vertex.rank,
    });
  }

  // Edges leave and enter a node at ports spread across its side, ordered by where
  // they go, so they don't cross at the node.
  const ports = new Map<string, number>();
  const spread = (
    vertex: Vertex,
    side: "out" | "in",
    ends: ReadonlyArray<{ chain: number; toward: number }>,
  ) => {
    const sorted = ends.toSorted((a, b) => a.toward - b.toward || a.chain - b.chain);
    const span = size(vertex) * 0.6;
    const step = sorted.length < 2 ? 0 : Math.min(18, span / (sorted.length - 1));
    sorted.forEach((end, at) => {
      ports.set(
        `${side}:${end.chain}`,
        vertex.center + (at - (sorted.length - 1) / 2) * step,
      );
    });
  };
  for (const vertex of vertices.values()) {
    const leaving: Array<{ chain: number; toward: number }> = [];
    const entering: Array<{ chain: number; toward: number }> = [];
    chains.forEach((chain, at) => {
      if (chain.path[0] === vertex) {
        leaving.push({ chain: at, toward: chain.path[1].center });
      }
      if (chain.path.at(-1) === vertex) {
        entering.push({ chain: at, toward: nth(chain.path, -2).center });
      }
    });
    spread(vertex, "out", leaving);
    spread(vertex, "in", entering);
  }

  const placedLabels: Array<{ x: number; y: number; width: number; height: number }> =
    [];
  const routes = chains.map((chain, at): Route => {
    const first = chain.path[0];
    const last = nth(chain.path, -1);
    const points: Array<readonly [number, number]> = [];
    const outPort = ports.get(`out:${at}`) ?? first.center;
    points.push([
      start[first.rank] + (first.node === null ? 0 : main(first.node)),
      outPort,
    ]);
    const layerEnd = start[first.rank] + thickness[first.rank];
    if (layerEnd > points[0][0] + 0.5) {
      points.push([layerEnd, outPort]);
    }
    for (const vertex of chain.path.slice(1, -1)) {
      points.push([start[vertex.rank], vertex.center]);
      if (thickness[vertex.rank] > 0) {
        points.push([start[vertex.rank] + thickness[vertex.rank], vertex.center]);
      }
    }
    points.push([start[last.rank], ports.get(`in:${at}`) ?? last.center]);
    const ordered = chain.back ? points.toReversed() : points;
    const label = labelSize(chain.edge.names);
    const spots: Array<Point> = [];
    let d = "";
    for (const [step, [m, c]] of ordered.entries()) {
      const p = point(m, c);
      if (step === 0) {
        d = `M${round(p.x)} ${round(p.y)}`;
        continue;
      }
      const [pm, pc] = ordered[step - 1];
      if (Math.abs(pc - c) < 0.5) {
        d += ` L${round(p.x)} ${round(p.y)}`;
        continue;
      }
      const bend = (m - pm) / 2;
      const c1 = point(pm + bend, pc);
      const c2 = point(m - bend, c);
      d += ` C${round(c1.x)} ${round(c1.y)} ${round(c2.x)} ${round(c2.y)} ${round(p.x)} ${round(p.y)}`;
      spots.push(point((pm + m) / 2, (pc + c) / 2));
    }
    // A label prefers the gap nearest the reading cell.
    const spot =
      chain.edge.names.length === 0
        ? null
        : (spots
            .toReversed()
            .find((candidate) => clear(candidate, label, placedLabels)) ?? null);
    if (spot !== null) {
      placedLabels.push({
        x: spot.x - label.width / 2,
        y: spot.y - label.height / 2,
        ...label,
      });
    }
    const [em, ec] = nth(ordered, -1);
    const [bm] = ordered.at(-2) ?? [em - 1];
    const sign = em >= bm ? 1 : -1;
    const tipPoint = point(em, ec);
    const wing = (side: number) => point(em - 7 * sign, ec + side * 4);
    const left = wing(-1);
    const right = wing(1);
    return {
      from: chain.edge.from,
      to: chain.edge.to,
      names: chain.edge.names,
      d,
      tip: `M${round(left.x)} ${round(left.y)} L${round(tipPoint.x)} ${round(tipPoint.y)} L${round(right.x)} ${round(right.y)}`,
      label: spot,
      back: chain.back,
    };
  });

  const crossExtent = highest - lowest;
  const laneBands = bounded
    ? laneWidth.map((width, lane): Lane => {
        const corner = point(-padding / 2, laneStart[lane] + lowest);
        const far = point(extent + padding / 2, laneStart[lane] + lowest + width);
        return {
          lane,
          x: corner.x,
          y: corner.y,
          width: far.x - corner.x,
          height: far.y - corner.y,
        };
      })
    : [];
  return {
    boxes,
    routes,
    lanes: laneBands,
    width: (direction === "down" ? crossExtent : extent) + padding * 2,
    height: (direction === "down" ? extent : crossExtent) + padding * 2,
  };
}

const round = (value: number) => Math.round(value * 10) / 10;

const clear = (
  spot: Point,
  size: { readonly width: number; readonly height: number },
  placed: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
) =>
  placed.every(
    (other) =>
      spot.x - size.width / 2 >= other.x + other.width ||
      spot.x + size.width / 2 <= other.x ||
      spot.y - size.height / 2 >= other.y + other.height ||
      spot.y + size.height / 2 <= other.y,
  );

/** How {@link grid} spaces its cells. */
export interface GridOptions {
  /** The number of columns. Defaults to a count that makes the grid about 16:10. */
  readonly columns?: number;
  readonly gap?: number;
  readonly padding?: number;
}

/**
 * Places nodes in document order, left to right and then down. Each column is as wide
 * as its widest node and each row as tall as its tallest.
 */
export function grid(nodes: ReadonlyArray<Node>, options: GridOptions = {}) {
  const gap = options.gap ?? 48;
  const padding = options.padding ?? 0;
  const count = Math.max(1, nodes.length);
  const meanWidth = nodes.reduce((sum, node) => sum + node.width, 0) / count + gap;
  const meanHeight = nodes.reduce((sum, node) => sum + node.height, 0) / count + gap;
  const columns = Math.max(
    1,
    Math.min(
      count,
      options.columns ?? Math.round(Math.sqrt((count * meanHeight * 1.6) / meanWidth)),
    ),
  );
  const widths = Array.from({ length: columns }, (_, column) =>
    Math.max(
      0,
      ...nodes.flatMap((node, at) => (at % columns === column ? [node.width] : [])),
    ),
  );
  const rows = Math.ceil(nodes.length / columns);
  const heights = Array.from({ length: rows }, (_, row) =>
    Math.max(
      0,
      ...nodes.slice(row * columns, (row + 1) * columns).map((n) => n.height),
    ),
  );
  const boxes = new Map<string, Box>();
  for (const [at, node] of nodes.entries()) {
    const column = at % columns;
    const row = Math.floor(at / columns);
    boxes.set(node.id, {
      id: node.id,
      x: padding + widths.slice(0, column).reduce((sum, w) => sum + w + gap, 0),
      y: padding + heights.slice(0, row).reduce((sum, h) => sum + h + gap, 0),
      width: node.width,
      height: node.height,
      layer: 0,
    });
  }
  return {
    boxes,
    width: padding * 2 + widths.reduce((sum, w) => sum + w, 0) + gap * (columns - 1),
    height:
      padding * 2 +
      heights.reduce((sum, h) => sum + h, 0) +
      gap * Math.max(0, rows - 1),
  };
}

type Rect = Pick<Box, "x" | "y" | "width" | "height">;

/**
 * A curve from `from` to `to` between the sides that face each other: bottom to top
 * when the boxes sit more above each other, right to left when more beside.
 */
export function route(from: Rect, to: Rect) {
  const fx = from.x + from.width / 2;
  const fy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height / 2;
  const dx = tx - fx;
  const dy = ty - fy;
  const vertical =
    Math.abs(dy) - (from.height + to.height) / 2 >
    Math.abs(dx) - (from.width + to.width) / 2;
  const [start, end, normal] = vertical
    ? dy >= 0
      ? [
          { x: fx, y: from.y + from.height },
          { x: tx, y: to.y },
          { x: 0, y: 1 },
        ]
      : [
          { x: fx, y: from.y },
          { x: tx, y: to.y + to.height },
          { x: 0, y: -1 },
        ]
    : dx >= 0
      ? [
          { x: from.x + from.width, y: fy },
          { x: to.x, y: ty },
          { x: 1, y: 0 },
        ]
      : [
          { x: from.x, y: fy },
          { x: to.x + to.width, y: ty },
          { x: -1, y: 0 },
        ];
  const reach = Math.max(
    32,
    Math.abs(vertical ? end.y - start.y : end.x - start.x) * 0.45,
  );
  const c1 = { x: start.x + normal.x * reach, y: start.y + normal.y * reach };
  const c2 = { x: end.x - normal.x * reach, y: end.y - normal.y * reach };
  const middle = {
    x: (start.x + 3 * c1.x + 3 * c2.x + end.x) / 8,
    y: (start.y + 3 * c1.y + 3 * c2.y + end.y) / 8,
  };
  const wing = (side: number) => ({
    x: end.x - normal.x * 7 + normal.y * side * 4,
    y: end.y - normal.y * 7 + normal.x * side * 4,
  });
  const left = wing(-1);
  const right = wing(1);
  return {
    d: `M${round(start.x)} ${round(start.y)} C${round(c1.x)} ${round(c1.y)} ${round(c2.x)} ${round(c2.y)} ${round(end.x)} ${round(end.y)}`,
    tip: `M${round(left.x)} ${round(left.y)} L${round(end.x)} ${round(end.y)} L${round(right.x)} ${round(right.y)}`,
    middle,
  };
}

/** Draws each edge between its boxes with {@link route}, labels kept apart. */
export function connect(
  boxes: ReadonlyMap<string, Rect>,
  edges: ReadonlyArray<Edge>,
): ReadonlyArray<Route> {
  const placed: Array<{ x: number; y: number; width: number; height: number }> = [];
  return normalize(edges, boxes).flatMap((edge): ReadonlyArray<Route> => {
    const from = boxes.get(edge.from);
    const to = boxes.get(edge.to);
    if (from === undefined || to === undefined) {
      return [];
    }
    const { d, tip, middle } = route(from, to);
    const size = labelSize(edge.names);
    const label = edge.names.length > 0 && clear(middle, size, placed) ? middle : null;
    if (label !== null) {
      placed.push({
        x: label.x - size.width / 2,
        y: label.y - size.height / 2,
        ...size,
      });
    }
    return [
      { from: edge.from, to: edge.to, names: edge.names, d, tip, label, back: false },
    ];
  });
}

/** The Graph view's fixed node size. */
export const nodeWidth = 200;
export const nodeHeight = 44;
const columnGap = 18;
const rowGap = 44;
const graphPadding = 12;

/** How many nodes fit side by side in `width` pixels, between one and four. */
export const fit = (width: number) =>
  Math.max(
    1,
    Math.min(
      4,
      Math.floor((width - graphPadding * 2 + columnGap) / (nodeWidth + columnGap)),
    ),
  );

const drawings = new WeakMap<
  ReadonlyArray<Snapshot.Edge>,
  { cells: ReadonlyArray<Snapshot.Cell>; widths: Map<number, Layout> }
>();

/**
 * The Graph view's drawing of a snapshot: fixed-size nodes, at most `perRow` side by
 * side. The drawing is kept for the snapshot's edges, so a render that changes only
 * results reuses it.
 */
export function graphLayout(
  cells: ReadonlyArray<Snapshot.Cell>,
  edges: ReadonlyArray<Snapshot.Edge>,
  perRow = 4,
): Layout {
  let cached = drawings.get(edges);
  if (
    cached === undefined ||
    cached.cells.length !== cells.length ||
    !cached.cells.every(
      (previous, at) =>
        cells[at]?.id === previous.id && cells[at].parents === previous.parents,
    )
  ) {
    cached = { cells, widths: new Map() };
    drawings.set(edges, cached);
  }
  const found = cached.widths.get(perRow);
  if (found !== undefined) {
    return found;
  }
  const drawn = layered(
    cells.map((cell) => ({ id: cell.id, width: nodeWidth, height: nodeHeight })),
    edges,
    {
      gap: columnGap,
      layerGap: rowGap,
      edgeGap: 6,
      perLayer: perRow,
      padding: graphPadding,
    },
  );
  cached.widths.set(perRow, drawn);
  return drawn;
}
