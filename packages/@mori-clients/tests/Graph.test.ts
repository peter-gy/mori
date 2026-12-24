/** The graph clients draw, over every graph of four cells. */
import { expect, it } from "vite-plus/test";
import * as Graph from "../src/Graph.ts";

it("puts every cell in one layer, below what it reads, and a cycle in one", () => {
  const ids = ["a", "b", "c", "d"];
  const pairs = ids.flatMap((from) => ids.map((to) => [from, to] as const));
  const wrong: Array<unknown> = [];

  for (let bits = 0; bits < 2 ** pairs.length; bits++) {
    const reads = pairs.filter((_, at) => (bits & (1 << at)) !== 0);
    const parentsOf = (id: string) =>
      reads.flatMap(([from, to]) => (to === id ? [from] : []));
    const { nodes, edges, layers, cycles } = Graph.build(ids, {
      notebook_id: "n1",
      document_etag: "d1",
      cells: Object.fromEntries(
        ids.map((id) => [
          id,
          { defs: [id], refs: parentsOf(id), parents: parentsOf(id), diagnostics: [] },
        ]),
      ),
    });
    const layerOf = (id: string) => nodes.find((node) => node.id === id)?.layer ?? -1;
    const above = new Map(
      ids.map((id) => {
        const found = new Set(parentsOf(id));

        for (const parent of found) {
          for (const next of parentsOf(parent)) {
            found.add(next);
          }
        }
        return [id, found];
      }),
    );
    const cyclic = ids.filter((id) => above.get(id)?.has(id));

    if (
      layers.some((layer) => layer.length === 0) ||
      layers.flat().toSorted().join() !== ids.join() ||
      cycles.flat().toSorted().join() !== cyclic.join() ||
      edges.length !== reads.length ||
      edges.some(({ from, to, cyclic: closes, names }) => {
        const isCycle = above.get(from)?.has(to) === true;

        return (
          closes !== isCycle ||
          names.join() !== from ||
          (isCycle ? layerOf(from) !== layerOf(to) : layerOf(from) >= layerOf(to))
        );
      })
    ) {
      wrong.push({ reads, layers, cycles });
    }
  }
  expect(wrong.slice(0, 1)).toEqual([]);
});
