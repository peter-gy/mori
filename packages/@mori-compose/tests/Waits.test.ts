import { describe, expect, it } from "vite-plus/test";
import * as Waits from "../src/internal/waits.ts";

const wait = (waiter: string, source: string, name: string): Waits.Wait => ({
  waiter,
  source,
  label: `${source}.mori`,
  names: [name],
  cycle: null,
});

describe("the waits between notebooks", () => {
  const waits = [wait("a", "b", "y"), wait("b", "c", "z")];

  it("finds a source that waits for the reader through other notebooks", () => {
    expect(Waits.path(waits, "a", "c")).toEqual(waits);
    expect(Waits.path(waits, "c", "a")).toBeNull();
    expect(Waits.path(waits, "a", "a")).toEqual([]);
  });

  it("explains a refusal around the whole cycle", () => {
    expect(Waits.explain(wait("c", "a", "x"), waits)).toBe(
      "c.mori waits for x from a.mori, a.mori waits for y from b.mori, and b.mori waits for z from c.mori, so none of them can finish. Run the cell that binds x in a.mori first.",
    );
  });
});
