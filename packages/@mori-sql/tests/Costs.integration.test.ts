import { DuckDBInstance } from "@duckdb/node-api";
import { expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import * as DuckDb from "../src/DuckDbBackend.ts";
import { liveSource } from "../src/internal/selectionSource.ts";

const page = { kind: "page", offset: 0, limit: 10 } as const;

it.live("keeps every result of a session in one database beside the notebook's", () =>
  Effect.gen(function* () {
    using create = vi.spyOn(DuckDBInstance, "create");
    const db = yield* DuckDb.open(":memory:", true);

    for (let i = 0; i < 20; i++) {
      const { relation } = yield* db.execute(`SELECT ${i} AS n`, `result-${i}`);

      if (relation === undefined) {
        return yield* Effect.die("Expected a retained relation");
      }
      expect(yield* db.queryRelation(relation, page)).toMatchObject({
        total: 1,
        rows: [[String(i)]],
      });
    }
    yield* db.releaseRelation("result-3");

    expect(create).toHaveBeenCalledTimes(2);
  }).pipe(Effect.scoped),
);

it.live("reads of a catalog only what a result can reach", () =>
  Effect.gen(function* () {
    const db = yield* DuckDb.open(":memory:", true);
    yield* db.execute("CREATE TABLE sales(price INT)");
    yield* db.execute("CREATE VIEW Cheap AS SELECT * FROM sales WHERE price < 5");
    yield* db.execute("CREATE VIEW best AS SELECT * FROM cheap LIMIT 3");

    for (let i = 0; i < 50; i++) {
      yield* db.execute(`CREATE VIEW other_${i} AS SELECT * FROM sales`);
    }
    const read: Array<ReadonlyArray<string>> = [];
    const live = yield* liveSource(
      "duckdb",
      { kind: "select", sql: "SELECT * FROM best" },
      {
        ...db,
        selectionSources: (names) =>
          Effect.tap(db.selectionSources(names), (found) =>
            Effect.sync(() => {
              read.push(found.map(({ reference }) => reference.at(-1) ?? ""));
            }),
          ),
      },
    );

    expect(live?.from).toContain("FROM best");
    expect(read).toEqual([["best"], ["Cheap"], ["sales"]]);
  }).pipe(Effect.scoped),
);
