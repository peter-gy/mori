/** What the readers of an import do as its value changes. */
import * as Vitest from "@effect/vitest";
import { cellFile, open, result } from "@mori/core/testing/Served";
import * as Transfer from "@mori/core/Transfer";
import { Effect, Result } from "effect";
import { implementation } from "../src/host.ts";

Vitest.it("judges the readers of an import by the value it holds now", async () => {
  let rows: ReadonlyArray<unknown> = [];
  const served = await open(
    implementation,
    {
      "a.cpp": cellFile("//")({
        rows: 'auto rows = mori::load("rows");',
        sum: "double total = 0;\nfor (auto& row : rows) total += row.x;\ntotal",
      }),
    },
    {
      spool: {
        load: () =>
          Effect.sync(() => Result.getOrThrow(Transfer.encode(rows, 1024 * 1024))),
      },
    },
  );

  Vitest.onTestFinished(served.close);
  const living = await served.notebook("a.cpp");

  await living.start();
  for (const [value, ends] of [
    [2, "succeeded"],
    [null, "failed"],
    [3, "succeeded"],
  ] as const) {
    rows = [{ x: 1 }, { x: value }];
    await living.run("rows");
    Vitest.expect(result(await living.state(), "sum").outcome?.kind).toBe(ends);
  }
});
