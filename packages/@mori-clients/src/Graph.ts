/**
 * Lays out a notebook's computation graph from its analysis.
 *
 * {@link build} reads each cell's direct `parents` from the analysis, or derives them
 * from `defs` and `refs` when the host leaves the graph out. It groups cells into
 * strongly connected components, so a dependency cycle shares one layer, and places
 * every component one layer below its deepest parent. Each edge is labelled with the
 * names the child reads that the parent defines.
 *
 * @example
 * ```ts
 * import * as Graph from "@mori/clients/Graph";
 * import * as Session from "@mori/clients/Session";
 *
 * const graph = Graph.build(session.state.document?.order ?? [], Session.analysis(session.state));
 * for (const [depth, layer] of graph.layers.entries()) console.log(depth, layer);
 * ```
 *
 * @module
 */
import type { AnalysisOutput, CellDiagnosticOutput } from "@mori/protocol/Schemas";

/**
 * The engine a cell's first-line marker names, such as `sql` for `%%sql`, or null for
 * code without a marker.
 *
 * Composite notebooks name each cell's engine this way, and the rest of the cell is
 * that engine's code.
 */
export function engine(code: string | null): string | null {
  const line = code === null ? "" : (code.split("\n")[0] ?? "");

  return line.startsWith("%%") ? line.slice(2).split(" ")[0] || null : null;
}

/** A cell placed in the graph. */
export interface Node {
  readonly id: string;
  /** The cell's position in the document order. */
  readonly index: number;
  /** How many components lie between this cell and a root. Roots are at zero. */
  readonly layer: number;
  readonly defs: ReadonlyArray<string>;
  readonly refs: ReadonlyArray<string>;
  readonly parents: ReadonlyArray<string>;
  readonly children: ReadonlyArray<string>;
  readonly diagnostics: ReadonlyArray<CellDiagnosticOutput>;
  /** Whether the cell is part of a dependency cycle, including a cell that reads itself. */
  readonly cyclic: boolean;
}

/** A dependency from a parent to the child that reads it. */
export interface Edge {
  readonly from: string;
  readonly to: string;
  /** Names the child reads that the parent defines, in the parent's order. */
  readonly names: ReadonlyArray<string>;
  /** Whether both ends belong to the same cycle. */
  readonly cyclic: boolean;
}

/** A notebook's cells, their dependencies, and their layers. */
export interface Graph {
  /** Every cell, in document order. */
  readonly nodes: ReadonlyArray<Node>;
  readonly edges: ReadonlyArray<Edge>;
  /** Cell ids by layer, each layer in document order. */
  readonly layers: ReadonlyArray<ReadonlyArray<string>>;
  /** Each dependency cycle as its cell ids in document order. */
  readonly cycles: ReadonlyArray<ReadonlyArray<string>>;
  /** Cells without parents. */
  readonly roots: ReadonlyArray<string>;
  /** Cells without children. */
  readonly leaves: ReadonlyArray<string>;
}

/**
 * Builds the graph for the cells in `order`.
 *
 * Cells the analysis does not describe have no edges. Pass a null analysis while the
 * host has not analyzed the current document, and every cell becomes a root.
 */
export function build(
  order: ReadonlyArray<string>,
  analysis: AnalysisOutput | null,
): Graph {
  const cells = analysis?.cells ?? {};
  const present = new Set(order);
  const definers = new Map<string, Array<string>>();

  for (const id of order) {
    for (const name of cells[id]?.defs ?? []) {
      const list = definers.get(name);

      if (list) {
        list.push(id);
      } else {
        definers.set(name, [id]);
      }
    }
  }

  const parents = new Map<string, ReadonlyArray<string>>();

  for (const id of order) {
    const cell = cells[id];

    const direct =
      cell?.parents ??
      (cell?.refs ?? [])
        .flatMap((name) => definers.get(name) ?? [])
        .filter((parent) => parent !== id);

    parents.set(
      id,
      [...new Set(direct)].filter((parent) => present.has(parent)),
    );
  }

  const children = new Map<string, Array<string>>(order.map((id) => [id, []]));

  for (const id of order) {
    for (const parent of parents.get(id) ?? []) {
      children.get(parent)?.push(id);
    }
  }

  const components = stronglyConnected(order, children);
  const componentOf = new Map<string, number>();

  for (const [index, component] of components.entries()) {
    for (const id of component) {
      componentOf.set(id, index);
    }
  }

  // Tarjan's algorithm emits components in reverse topological order, so walking
  // backwards visits every parent component before its children.
  const depth = new Map<number, number>();

  for (let index = components.length - 1; index >= 0; index--) {
    let layer = 0;

    for (const id of components[index] ?? []) {
      for (const parent of parents.get(id) ?? []) {
        const other = componentOf.get(parent);

        if (other !== undefined && other !== index) {
          layer = Math.max(layer, (depth.get(other) ?? 0) + 1);
        }
      }
    }

    depth.set(index, layer);
  }

  const position = new Map(order.map((id, index) => [id, index]));
  const cyclic = new Set<string>();
  const cycles: Array<ReadonlyArray<string>> = [];

  for (const component of components) {
    const [only] = component;

    if (component.length > 1 || (only && parents.get(only)?.includes(only))) {
      for (const id of component) {
        cyclic.add(id);
      }
      cycles.push(
        [...component].sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0)),
      );
    }
  }

  cycles.sort(
    (a, b) => (position.get(a[0] ?? "") ?? 0) - (position.get(b[0] ?? "") ?? 0),
  );

  const nodes = order.map((id, index): Node => {
    const cell = cells[id];

    return {
      id,
      index,
      layer: depth.get(componentOf.get(id) ?? -1) ?? 0,
      defs: cell?.defs ?? [],
      refs: cell?.refs ?? [],
      parents: parents.get(id) ?? [],
      children: children.get(id) ?? [],
      diagnostics: cell?.diagnostics ?? [],
      cyclic: cyclic.has(id),
    };
  });

  const edges = nodes.flatMap((node) => {
    const refs = new Set(node.refs);
    return node.parents.map((parent): Edge => {
      return {
        from: parent,
        to: node.id,
        names: (cells[parent]?.defs ?? []).filter((name) => refs.has(name)),
        cyclic: componentOf.get(parent) === componentOf.get(node.id),
      };
    });
  });

  const layers: Array<Array<string>> = [];

  for (const node of nodes) {
    (layers[node.layer] ??= []).push(node.id);
  }

  return {
    nodes,
    edges,
    layers: Array.from(layers, (layer) => layer ?? []),
    cycles,
    roots: nodes.flatMap((node) => (node.parents.length === 0 ? [node.id] : [])),
    leaves: nodes.flatMap((node) => (node.children.length === 0 ? [node.id] : [])),
  };
}

/** Tarjan's strongly connected components, iterative so deep notebooks cannot overflow. */
function stronglyConnected(
  order: ReadonlyArray<string>,
  children: ReadonlyMap<string, ReadonlyArray<string>>,
): Array<Array<string>> {
  interface Vertex {
    id: string;
    index: number;
    low: number;
    stacked: boolean;
  }
  const visited = new Map<string, Vertex>();
  const stack: Array<Vertex> = [];
  const components: Array<Array<string>> = [];

  const discover = (id: string) => {
    const index = visited.size;
    const vertex = { id, index, low: index, stacked: true };
    visited.set(id, vertex);
    stack.push(vertex);
    return { vertex, edges: (children.get(id) ?? []).values() };
  };

  for (const start of order) {
    if (visited.has(start)) {
      continue;
    }
    const work = [discover(start)];
    for (let frame = work.at(-1); frame; frame = work.at(-1)) {
      const { vertex } = frame;
      const edge = frame.edges.next();
      if (!edge.done) {
        const child = visited.get(edge.value);
        if (!child) {
          work.push(discover(edge.value));
        } else if (child.stacked) {
          vertex.low = Math.min(vertex.low, child.index);
        }
        continue;
      }

      work.pop();
      const parent = work.at(-1)?.vertex;
      if (parent) {
        parent.low = Math.min(parent.low, vertex.low);
      }
      if (vertex.low === vertex.index) {
        const component: Array<string> = [];
        for (;;) {
          const member = stack.pop();
          if (!member) {
            throw new Error("Incomplete graph component");
          }
          member.stacked = false;
          component.push(member.id);
          if (member === vertex) {
            break;
          }
        }
        components.push(component);
      }
    }
  }

  return components;
}
