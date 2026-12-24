/** A document that stops while it opens, as when a signal ends a host that starts. */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { Effect, Fiber } from "effect";
import { afterEach, expect, it, vi } from "vite-plus/test";
import * as DuckDbBackend from "../src/DuckDbBackend.ts";

afterEach(() => vi.restoreAllMocks());

it("closes the database only once the catalog query has ended", async () => {
  const directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-open-"));
  const steps: Array<string> = [];
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const query = DuckDBConnection.prototype.runAndReadAll;
  vi.spyOn(DuckDBConnection.prototype, "runAndReadAll").mockImplementation(
    async function (this: DuckDBConnection, ...args: Parameters<typeof query>) {
      started.resolve();
      await gate.promise;
      const reader = await query.apply(this, args);
      steps.push("read");
      return reader;
    },
  );
  const close = DuckDBInstance.prototype.closeSync;
  vi.spyOn(DuckDBInstance.prototype, "closeSync").mockImplementation(function (
    this: DuckDBInstance,
  ) {
    steps.push("closed");
    close.call(this);
  });

  try {
    const opening = Effect.runFork(
      Effect.scoped(DuckDbBackend.open(NodePath.join(directory, "a.duckdb"), true)),
    );
    await started.promise;
    const stopped = Effect.runPromise(Fiber.interrupt(opening));
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(steps).not.toContain("closed");
    gate.resolve();
    await stopped;
    expect(steps.at(-1)).toBe("closed");
    expect(steps).toContain("read");
  } finally {
    gate.resolve();
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
});
