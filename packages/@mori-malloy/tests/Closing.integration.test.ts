/** A Malloy notebook whose host stops while its runtime starts. */
import { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import * as Served from "@mori/core/testing/Served";
import { afterEach, expect, it, vi } from "@effect/vitest";
import { implementation } from "../src/host.ts";

afterEach(() => vi.restoreAllMocks());

it("closes the runtime's database once the query for its version has ended", async () => {
  const steps: Array<string> = [];
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const query = DuckDBConnection.prototype.runAndReadAll;
  vi.spyOn(DuckDBConnection.prototype, "runAndReadAll").mockImplementation(
    async function (this: DuckDBConnection, ...args: Parameters<typeof query>) {
      started.resolve();
      await gate.promise;
      const reader = await query.apply(this, args);
      steps.push("answered");

      return reader;
    },
  );
  for (const { prototype } of [DuckDBConnection, DuckDBInstance]) {
    const close = prototype.closeSync;
    vi.spyOn(prototype, "closeSync").mockImplementation(function (this: never) {
      steps.push("closed");
      close.call(this);
    });
  }
  const s = await Served.open(implementation, {
    "a.malloynb": '>>>malloy\nrun: duckdb.sql("SELECT 1 AS n") -> { select: * }\n',
  });
  const notebook = await s.notebook("a.malloynb");
  Served.data(await notebook.client.start());
  await started.promise;

  const closing = s.close();
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  expect(steps).toEqual([]);

  gate.resolve();
  await closing;
  expect(steps).toEqual(["answered", "closed", "closed"]);
});
