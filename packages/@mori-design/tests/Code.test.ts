import { HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  CodeTokens,
  CodeTokensMessage,
  LoadLanguage,
  languageOf,
  lineKeys,
} from "../src/Code.ts";
import type * as Highlighter from "../src/highlighter.ts";

const keywords = Locator.attr("class", "md-tok-keyword");

// The grammars load from chunks of their own. Loading them before a tree mounts keeps
// its Command within the few macrotasks `TestHost.settle` waits for a Promise.
const loaded = Effect.promise(async () => {
  const highlighter = await import("../src/highlighter.ts");
  await Promise.all([highlighter.load("sql"), highlighter.load("python")]);
});

describe("CodeTokens", () => {
  it.effect(
    "draws code as plain text while its grammar loads, and if it fails to",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(CodeTokens, {
          code: "select 1",
          language: "sql",
        });

        s.expect(Locator.text("select 1"))
          .toExist()
          .expectExact(LoadLanguage.make({ language: "sql" }))
          .resolve(LoadLanguage, CodeTokensMessage.FailedLoadLanguage())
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
});

const kinds = (lines: Highlighter.Lines) =>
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
