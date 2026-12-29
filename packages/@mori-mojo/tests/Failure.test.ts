import { describe, expect, it } from "@effect/vitest";
import * as Failure from "../src/internal/failure.ts";

const cell = "/private/tmp/some place/__mori_u_1a2b.mojo";
const library = "Mojo/stdlib/std/collections/list.mojo";
const lost = "so the values of all cells are gone";

describe("a failure", () => {
  it("has the line of the cell's code and never its path", () => {
    expect(
      Failure.raised(`At ${cell}:12:3: AssertionError: 1 is not 2\nwith more`),
    ).toEqual({ name: "AssertionError", message: "1 is not 2\nwith more", line: 12 });
    const written = `one\nAt: ${cell}:7:2: Assert Error: no`;

    expect(Failure.crashed(written, "SIGTRAP", (line) => line - 5)).toBe(
      `Line 2: no\nThe program ended, ${lost}`,
    );
  });

  it("has no line when the code of a library failed", () => {
    const written = `ABORT: ${library}:40:9: empty`;

    expect(Failure.crashed(written, "SIGTRAP", () => 1)).toBe(
      `empty\nThe program ended, ${lost}`,
    );
  });

  it("names the signal and the last output when the program gave no reason", () => {
    expect(Failure.crashed("one\ntwo\n", "SIGSEGV")).toBe(
      `The program ended with SIGSEGV, ${lost}\nIt last wrote: two`,
    );
    expect(Failure.crashed("", "SIGSEGV")).toBe(
      `The program ended with SIGSEGV, ${lost}`,
    );
  });
});

it("removes the places that Mojo writes from the output of a program", () => {
  const own = "At noon.mojo:1:2: tea\nAt /home/ann/noon.mojo:1:2: tea\n";
  const written = `${own}At: ${cell}:7:2: Assert Error: no\nAt: ${library}:40:9: Assert Error: empty\n`;

  expect(Failure.withoutPlaces(written)).toBe(
    `${own}Assert Error: no\nAssert Error: empty\n`,
  );
});
