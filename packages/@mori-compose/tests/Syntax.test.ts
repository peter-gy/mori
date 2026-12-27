import { describe, expect, it } from "@effect/vitest";
import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
import * as Syntax from "../src/Syntax.ts";

/** A host with a describer for JavaScript, and without the program R runs in. */
const syntax = Syntax.make(
  new Map([
    ["js", "javascript"],
    ["r", "r"],
  ]),
  new Map([
    ["js", (code) => ({ ...MarimoSyntax.describe(code), language: "javascript" })],
  ]),
);
const engine = (code: string) => syntax.describe(code).engine;

describe("the engine of a composite cell", () => {
  it("is the one its marker names, and Python for a cell without a marker", () => {
    expect(engine("%%js\nconst a = 1;")).toBe("js");
    expect(engine("%%python\na = 1")).toBe("python");
    expect(engine("a = 1")).toBe("python");
    expect(engine("%%md\n# Notes")).toBe("md");
    expect(engine("%%link ./a.mori\nb = b")).toBe("link");
  });

  it("stays the same when the host has no program for it", () => {
    expect(syntax.describe("%%r\na <- 1")).toMatchObject({
      engine: "r",
      language: "r",
    });
  });

  it.each(["%%Js\nconst a = 1;", "%%js;x\nconst a = 1;", "%%time\na = 1", "%%\na = 1"])(
    "is unknown for a marker that names none: %j",
    (code) => {
      expect(syntax.describe(code)).toMatchObject({
        engine: null,
        language: "plaintext",
        parameters: [],
      });
    },
  );
});
