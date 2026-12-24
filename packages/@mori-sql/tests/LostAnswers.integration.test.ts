/**
 * A SQLite process that ends right after it committed, before Mori hears of it. The
 * answer that would tell is dropped, and the process killed in its place.
 */
import type * as Child from "node:child_process";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vite-plus/test";
import { start } from "./session.ts";

const lost = vi.hoisted(() => ({ next: false }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof Child>();

  return {
    ...actual,
    fork: (...args: Parameters<typeof actual.fork>) => {
      const child = actual.fork(...args);
      const emit = child.emit.bind(child);

      child.emit = (event: string | symbol, ...values: Array<unknown>) => {
        const [answer] = values;
        if (
          event === "message" &&
          lost.next &&
          JSON.stringify(answer).includes('"session"')
        ) {
          lost.next = false;
          child.kill("SIGKILL");
          return true;
        }
        return emit(event, ...values);
      };
      return child;
    },
  };
});

const cells = {
  made: "CREATE TABLE t(x INTEGER)",
  reader: "SELECT count(*) AS n FROM t",
};

it.live("outdates the readers of a table whose write was never answered", () =>
  Effect.gen(function* () {
    const s = yield* start("sqlite", cells);
    yield* s.run("made");
    s.edit({ ...cells, writer: "INSERT INTO t VALUES (1)" });
    lost.next = true;
    expect((yield* s.run("writer")).outcome).toBe("failed");

    expect(s.current("reader")).toBe(false);
    s.edit(cells);
    yield* s.run("reader");
    expect((yield* s.read("reader"))?.first).toBe("1");
  }).pipe(Effect.scoped),
);

it.live("outdates them for a COMMIT that was never answered", () =>
  Effect.gen(function* () {
    let armed = false;
    const s = yield* start("sqlite", cells, {
      wrap: (driver) => ({
        ...driver,
        execute: (sql, revision) =>
          Effect.suspend(() => {
            lost.next = armed && sql === "COMMIT";
            return driver.execute(sql, revision);
          }),
      }),
    });
    yield* s.run("made");
    armed = true;
    // Nobody was told of the change yet, since the cell did not end.
    s.edit({
      ...cells,
      writer: "INSERT INTO t VALUES (1); INSERT INTO t VALUES (2)",
    });
    expect((yield* s.run("writer")).outcome).toBe("failed");

    expect(s.current("reader")).toBe(false);
    s.edit(cells);
    yield* s.run("reader");
    expect((yield* s.read("reader"))?.first).toBe("2");
  }).pipe(Effect.scoped),
);
