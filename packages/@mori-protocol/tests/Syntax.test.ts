import { describe, expect, it } from "vite-plus/test";
import * as Syntax from "../src/extensions/syntax.ts";

const at = (line: number, start: number, end: number) => ({
  start: { line, character: start },
  end: { line, character: end },
});

const number = (code: string, range: Syntax.Parameter["range"], integer: boolean) => ({
  name: "x",
  range,
  literal: { kind: "number" as const, value: Number(code), integer },
});

describe("rewriting a declared literal", () => {
  it("keeps a whole value in its literal's form and refuses an unsafe integer", () => {
    const rate = number("0.5", at(1, 7, 10), false);
    const count = number("4", at(0, 4, 5), true);

    expect(Syntax.rewrite("# rate\nrate = 0.5", rate, 1)).toBe("# rate\nrate = 1.0");
    expect(Syntax.rewrite("n = 4", count, 3.125)).toBe("n = 3.125");
    expect(Syntax.rewrite("n = 4", count, 2 ** 53)).toBeUndefined();
    expect(Syntax.rewrite("n = 4", count, "four")).toBeUndefined();
  });

  it("spells booleans as declared and escapes text inside its quote", () => {
    expect(
      Syntax.rewrite(
        "on = False",
        {
          name: "on",
          range: at(0, 5, 10),
          literal: { kind: "boolean", value: false, spelling: ["False", "True"] },
        },
        true,
      ),
    ).toBe("on = True");
    expect(
      Syntax.rewrite(
        "local name = 'A'",
        {
          name: "name",
          range: at(0, 13, 16),
          literal: { kind: "text", value: "A", quote: "'" },
        },
        "O'Brien\nEU",
      ),
    ).toBe(String.raw`local name = 'O\'Brien\nEU'`);
  });

  it("refuses a literal whose range lies outside the code", () => {
    expect(Syntax.rewrite("x = 1", number("1", at(3, 0, 1), true), 2)).toBeUndefined();
  });
});

describe("embedded text", () => {
  const quoted = { quote: '"""', escapes: true, braces: true };

  it("decodes escapes and doubled braces and maps each offset to the source", () => {
    const source = String.raw`SELECT '{{a}}\n'`;
    const decoded = Syntax.decode(source, quoted);

    expect(decoded.text).toBe("SELECT '{a}\n'");
    expect(decoded.offsets[decoded.text.indexOf("a")]).toBe(source.indexOf("a"));
    expect(decoded.offsets.at(-1)).toBe(source.length);
  });

  it("encodes text so that it decodes back", () => {
    const text = 'SELECT "{x}" """\\';

    expect(Syntax.decode(Syntax.encode(text, quoted), quoted).text).toBe(text);
    expect(Syntax.encode(text, null)).toBe(text);
  });
});
