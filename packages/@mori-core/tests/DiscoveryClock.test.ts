/** A host's record after somebody set the clock, which moves the start `ps` reports. */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import * as Discovery from "../src/Discovery.ts";
import * as Processes from "../src/internal/processes.ts";

vi.mock("../src/internal/processes.ts", async (load) => ({
  ...(await load<typeof Processes>()),
  starts: vi.fn(),
}));

it.effect("says when its process started by the clock as it is now", () =>
  Effect.gen(function* () {
    const stateDir = yield* Effect.acquireRelease(
      Effect.promise(() =>
        NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-clock-")),
      ),
      (path) => Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
    );
    const start = Date.parse("2026-01-01T00:00:00.000Z");
    const now = Date.now;
    let moved = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now() + moved);
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.restoreAllMocks()));
    vi.mocked(Processes.starts).mockImplementation(
      async ([pid]) => new Map([[pid ?? 0, start + moved]]),
    );
    const { path } = yield* Discovery.publish({
      url: "http://127.0.0.1:2718/api/marimo/v1",
      token: "secret",
      stateDir,
    });
    moved = 5000;
    yield* TestClock.adjust("5 seconds");
    yield* Effect.promise(() =>
      vi.waitFor(async () => {
        expect(JSON.parse(await NodeFs.readFile(path, "utf8"))).toMatchObject({
          process: { started_at: "2026-01-01T00:00:05.000Z" },
        });
      }),
    );
    // One question to `ps` at the start and one after the clock moved.
    yield* TestClock.adjust("20 seconds");
    expect(Processes.starts).toHaveBeenCalledTimes(2);
  }).pipe(Effect.scoped),
);
