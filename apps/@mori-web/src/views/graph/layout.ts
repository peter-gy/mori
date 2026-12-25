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
  /** The vertices its edges reach in the layers before and after its own. */
  readonly above: Array<Vertex>;
  readonly below: Array<Vertex>;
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
    push(preds, to, from);
    push(succs, from, to);
  }
  const ranks = new Map<string, number>();
  const pending = new Map(
    nodes.map((node) => [node.id, preds.get(node.id)?.length ?? 0]),
  );
  // Every node comes after all it reads, so its rank is one past the highest of theirs.
  const order = nodes.flatMap((node) => (pending.get(node.id) === 0 ? [node.id] : []));
  const index = new Map(nodes.map((node, at) => [node.id, at]));
  for (const id of order) {
    let own = 0;
    for (const above of preds.get(id) ?? []) {
      own = Math.max(own, (ranks.get(above) ?? 0) + 1);
    }
    ranks.set(id, own);
    for (const next of succs.get(id) ?? []) {
      const left = (pending.get(next) ?? 1) - 1;
      pending.set(next, left);
      if (left === 0) {
        order.push(next);
      }
    }
  }
  for (const [id, below] of succs) {
    if (!preds.has(id)) {
      ranks.set(id, Math.min(...below.map((next) => ranks.get(next) ?? 0)) - 1);
    }
  }
  const connects = (node: Node) => preds.has(node.id) || succs.has(node.id);
  const anchors = new Map<string, number>();
  const attached = new Map<string, string>();
  if (arcs.length === 0) {
    // Without any edges, the nodes fill a square of layers in document order.
    const side = Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
    nodes.forEach((node, at) => {
      ranks.set(node.id, Math.floor(at / side));
      anchors.set(node.id, at);
    });
    return { ranks, anchors, attached };
  }
  const following: Array<Node | undefined> = [];
  let next: Node | undefined;
  for (const node of nodes.toReversed()) {
    following.push(next);
    next = connects(node) ? node : next;
  }
  let last: Node | undefined;
  for (const [at, node] of nodes.entries()) {
    if (connects(node)) {
      last = node;
      continue;
    }
    const anchor = following[nodes.length - 1 - at] ?? last;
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

const push = <K, V>(lists: Map<K, Array<V>>, key: K, value: V) => {
  const list = lists.get(key);
  if (list === undefined) {
    lists.set(key, [value]);
  } else {
    list.push(value);
  }
};

/**
 * How many crossings swapping neighbours `a` and `b` removes: the crossings between
 * their own edges with `a` on the left, less those with `b` on the left.
 */
function swapGain(a: Vertex, b: Vertex) {
  let gain = 0;
  for (const x of a.above) {
    for (const y of b.above) {
      gain += Math.sign(x.order - y.order);
    }
  }
  for (const x of a.below) {
    for (const y of b.below) {
      gain += Math.sign(x.order - y.order);
    }
  }
  return gain;
}

/**
 * How many pairs of segments cross between a layer, in its order, and the next one of
 * `size` vertices. The segments are read from left to right at their upper ends, and each
 * crosses the earlier ones that end further right, which a Fenwick tree counts.
 */
function crossings(layer: ReadonlyArray<Vertex>, size: number) {
  const tree = new Uint32Array(size + 1);
  let count = 0;
  let seen = 0;
  for (const vertex of layer) {
    for (const next of vertex.below) {
      count += seen;
      for (let at = next.order + 1; at > 0; at -= at & -at) {
        count -= tree[at] ?? 0;
      }
    }
    for (const next of vertex.below) {
      seen++;
      for (let at = next.order + 1; at <= size; at += at & -at) {
        tree[at]++;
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

/** The nodes in their layers before they are ordered, with the edges between them. */
interface Strata {
  readonly vertices: ReadonlyMap<string, Real>;
  readonly chains: ReadonlyArray<Chain>;
  readonly layers: Array<Array<Vertex>>;
  /** The node each one without edges stays beside. */
  readonly attached: ReadonlyMap<string, string>;
}

/** Ranks the nodes, wraps full layers, and leads long edges through the layers between. */
function stratify(
  nodes: ReadonlyArray<Node>,
  edges: ReadonlyArray<Edge>,
  options: Pick<Options, "lanes" | "perLayer">,
): Strata {
  const lanes = options.lanes ?? 1;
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
      above: [],
      below: [],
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
    const reads = new Map<string, Array<string>>();
    for (const [from, to] of forward) {
      push(reads, to, from);
    }
    const seen = new Map<string, number>();
    let next = 0;
    for (const layer of byRank) {
      const row = (layer ?? []).map((vertex) => {
        const above = (reads.get(vertex.node.id) ?? []).flatMap((from) => {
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
        above: [],
        below: [],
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
  for (const chain of chains) {
    for (let at = 0; at + 1 < chain.path.length; at++) {
      const upper = chain.path[at];
      const lower = chain.path[at + 1];
      upper.below.push(lower);
      lower.above.push(upper);
    }
  }
  return { vertices, chains, layers, attached };
}

/** The space two neighbours in a layer keep between them. */
const between = (
  a: Vertex,
  b: Vertex,
  { gap, edgeGap }: { readonly gap: number; readonly edgeGap: number },
) =>
  a.node !== null && b.node !== null
    ? gap
    : a.node === null && b.node === null
      ? edgeGap
      : (gap + edgeGap) / 2;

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
  const { vertices, chains, layers, attached } = stratify(nodes, edges, options);

  const number = () => {
    for (const layer of layers) {
      layer.forEach((vertex, at) => {
        vertex.order = at;
      });
    }
  };
  const total = () =>
    layers.reduce(
      (sum, layer, at) => sum + crossings(layer, layers[at + 1]?.length ?? 0),
      0,
    );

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
          const near = down ? vertex.above : vertex.below;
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
          if (a.lane === b.lane && swapGain(a, b) > 0) {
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
    (size(a) + size(b)) / 2 + between(a, b, { gap, edgeGap });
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
            side === "both"
              ? [...vertex.above, ...vertex.below]
              : side === "above"
                ? vertex.above
                : vertex.below;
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
  const leaving = new Map<Vertex, Array<{ chain: number; toward: number }>>();
  const entering = new Map<Vertex, Array<{ chain: number; toward: number }>>();
  for (const [chain, { path }] of chains.entries()) {
    push(leaving, path[0], { chain, toward: path[1].center });
    push(entering, nth(path, -1), { chain, toward: nth(path, -2).center });
  }
  for (const [vertex, ends] of leaving) {
    spread(vertex, "out", ends);
  }
  for (const [vertex, ends] of entering) {
    spread(vertex, "in", ends);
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

/** The size of a node the Graph view draws, which a narrow drawing stretches. */
const nodeWidth = 200;
const nodeHeight = 44;
const spacing = { gap: 18, layerGap: 44, edgeGap: 6, padding: 12 };

/** A narrow drawing's rows, the gutter its edges run in, and the widest it grows. */
const rowGap = 12;
const gutterStep = 11;
const narrowest = 560;

/** How far a drawing in rows may shrink, so its text still reads and a finger still hits. */
const smallest = 0.8;
const widestRow = 520;

/** How many nodes the widest rows hold. */
const perRow = 4;

/** The width the fullest layer takes at least, whatever the order of its nodes. */
const leastWidth = ({ layers }: Strata) =>
  Math.max(
    0,
    ...layers.map((layer) => {
      const drawn = layer.filter((vertex) => vertex.node !== null).length;
      const passing = layer.length - drawn;
      return (
        drawn * nodeWidth +
        Math.max(0, drawn - 1) * spacing.gap +
        // Edges side by side take the least room.
        Math.max(0, drawn === 0 ? passing - 1 : passing) * spacing.edgeGap
      );
    }),
  ) +
  spacing.padding * 2;

/**
 * The nodes in an order where each comes after all it reads, as near to document order as
 * that allows. In a cycle, the edge that closes it runs against the order.
 */
function reading(nodes: ReadonlyArray<Node>, edges: ReadonlyArray<Edge>) {
  const back = backEdges(nodes, edges);
  const waiting = new Map(nodes.map((node) => [node.id, 0]));
  const readers = new Map<string, Array<string>>();
  for (const edge of edges) {
    if (!back.has(edge)) {
      push(readers, edge.from, edge.to);
      waiting.set(edge.to, (waiting.get(edge.to) ?? 0) + 1);
    }
  }
  const index = new Map(nodes.map((node, at) => [node.id, at]));
  const order: Array<Node> = [];
  const ready = nodes.flatMap((node, at) => (waiting.get(node.id) === 0 ? [at] : []));
  for (let at = ready.shift(); at !== undefined; at = ready.shift()) {
    const node = nodes[at];
    order.push(node);
    for (const reader of readers.get(node.id) ?? []) {
      const left = (waiting.get(reader) ?? 1) - 1;
      waiting.set(reader, left);
      if (left === 0) {
        const place = index.get(reader) ?? 0;
        const before = ready.findIndex((other) => other > place);
        ready.splice(before === -1 ? ready.length : before, 0, place);
      }
    }
  }
  return order;
}

/**
 * Places nodes in one column as wide as `width`, each below all it reads, with the edges
 * in a gutter on the left: one line for each node others read, with a branch to each
 * reader. An edge to the next row runs straight down.
 */
export function column(
  nodes: ReadonlyArray<Node>,
  edges: ReadonlyArray<Edge>,
  width: number,
): Layout {
  const { padding } = spacing;
  const known = new Map(nodes.map((node) => [node.id, node]));
  const kept = normalize(edges, known);
  const order = reading(nodes, kept);
  const row = new Map(order.map((node, at) => [node.id, at]));
  const rowOf = (id: string) => row.get(id) ?? 0;
  const next = (edge: Edge) => rowOf(edge.to) === rowOf(edge.from) + 1;

  // Each line takes the free track closest to the nodes, for the rows it passes.
  const spans = new Map<string, { from: number; to: number }>();
  for (const edge of kept) {
    if (!next(edge)) {
      const start = rowOf(edge.from);
      const span = spans.get(edge.from) ?? { from: start, to: start };
      spans.set(edge.from, {
        from: Math.min(span.from, rowOf(edge.to)),
        to: Math.max(span.to, rowOf(edge.to)),
      });
    }
  }
  const tracks: Array<number> = [];
  const track = new Map<string, number>();
  for (const [id, span] of [...spans].toSorted(
    ([, a], [, b]) => a.from - b.from || a.to - b.to,
  )) {
    const free = tracks.findIndex((until) => until < span.from);
    const at = free === -1 ? tracks.length : free;
    tracks[at] = span.to;
    track.set(id, at);
  }
  const step = Math.min(gutterStep, (width * 0.3) / Math.max(1, tracks.length));
  const gutter = tracks.length === 0 ? 0 : step * tracks.length + 14;
  const left = padding + gutter;

  const boxes = new Map(
    order.map((node, at): [string, Box] => [
      node.id,
      {
        id: node.id,
        x: left,
        y: padding + at * (nodeHeight + rowGap),
        width: Math.max(80, width - left - padding),
        height: nodeHeight,
        layer: at,
      },
    ]),
  );
  const routes = kept.map((edge): Route => {
    const top = rowOf(edge.from) * (nodeHeight + rowGap) + padding;
    const reader = rowOf(edge.to) * (nodeHeight + rowGap) + padding;
    const base = {
      from: edge.from,
      to: edge.to,
      names: edge.names,
      label: null,
      back: reader < top,
    };
    if (next(edge)) {
      const x = left + 24;
      return {
        ...base,
        d: `M${round(x)} ${top + nodeHeight} L${round(x)} ${reader}`,
        tip: `M${round(x - 4)} ${reader - 5} L${round(x)} ${reader} L${round(x + 4)} ${reader - 5}`,
      };
    }
    const x = round(left - 14 - (track.get(edge.from) ?? 0) * step);
    const start = top + nodeHeight - 14;
    const end = reader + 14;
    const bend = end > start ? 6 : -6;
    return {
      ...base,
      d: `M${round(left)} ${start} L${x + 6} ${start} Q${x} ${start} ${x} ${start + bend} L${x} ${end - bend} Q${x} ${end} ${x + 6} ${end} L${round(left)} ${end}`,
      tip: `M${round(left - 6)} ${end - 4} L${round(left)} ${end} L${round(left - 6)} ${end + 4}`,
    };
  });
  return {
    boxes,
    routes,
    lanes: [],
    width,
    height: padding * 2 + order.length * (nodeHeight + rowGap) - rowGap,
  };
}

const drawings = new WeakMap<
  ReadonlyArray<Snapshot.Edge>,
  { cells: ReadonlyArray<Snapshot.Cell>; layouts: Map<string, Layout> }
>();

/**
 * The Graph view's drawing of a snapshot in `width` pixels.
 *
 * Rows hold up to four nodes side by side, as many as fit with the edges that pass
 * between them when the drawing shrinks to 80%. In a narrow pane, or when not even two fit, one {@link column} does. The
 * drawing is kept for the snapshot's edges, so a render that changes only results reuses
 * it.
 */
export function graphLayout(
  cells: ReadonlyArray<Snapshot.Cell>,
  edges: ReadonlyArray<Snapshot.Edge>,
  width: number,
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
    cached = { cells, layouts: new Map() };
    drawings.set(edges, cached);
  }
  const { layouts } = cached;
  const nodes = cells.map((cell) => ({
    id: cell.id,
    width: nodeWidth,
    height: nodeHeight,
  }));
  const keep = (key: string, draw: () => Layout) => {
    const found = layouts.get(key) ?? draw();
    layouts.set(key, found);
    return found;
  };
  if (width > narrowest) {
    const room = width / smallest;
    for (let count = perRow; count > 1; count--) {
      const options = { ...spacing, perLayer: count };
      if (leastWidth(stratify(nodes, edges, options)) <= room) {
        const drawn = keep(`rows:${count}`, () => layered(nodes, edges, options));
        if (drawn.width <= room) {
          return drawn;
        }
        // Shorter rows make a graph narrower by about a third, since the edges that
        // pass between them keep their room.
        if (drawn.width * 0.6 > room) {
          break;
        }
      }
    }
  }
  const room = Math.min(width, widestRow);
  return keep(`column:${room}`, () => column(nodes, edges, room));
}
