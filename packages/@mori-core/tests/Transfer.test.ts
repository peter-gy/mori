import { describe, expect, it } from "@effect/vitest";
import { Result } from "effect";
import * as Transfer from "../src/Transfer.ts";

const refusal = (value: unknown, limit = 1024) => {
  const encoded = Transfer.encode(value, limit);

  return Result.isFailure(encoded) ? encoded.failure : undefined;
};

describe("encode", () => {
  it("writes plain values as compact JSON", () => {
    expect(
      Transfer.encode(
        { tier: "premium", counts: [1, 2.5, null, true], nested: { a: [] } },
        1024,
      ),
    ).toEqual(
      Result.succeed('{"tier":"premium","counts":[1,2.5,null,true],"nested":{"a":[]}}'),
    );
    expect(Transfer.encode(9_007_199_254_740_991n, 1024)).toEqual(
      Result.succeed("9007199254740991"),
    );
  });

  it("refuses values that would not read back as the same value, naming where they are", () => {
    expect(refusal({ rows: new Map() })).toBe(
      "$.rows is a Map, so convert it with Object.fromEntries",
    );
    expect(refusal([new Date(0)])).toBe(
      "$[0] is a Date, so convert it with toISOString()",
    );
    expect(refusal({ "a b": Number.NaN })).toBe(
      '$["a b"] is NaN, which JSON cannot hold',
    );
    expect(refusal(2n ** 53n)).toBe(
      "$ is an integer beyond ±(2⁵³ − 1), so convert it to a string",
    );
    expect(refusal([-(2n ** 53n)])).toContain("$[0] is an integer beyond");
    expect(refusal({ missing: undefined })).toBe(
      "$.missing is undefined, which JSON cannot hold",
    );
    // Assigning past the end leaves a hole, as `[1, , 3]` does.
    const sparse: Array<number> = [1];
    sparse[2] = 3;
    expect(refusal(sparse)).toBe("$ has a hole at index 1");
    expect(refusal(new (class Point {})())).toContain("not a plain object");
  });

  it("refuses a value that contains itself or nests too deeply", () => {
    interface Node {
      self?: Node;
    }
    interface Nested {
      readonly inner: Nested | null;
    }
    const cycle: Node = {};
    cycle.self = cycle;
    let deep: Nested = { inner: null };

    for (let level = 0; level < Transfer.depth; level++) {
      deep = { inner: deep };
    }

    expect(refusal(cycle)).toBe("$.self refers to a value that contains it");
    expect(refusal(deep)).toContain(`nests deeper than ${Transfer.depth} levels`);
  });

  it("stops at the byte limit", () => {
    expect(refusal("é".repeat(3), 6)).toBe(
      "The value is over the 6-byte transfer limit",
    );
    expect(Transfer.encode("é".repeat(2), 6)).toEqual(Result.succeed('"éé"'));
    // Two characters escape to twelve bytes, which the limit counts.
    expect(refusal("\u0001\u0001", 10)).toBe(
      "The value is over the 10-byte transfer limit",
    );
  });

  it("reads each field when it reaches it, so a refusal runs no later getter", () => {
    let read = false;
    const value = {
      first: "far longer than the limit",
      get later() {
        read = true;

        return 1;
      },
    };

    expect(refusal(value, 4)).toBe("The value is over the 4-byte transfer limit");
    expect(read).toBe(false);
  });

  it("reads one key's descriptor of a wide object whose first field passes the limit", () => {
    let visits = 0;
    const wide = new Proxy(
      Object.fromEntries(
        Array.from({ length: 64 }, (_, index) => [`k${index}`, "x".repeat(10)]),
      ),
      {
        getOwnPropertyDescriptor(target, key) {
          visits += 1;

          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      },
    );

    expect(refusal(wide, 4)).toBe("The value is over the 4-byte transfer limit");
    expect(visits).toBe(1);
  });

  it("refuses a symbol key instead of dropping its field", () => {
    expect(refusal({ [Symbol("hidden")]: 1, keep: 3 })).toBe(
      "$ has the symbol key Symbol(hidden), which JSON cannot hold",
    );
  });

  it("writes long strings exactly as JSON does, characters outside the basic plane included", () => {
    const text = "a".repeat(4095) + "🌲" + '"\n'.repeat(3000) + "\ud800";

    expect(Transfer.encode({ text }, 1024 ** 2)).toEqual(
      Result.succeed(JSON.stringify({ text })),
    );
  });
});

describe("decode", () => {
  it("reads JSON a producer could have written", () => {
    expect(Transfer.decode('{"a":[1,2]}')).toEqual(Result.succeed({ a: [1, 2] }));
  });

  it("carries a double of any size as one, which a large integer is not", () => {
    const doubles = [1e300, 1e17, -(2 ** 53), 2 ** 60, 2 ** 53 - 1];
    const text = Result.getOrThrow(Transfer.encode(doubles, 1024));

    expect(text).toBe(
      "[1e+300,1e+17,-9.007199254740992e+15,1.152921504606847e+18,9007199254740991]",
    );
    expect(Transfer.decode(text)).toEqual(Result.succeed(doubles));
    // Digits inside a string are no number.
    expect(Transfer.decode('{"id":"9007199254740993","n":1e17}')).toEqual(
      Result.succeed({ id: "9007199254740993", n: 1e17 }),
    );
    expect(Transfer.decode('[1e+17,{"id":100000000000000000}]')).toEqual(
      Result.fail("$[1].id is an integer beyond ±(2⁵³ − 1), so convert it to a string"),
    );
  });

  it("refuses incomplete JSON and numbers that lost their value", () => {
    expect(Transfer.decode('{"a":')).toEqual(
      Result.fail("The bytes are not complete JSON"),
    );
    expect(Transfer.decode("[9007199254740993]")).toEqual(
      Result.fail("$[0] is an integer beyond ±(2⁵³ − 1), so convert it to a string"),
    );
    expect(Transfer.decode("1e400")).toEqual(
      Result.fail("$ is Infinity, which JSON cannot hold"),
    );
  });
});
