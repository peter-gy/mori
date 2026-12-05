import { describe, expect, it } from "@effect/vitest";
import { statusText } from "../src/Result.ts";

describe("statusText", () => {
  it.each([
    [{ status: "current", reason: null, residency: "live" }, "current"],
    [{ status: "current", reason: null, residency: "ended" }, "current · ended"],
    [{ status: "current", reason: null, residency: "restored" }, "current · restored"],
    [{ status: "outdated", reason: "replaced", residency: "live" }, "replaced"],
    [{ status: "outdated", reason: "edited", residency: "ended" }, "edited · ended"],
    [{ status: "failed", reason: null, residency: "restored" }, "failed · restored"],
    [{ status: "unexecuted", reason: null, residency: null }, "not run"],
  ] as const)("names %j as %s", (cell, text) => {
    expect(statusText(cell)).toBe(text);
  });
});
