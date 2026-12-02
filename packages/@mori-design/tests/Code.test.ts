import { HtmlPlay, HtmlScene } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  CodeTokens,
  CodeTokensMessage,
  LoadLanguage,
  languageOf,
} from "../src/Code.ts";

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
});

describe("languageOf", () => {
  it("colors the languages a host declares by their LSP identifiers", () => {
    assert.strictEqual(languageOf("lua"), "lua");
    assert.strictEqual(languageOf("typescript"), "javascript");
    assert.strictEqual(languageOf("sql"), "sql");
  });

  it("draws a language mori does not color as plain text", () => {
    assert.strictEqual(languageOf("plaintext"), "text");
    assert.strictEqual(languageOf("rust"), "text");
  });
});
