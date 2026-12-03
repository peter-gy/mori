import { describe, expect, it } from "@effect/vitest";
import * as Verify from "./verify.ts";

describe("header", () => {
  it("reads the covered files and the sync commit of a spec", () => {
    const source = [
      "/**",
      " * Run dispatch.",
      " *",
      " * @covers packages/@mori-core/src/Notebook.ts",
      " * @covers packages/@mori-core/src/internal/executions.ts",
      " * @sync 6f5c55d",
      " * @module",
      " */",
    ].join("\n");

    expect(Verify.header(source)).toEqual({
      covers: [
        "packages/@mori-core/src/Notebook.ts",
        "packages/@mori-core/src/internal/executions.ts",
      ],
      sync: "6f5c55d",
    });
  });

  it("leaves the sync commit out when a spec names none", () => {
    expect(Verify.header("/** @covers a.ts */").sync).toBeUndefined();
  });
});

// tla-ts compiles each spec with the TypeScript compiler, which takes seconds on a
// loaded machine.
describe("check", { timeout: 60_000 }, () => {
  it("passes a spec whose every reachable state keeps its rules", async () => {
    const outcome = await Verify.check("scripts/fixtures/Lamp.tla.ts");

    expect(outcome).toMatchObject({ status: "success", rule: undefined, steps: [] });
    expect(outcome.distinct).toBe(3);
  });

  it("reports the rule a spec breaks with the steps that break it", async () => {
    const outcome = await Verify.check("scripts/fixtures/LooseLamp.tla.ts");

    expect(outcome.status).toBe("invariant-violation");
    expect(outcome.rule).toBe("onlyLitWhilePlugged");
    expect(outcome.steps.map((step) => step.action)).toEqual([
      "init",
      "plug",
      "press",
      "unplug",
    ]);
    expect(outcome.steps.at(-1)?.changed).toEqual(["plugged = FALSE"]);
  });
});

describe("specs", () => {
  it("lists every tracked spec outside the fixtures", () => {
    const listed = Verify.specs([]);

    expect(listed.length).toBeGreaterThan(0);
    expect(
      listed.every((file) =>
        /^(apps|packages)\/[^/]+\/specs\/\w+\.tla\.ts$/.test(file),
      ),
    ).toBe(true);
  });
});
