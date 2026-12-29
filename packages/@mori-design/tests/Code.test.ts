import { HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  CodeTokens,
  CodeTokensMessage,
  Color,
  codeHeight,
  languageOf,
  lineKeys,
} from "../src/Code.ts";
import { isLogo, logoLabel } from "../src/Logo.ts";
import { carry } from "../src/coloring.ts";
import type { Lines } from "../src/highlighter.ts";

const keywords = Locator.attr("class", "md-tok-keyword");

// The grammars load from chunks of their own. Loading them before a tree mounts keeps
// its Command within the few macrotasks `TestHost.settle` waits for a Promise.
const loaded = Effect.promise(async () => {
  const highlighter = await import("../src/highlighter.ts");
  await Promise.all([highlighter.load("sql"), highlighter.load("python")]);
});

describe("CodeTokens", () => {
  it.effect(
    "draws code as plain text until its colors arrive, and if they never do",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(CodeTokens, {
          code: "select 1",
          language: "sql",
        });

        s.expect(Locator.text("select 1"))
          .toExist()
          .expectExact(Color.make({ code: "select 1", language: "sql" }))
          .resolve(Color, CodeTokensMessage.FailedColor())
          .expect(Locator.text("select 1"))
          .toExist()
          .expect(keywords)
          .toBeAbsent();
      }),
  );

  it.effect("colors SQL keywords once Shiki and the grammar load", () =>
    Effect.gen(function* () {
      yield* loaded;
      const play = yield* HtmlPlay.make(CodeTokens, {
        code: "select total\nfrom orders",
        language: "sql",
      });

      yield* play.expect(keywords).toHaveCount(2);
      yield* play.expect(Locator.text("select", { exact: false })).toExist();
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())),
  );

  it.effect("colors the SQL in a marimo cell's mo.sql string, after its marker", () =>
    Effect.gen(function* () {
      yield* loaded;
      const play = yield* HtmlPlay.make(CodeTokens, {
        code: '%%python\nraw = mo.sql(\n    f"""\n    select 1\n    """\n)',
        language: "python",
      });

      yield* play.expect(Locator.attr("class", "md-tok-marker")).toHaveText("%%python");
      yield* play.expect(keywords).toHaveText("select");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())),
  );

  it.effect("colors Malloy statements and the SQL of a duckdb.sql source", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () =>
        (await import("../src/highlighter.ts")).load("malloy"),
      );
      const play = yield* HtmlPlay.make(CodeTokens, {
        code: 'source: recent is duckdb.sql("""select 1""")',
        language: "malloy",
      });

      // source, is, sql, and the embedded select
      yield* play.expect(keywords).toHaveCount(4);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())),
  );
  it.effect("colors R code and its composite marker", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () =>
        (await import("../src/highlighter.ts")).load("r"),
      );
      const play = yield* HtmlPlay.make(CodeTokens, {
        code: "%%r\nfit <- function(x) if (x > 0) x else 0",
        language: "r",
      });

      yield* play.expect(Locator.attr("class", "md-tok-marker")).toHaveText("%%r");
      yield* play.expect(keywords).toHaveCount(3);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer())),
  );

  it.effect(
    "colors Mojo code and its composite marker, and exposes the Mojo logo",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(languageOf("mojo"), "mojo");
        assert.strictEqual(isLogo("mojo"), true);
        assert.strictEqual(logoLabel("mojo"), "Mojo");
        yield* Effect.promise(async () =>
          (await import("../src/highlighter.ts")).load("mojo"),
        );
        const play = yield* HtmlPlay.make(CodeTokens, {
          code: "%%mojo\ncomptime N = 4\ndef scale(x: Int) -> Int:\n    var y = x * N\n    return y",
          language: "mojo",
        });

        yield* play.expect(Locator.attr("class", "md-tok-marker")).toHaveText("%%mojo");
        yield* play.expect(keywords).toHaveCount(4);
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer())),
  );
});

const kinds = (lines: Lines) =>
  lines.map((line) => line.map(({ kind }) => kind ?? "plain").join(" "));

describe("tokenize", () => {
  const highlighter = Effect.promise(async () => {
    const module = await import("../src/highlighter.ts");
    await module.load("python");
    return module;
  });
  it.effect("colors only the line a keystroke changed", () =>
    Effect.gen(function* () {
      const { tokenize } = yield* highlighter;
      const lines = Array.from({ length: 500 }, (_, at) => `total_${at} = ${at} + 1`);
      const before = tokenize(lines.join("\n"), "python");
      const after = tokenize(lines.with(250, "total_250 = 2").join("\n"), "python");
      const again = after.flatMap((line, at) =>
        line.every((token, index) => token === before[at]?.[index]) ? [] : [at],
      );

      assert.deepStrictEqual(again, [250]);
    }),
  );

  it.effect("colors what a Python string holds, and SQL keywords of two words", () =>
    Effect.gen(function* () {
      const { tokenize } = yield* highlighter;
      const of = (code: string, language: "python" | "sql", kind: string) =>
        tokenize(code, language)
          .flat()
          .filter((token) => token.kind === kind)
          .map(({ content }) => content.trim());

      assert.deepStrictEqual(of("a = 'two words'", "python", "string"), [
        "'two words'",
      ]);
      assert.deepStrictEqual(of("select a from t order by a", "sql", "keyword"), [
        "select",
        "from",
        "order by",
      ]);
    }),
  );

  it.effect(
    "colors the lines after a string that opens, and again once it closes",
    () =>
      Effect.gen(function* () {
        const { tokenize } = yield* highlighter;
        const rest = "\nx = 1\ny = 2";
        const plain = kinds(tokenize(`a = 0${rest}`, "python"));
        const open = kinds(tokenize(`a = """${rest}`, "python"));

        assert.deepStrictEqual(open.slice(1), ["string", "string"]);
        assert.notDeepEqual(plain.slice(1), open.slice(1));
        assert.deepStrictEqual(kinds(tokenize(`a = 0${rest}`, "python")), plain);
        assert.deepStrictEqual(
          kinds(tokenize(`a = """"""${rest}`, "python")).slice(1),
          plain.slice(1),
        );
      }),
  );
});

/** The code that lines draw. */
const text = (lines: Lines) =>
  lines.map((line) => line.map(({ content }) => content).join("")).join("\n");

describe("carry", () => {
  const before = {
    code: "select total\nfrom orders\nlimit 5",
    lines: [
      [
        { content: "select", kind: "keyword" },
        { content: " total", kind: undefined },
      ],
      [
        { content: "from", kind: "keyword" },
        { content: " orders", kind: undefined },
      ],
      [
        { content: "limit", kind: "keyword" },
        { content: " ", kind: undefined },
        { content: "5", kind: "number" },
      ],
    ],
  };
  it("keeps the colors around what was typed, and the lines it did not reach", () => {
    const code = "select total\nfrom new_orders\nlimit 5";
    const lines = carry(before, code);

    assert.strictEqual(text(lines), code);
    assert.strictEqual(lines[0], before.lines[0]);
    assert.strictEqual(lines[2], before.lines[2]);
    assert.deepStrictEqual(lines[1]?.[0], { content: "from", kind: "keyword" });
  });

  it("colors what continues a token like the token", () => {
    assert.deepStrictEqual(carry(before, before.code + "0")[2]?.at(-1), {
      content: "50",
      kind: "number",
    });
  });

  it("draws every edit of a small text as the text is", () => {
    // Every way to replace a part of the code, which covers joined and split lines.
    for (const typed of ["", "x", "\n", "a\nb", "tt"]) {
      for (let from = 0; from <= before.code.length; from++) {
        for (let to = from; to <= before.code.length; to++) {
          const code = before.code.slice(0, from) + typed + before.code.slice(to);
          assert.strictEqual(text(carry(before, code)), code);
        }
      }
    }
  });
});

describe("lineKeys", () => {
  it("keeps the key of every other line when one is added", () => {
    const before = lineKeys("a\n\nb\n\nc");
    const after = lineKeys("a\n\nnew\nb\n\nc");

    assert.lengthOf(new Set(before), before.length);
    assert.deepStrictEqual(
      after.filter((key) => !before.includes(key)),
      ["0:new"],
    );
  });
});

describe("languageOf", () => {
  it("colors the languages a host declares by their LSP identifiers", () => {
    assert.strictEqual(languageOf("lua"), "lua");
    assert.strictEqual(languageOf("malloy"), "malloy");
    assert.strictEqual(languageOf("r"), "r");
    assert.strictEqual(languageOf("typescript"), "javascript");
    assert.strictEqual(languageOf("sql"), "sql");
  });

  it("draws a language mori does not color as plain text", () => {
    assert.strictEqual(languageOf("plaintext"), "text");
    assert.strictEqual(languageOf("rust"), "text");
  });
});

describe("codeHeight", () => {
  it("gives a height only to code long enough that skipping it saves work", () => {
    assert.deepStrictEqual(codeHeight("\n".repeat(58)), {});
    assert.deepStrictEqual(codeHeight("\n".repeat(59)), { "--code-lines": "60" });
  });
});
