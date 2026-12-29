/** A DuckDB session that closes while something still uses it. */
import { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { Effect, Exit, Scope } from "effect";
import { afterEach, expect, it, vi } from "vite-plus/test";
import * as DuckDbBackend from "../src/DuckDbBackend.ts";
import { setup } from "./host.ts";

afterEach(() => vi.restoreAllMocks());

/** Opens a session whose statements wait for `gate`, and records what reaches DuckDB. */
async function open(gate: Promise<void> = Promise.resolve()) {
  const scope = Scope.makeUnsafe();
  const db = await Effect.runPromise(
    DuckDbBackend.open(":memory:").pipe(Scope.provide(scope)),
  );
  const steps: Array<string> = [];
  const started = Promise.withResolvers<void>();

  const { prepare } = DuckDBConnection.prototype;
  vi.spyOn(DuckDBConnection.prototype, "prepare").mockImplementation(async function (
    this: DuckDBConnection,
    ...args: Parameters<typeof prepare>
  ) {
    steps.push("called");
    started.resolve();
    await gate;
    const statement = await prepare.apply(this, args);
    steps.push("answered");

    return statement;
  });
  for (const { prototype } of [DuckDBConnection, DuckDBInstance]) {
    const close = prototype.closeSync;
    vi.spyOn(prototype, "closeSync").mockImplementation(function (this: never) {
      steps.push("closed");
      close.call(this);
    });
  }

  return {
    db,
    steps,
    started: started.promise,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

it("closes the database once the statement in progress has ended", async () => {
  const gate = Promise.withResolvers<void>();
  const { db, steps, started, close } = await open(gate.promise);
  const running = Effect.runPromiseExit(db.execute("SELECT 1"));
  await started;

  const closing = close();
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  expect(steps).toEqual(["called"]);

  gate.resolve();
  await closing;
  expect(steps.slice(0, 3)).toEqual(["called", "answered", "closed"]);
  expect(Exit.isFailure(await running)).toBe(true);
});

it("refuses a statement once the session is closing", async () => {
  const { db, steps, close } = await open();
  await close();

  const { message } = await Effect.runPromise(Effect.flip(db.execute("SELECT 1")));

  expect(message).toBe("The database is closed");
  expect(steps).not.toContain("called");
});

it("leaves the database open under a statement that never ends", async () => {
  const { db, steps, started, close } = await open(new Promise(() => {}));
  const running = Effect.runFork(db.execute("SELECT 1"));
  await started;

  await close();

  expect(steps).toEqual(["called"]);
  expect(running.pollUnsafe()).toBeUndefined();
});

it("shows no error in a run that the end of its workspace stops", async () => {
  const s = await setup("duckdb");
  const outputs: Array<unknown> = [];
  const running = Promise.withResolvers<void>();
  const following = Scope.makeUnsafe();
  const { prepare } = DuckDBConnection.prototype;
  vi.spyOn(DuckDBConnection.prototype, "prepare").mockImplementation(function (
    this: DuckDBConnection,
    sql,
  ) {
    if (sql.includes("range(")) {
      running.resolve();
    }
    return prepare.call(this, sql);
  });
  await s.add("slow", "SELECT count(*) FROM range(1000000000000) t(i) WHERE i % 7 = 3");
  await s.add("after", "SELECT 1");
  await Effect.runPromise(
    s.sql.host
      .follow(s.handle.id, ({ event, data }) => {
        if (event === "output") {
          outputs.push(data);
        }
      })
      .pipe(Scope.provide(following)),
  );
  await s.notebook.run({ cells: [{ id: "slow" }, { id: "after" }] });
  await running.promise;

  await s.close();

  expect(outputs).toEqual([]);
  await Effect.runPromise(Scope.close(following, Exit.void));
});
