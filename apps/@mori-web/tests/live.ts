/**
 * One view in the whole app, on a document whose snapshots a test sends.
 *
 * @module
 */
import { HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import type * as View from "@mori/view/View";
import { Effect, Layer, Queue, Stream } from "effect";
import * as App from "../src/App.ts";
import { host, props } from "./host.ts";

/** The component of the instance at `path`, such as `RunLane` of `App/RunCard[r1]/RunLane[a]`. */
const nameOf = (path: string): string => {
  // A key can be JSON, with brackets of its own.
  const bare = path.replaceAll(/\[[^[\]]*\]/g, "");
  return bare === path ? (path.split("/").at(-1) ?? "") : nameOf(bare);
};

/** Opens `view` on `snapshot`, with `cell` selected. */
export const following = <R>(
  view: View.View<R>,
  snapshot: Snapshot.Snapshot,
  cell?: string,
) => {
  const url = `/h/py/n/n1?panes=${view.id}${cell === undefined ? "" : `&cell=${cell}`}`;
  const served = host(url, snapshot);
  let stream: Queue.Queue<Snapshot.Snapshot> | undefined;
  const live = Notebook.Live.toLayer(() =>
    Stream.unwrap(
      Effect.gen(function* () {
        stream = yield* Queue.make<Snapshot.Snapshot>();
        yield* Queue.offer(stream, snapshot);
        return Stream.fromQueue(stream);
      }),
    ),
  );
  // Nothing answers there, and no test here reads the rows of a table.
  const gateway = Gateway.layer({ origin: "http://127.0.0.1:9" });
  const layer = Layer.provideMerge(Layer.merge(live, gateway), served.layer);
  const Web = App.makeNoDeps<View.Requirements<View.View<R>>>([view]);

  return {
    layer,
    sent: served.sent,
    open: Effect.map(HtmlPlay.make(Web, props), (play) => ({
      play,
      /** Sends the next snapshot, as an event of the host does. */
      show: (next: Snapshot.Snapshot) =>
        Effect.suspend(() =>
          stream === undefined
            ? Effect.die("Nothing follows the document")
            : Queue.offer(stream, next),
        ),
      /** How many instances of each component the page drew as it opened. */
      mounted: Effect.map(TestHost.settle, () => {
        const count = new Map<string, number>();
        for (const entry of play.root.log()) {
          if (entry._tag === "Mounted") {
            const name = nameOf(entry.path);
            count.set(name, (count.get(name) ?? 0) + 1);
          }
        }
        return count;
      }),
      /** How many instances of each component a step of the test drew or drew again. */
      drawn: <E, S>(step: Effect.Effect<unknown, E, S>) =>
        Effect.gen(function* () {
          const before = play.root.log().at(-1)?.seq ?? 0;
          yield* step;
          yield* TestHost.settle;
          const count = new Map<string, number>();
          for (const entry of play.root.log()) {
            if (
              entry.seq > before &&
              (entry._tag === "Mounted" || entry._tag === "PropsChanged")
            ) {
              const name = nameOf(entry.path);
              count.set(name, (count.get(name) ?? 0) + 1);
            }
          }
          return count;
        }),
    })),
  };
};

/** The execution of the cell at `index` in the run numbered `run`. */
const execution = (run: number, index: number): Snapshot.Execution => ({
  id: `r${run}-c${index}`,
  cell: `c${index}`,
  run: `r${run}`,
  engine: null,
  reads: [],
  status: "completed",
  outcome: "succeeded",
  createdAt: run * 1000 + index,
  startedAt: run * 1000 + index,
  completedAt: run * 1000 + index + 1,
});

/** A document of `cells` cells in chains of ten, run `runs` times, with every result kept. */
export const busy = (
  base: Snapshot.Snapshot,
  cells: number,
  runs: number,
): Snapshot.Snapshot => {
  const [first] = base.cells;
  if (first === undefined) {
    throw new Error("Expected a cell to copy");
  }
  const ids = Array.from({ length: cells }, (_, index) => `c${index}`);

  return {
    ...base,
    cells: ids.map((id, index) => ({
      ...first,
      id,
      index,
      label: id,
      defs: [id],
      refs: index % 10 === 0 ? [] : [`c${index - 1}`],
      parents: index % 10 === 0 ? [] : [`c${index - 1}`],
      children: index % 10 === 9 ? [] : [`c${index + 1}`],
      status: "current",
      execution: `r${runs}-${id}`,
      output: { mimetype: "text/plain", data: `value of ${id}` },
    })),
    edges: [],
    runs: Array.from({ length: runs }, (_, at) => {
      const run = runs - at;
      return {
        id: `r${run}`,
        origin: "cells",
        cells: ids,
        status: "completed",
        outcome: "succeeded",
        message: null,
        createdAt: run * 1000,
        startedAt: run * 1000,
        completedAt: run * 1000 + cells,
        executions: ids.map((id) => `r${run}-${id}`),
        segments: [],
        requests: [],
      };
    }),
    executions: Array.from({ length: runs }, (_, at) =>
      ids.map((_, index) => execution(runs - at, index)),
    ).flat(),
    variables: ids.map((id) => ({
      id: `v-${id}`,
      name: id,
      cell: id,
      execution: `r${runs}-${id}`,
      revision: `r${runs}-${id}:0`,
      update: 0,
      type: "int",
      preview: "1",
    })),
  };
};
