import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Verify from "./verify.ts";

describe("header", () => {
  it("reads each covered file with its recorded fingerprint", () => {
    const source = [
      "/**",
      " * Run dispatch.",
      " *",
      " * @covers packages/@mori-core/src/Notebook.ts 0123456789abcdef",
      " * @covers packages/@mori-core/src/internal/executions.ts",
      " * @module",
      " */",
    ].join("\n");

    expect(Verify.header(source)).toEqual([
      { file: "packages/@mori-core/src/Notebook.ts", fingerprint: "0123456789abcdef" },
      {
        file: "packages/@mori-core/src/internal/executions.ts",
        fingerprint: undefined,
      },
    ]);
  });
});

describe("drift", () => {
  let base: string;

  beforeEach(() => {
    base = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "mori-drift-"));
    NodeFs.writeFileSync(
      NodePath.join(base, "machine.ts"),
      "export const state = 1;\n",
    );
    NodeFs.writeFileSync(
      NodePath.join(base, "Machine.tla.ts"),
      "/**\n * A machine.\n *\n * @covers machine.ts\n * @module\n */\n",
    );
  });

  afterEach(() => {
    NodeFs.rmSync(base, { recursive: true, force: true });
  });

  it("asks for a fingerprint the spec does not record yet", () => {
    expect(Verify.drift("Machine.tla.ts", base)).toEqual([
      "machine.ts has no fingerprint. Check the spec against it, then run --sync.",
    ]);
  });

  it("finds nothing once the spec records the covered file as it is", () => {
    Verify.sync("Machine.tla.ts", base);

    expect(NodeFs.readFileSync(NodePath.join(base, "Machine.tla.ts"), "utf8")).toMatch(
      /@covers machine\.ts [0-9a-f]{16}\n/,
    );
    expect(Verify.drift("Machine.tla.ts", base)).toEqual([]);
  });

  it("names a covered file that changed since the spec was checked against it", () => {
    Verify.sync("Machine.tla.ts", base);
    NodeFs.writeFileSync(
      NodePath.join(base, "machine.ts"),
      "export const state = 2;\n",
    );

    expect(Verify.drift("Machine.tla.ts", base)).toEqual([
      "machine.ts changed since the spec was checked against it. Check the spec, then run --sync.",
    ]);
  });

  it("names a covered file that is gone", () => {
    Verify.sync("Machine.tla.ts", base);
    NodeFs.rmSync(NodePath.join(base, "machine.ts"));

    expect(Verify.drift("Machine.tla.ts", base)).toEqual(["machine.ts is gone"]);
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
