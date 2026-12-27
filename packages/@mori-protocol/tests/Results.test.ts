import { expect, it } from "vite-plus/test";
import * as Results from "../src/extensions/results.ts";

const text = "$120,000";

it.each([
  ["most", "proven", "The most Each month can reach is $120,000"],
  ["most", "tried", "Found nothing above $120,000"],
  ["least", "proven", "The least Each month can reach is $120,000"],
  ["least", "tried", "Found nothing below $120,000"],
  ["closest", "proven", "$120,000 is the closest Each month can reach"],
  ["closest", "tried", "Found nothing closer than $120,000"],
  ["closest", "rushed", "Time ran out. The closest so far is $120,000"],
  ["most", "rushed", "Time ran out. The closest so far is $120,000"],
] as const)(
  "says of the %s result, %s, only what it stands for",
  (kind, shown, said) => {
    expect(Results.say({ kind, shown, text }, "Each month")).toBe(said);
  },
);

it.each([
  ["proven", "Each month does not change this result"],
  ["tried", "Found no value of Each month that changes this result"],
] as const)("says of an unrelated input, %s, only what was tried", (shown, said) => {
  expect(Results.say({ kind: "unrelated", shown }, "Each month")).toBe(said);
});
