/**
 * A scratch SQLite database in a temporary folder that shares no memory between
 * processes, where SQLite keeps no write-ahead log and says so in its answer alone.
 */
import type * as Sqlite from "node:sqlite";
import { expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { vi } from "vite-plus/test";
import { start } from "./session.ts";

vi.mock("node:sqlite", async (importOriginal) => {
  const actual = await importOriginal<typeof Sqlite>();

  return {
    ...actual,
    DatabaseSync: class extends actual.DatabaseSync {
      override prepare(sql: string) {
        return super.prepare(
          sql === "PRAGMA journal_mode = WAL" ? "PRAGMA journal_mode" : sql,
        );
      }
    },
  };
});

it.live("runs its cells beside a client that lists its tables", () =>
  Effect.gen(function* () {
    const s = yield* start(
      "sqlite",
      {
        made: "CREATE TABLE t(x)",
        fill: "INSERT INTO t WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 60000) SELECT i FROM r",
      },
      { onCellChange: "lazy" },
    );
    yield* s.run("made");
    let listed = 0;
    const listing = yield* Effect.forkChild(
      s.driver.inspect.pipe(
        Effect.andThen(
          Effect.sync(() => {
            listed += 1;
          }),
        ),
        Effect.andThen(Effect.sleep(2)),
        Effect.forever,
      ),
    );
    for (let i = 0; i < 15; i++) {
      expect((yield* s.run("fill")).outcome).toBe("succeeded");
    }
    // A listing that failed would have ended the fiber.
    expect(listing.pollUnsafe()).toBeUndefined();
    expect(listed).toBeGreaterThan(10);
    yield* Fiber.interrupt(listing);
  }).pipe(Effect.scoped),
);
