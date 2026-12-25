import { describe, expect, it } from "@effect/vitest";
import { share } from "../src/internal/share.ts";

/** A record whose notes may be missing or present without a value. */
interface Noted {
  readonly a: number;
  readonly b?: undefined;
  readonly c?: undefined;
}

describe("share", () => {
  it("returns the earlier value when nothing changed", () => {
    const earlier = { cells: [{ id: "a", tags: ["x"], at: Number.NaN }], note: null };

    expect(share(earlier, structuredClone(earlier))).toBe(earlier);
  });

  it("follows records by id when one is added, moved or removed", () => {
    const earlier = [
      { id: "a", value: 1 },
      { id: "b", value: 2 },
      { id: "c", value: 3 },
    ];
    const later = share(earlier, [
      { id: "new", value: 0 },
      { id: "c", value: 3 },
      { id: "a", value: 9 },
    ]);

    expect(later).toEqual([
      { id: "new", value: 0 },
      { id: "c", value: 3 },
      { id: "a", value: 9 },
    ]);
    expect(later[1]).toBe(earlier[2]);
  });

  it("tells a missing key from an undefined one, and a removed key from a kept one", () => {
    const earlier: Noted = {
      a: 1,
      b: undefined,
    };

    expect(Object.keys(share(earlier, { a: 1, c: undefined }))).toEqual(["a", "c"]);
    expect(Object.keys(share(earlier, { a: 1 }))).toEqual(["a"]);
  });

  it("keeps a key named __proto__ as a key", () => {
    const later = share({}, JSON.parse('{"__proto__":{"id":"x"},"b":1}'));

    expect(Object.keys(later)).toEqual(["__proto__", "b"]);
    expect(Object.getPrototypeOf(later)).toBe(Object.prototype);
  });

  it("leaves values it does not know as they came", () => {
    const next = { at: new Date(0), size: new Map([["a", 1]]) };
    const shared = share({ at: new Date(0), size: new Map([["a", 1]]) }, next);

    expect(shared.at).toBe(next.at);
    expect(shared.size).toBe(next.size);
  });
});
