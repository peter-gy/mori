import { expect, it } from "@effect/vitest";
import * as Memo from "../src/Memo.ts";

const counted = (limits?: Memo.Limits) => {
  const read: Array<string> = [];
  const memo = Memo.byText((text) => {
    read.push(text);
    return { length: text.length };
  }, limits);

  return { read, memo };
};

it("reads a text once and hands every caller the same value", () => {
  const { read, memo } = counted();

  expect(memo("abc")).toBe(memo("abc"));
  expect(memo("abc")).toEqual({ length: 3 });
  expect(read).toEqual(["abc"]);
});

it("forgets the text asked for longest ago once it holds too many", () => {
  const { read, memo } = counted({ texts: 2 });

  memo("a");
  memo("b");
  memo("a");
  memo("c");
  memo("a");
  memo("b");

  expect(read).toEqual(["a", "b", "c", "b"]);
});

it("keeps no more characters than its limit", () => {
  const { read, memo } = counted({ characters: 10 });

  memo("123456");
  memo("abcdef");
  memo("abcdef");
  memo("123456");
  memo("longer than ten characters");
  memo("123456");

  expect(read).toEqual([
    "123456",
    "abcdef",
    "123456",
    "longer than ten characters",
    "123456",
  ]);
});

/** A revision of a cell of 100 kB. */
const large = (revision: number) => `${revision}:`.padEnd(100_000, "x");

it("lets the revisions of a large cell go and keeps a thousand small cells", () => {
  const { read, memo } = counted();
  const small = Array.from({ length: 1000 }, (_, i) => `SELECT ${i} AS a FROM cells`);

  for (let revision = 0; revision < 50; revision++) {
    memo(large(revision));
  }
  read.length = 0;

  for (let revision = 49; revision >= 0; revision--) {
    memo(large(revision));
  }
  expect(50 - read.length).toBeLessThanOrEqual(5);

  small.forEach(memo);
  read.length = 0;
  small.forEach(memo);
  expect(read).toEqual([]);
});

it("remembers the newest text however long it is", () => {
  const { read, memo } = counted({ characters: 10 });

  memo("longer than ten characters");
  memo("longer than ten characters");

  expect(read).toEqual(["longer than ten characters"]);
});

it("reads a text again after a reading that threw", () => {
  let calls = 0;
  const memo = Memo.byText((text) => {
    calls += 1;
    if (calls === 1) {
      throw new Error("not yet");
    }
    return text;
  });

  expect(() => memo("a")).toThrow("not yet");
  expect(memo("a")).toBe("a");
});
