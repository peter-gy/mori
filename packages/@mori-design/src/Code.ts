/**
 * Code in mori's syntax colors, highlighted by Shiki once its language loads.
 *
 * {@link CodeTokens} draws code at once as plain text and in color as soon as Shiki
 * and the grammars of its {@link Language} arrive. They load the first time code of
 * that language mounts, in chunks of their own, so a page that shows no code never
 * downloads them.
 *
 * To edit highlighted code in place, stack the tokens under a transparent
 * `textarea` in an `md-code` surface. The two layers share every metric in
 * `style.css`, so the caret and the selection land on the glyphs the tokens draw.
 *
 * @example
 * ```ts
 * import { CodeTokens, editorSize } from "@mori/design/Code";
 *
 * // In a view:
 * h.div.class("md-code").children(
 *   h.div.class("md-code-stack").children(
 *     CodeTokens(h, { key: cell.id, props: { code, language: "sql" } }),
 *     h.textarea
 *       .class("md-code-input")
 *       .attrs({ ...editorSize(code), wrap: "off", spellcheck: "false" })
 *       .value(code),
 *   ),
 * );
 * ```
 *
 * @module
 */
import { Command, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import type * as Highlighter from "./highlighter.ts";

/** The languages mori colors. */
export const Language = Schema.Literals([
  "javascript",
  "lua",
  "markdown",
  "python",
  "sql",
  "text",
]);
export type Language = typeof Language.Type;

/**
 * The language to color a cell's code in.
 *
 * The engine a first-line marker names wins, such as `sql` for `%%sql`. Otherwise
 * the notebook's file decides: `.py` holds Python and `.js` JavaScript. A database
 * holds marimo's Python cells, such as `raw = mo.sql(...)`, unless its cells are
 * raw SQL. Unrecognized source is displayed as plain text.
 */
export function languageOf(
  engine: string | null,
  path: string | null,
  code: string,
): Language {
  switch (engine) {
    case "sql":
      return "sql";
    case "js":
    case "javascript":
      return "javascript";
    case "lua":
      return "lua";
    case "md":
    case "markdown":
      return "markdown";
    case "py":
    case "python":
      return "python";
    case null:
      break;
    default:
      return "text";
  }
  const file = (path ?? "").toLowerCase();

  if (/\.(m|c)?(j|t)s$/.test(file)) {
    return "javascript";
  }

  if (/\.(md|markdown)$/.test(file)) {
    return "markdown";
  }

  if (/\.sql$/.test(file)) {
    return "sql";
  }

  if (/\.(duckdb|sqlite3?|db)$/.test(file)) {
    return /\bmo\.\w+\(|^\s*(import|from)\s/m.test(code) ? "python" : "sql";
  }

  if (file.endsWith(".lua")) {
    return "lua";
  }

  return file.endsWith(".py") ? "python" : "text";
}

/**
 * The `rows` and `cols` that fit `code` in a `md-code-input` textarea.
 *
 * Browsers with `field-sizing` size the textarea to its content anyway. Elsewhere
 * these keep it as large as the code, so it never scrolls inside and drifts from
 * the tokens under it: the `md-code` surface scrolls both together.
 */
export function editorSize(code: string) {
  const lines = code.split("\n");
  const longest = Math.max(
    1,
    ...lines.map((line) => line.replaceAll("\t", "  ").length),
  );

  return { rows: String(lines.length), cols: String(longest + 1) };
}

/** The highlighter module once a Command has loaded it. */
let highlighter: typeof Highlighter | undefined;

/** What happens to a {@link CodeTokens}: its language loaded, or failed to. */
export const CodeTokensMessage = UiSchema.TaggedEnum({
  SucceededLoadLanguage: {},
  FailedLoadLanguage: {},
});

/** Loads Shiki and the grammars a language needs, each in a chunk of its own. */
export const LoadLanguage = Command.make(
  "LoadLanguage",
  { args: { language: Language } },
  ({ language }) =>
    Effect.tryPromise({
      try: async () => {
        const module = await import("./highlighter.ts");
        await module.load(language);

        return module;
      },
      catch: (cause) => cause,
    }).pipe(
      Effect.match({
        onSuccess: (module) => {
          highlighter = module;

          return CodeTokensMessage.SucceededLoadLanguage();
        },
        // The code stays plain text, which still reads and edits.
        onFailure: () => CodeTokensMessage.FailedLoadLanguage(),
      }),
    ),
);

/** Whether `language` colors at once, so a new instance draws no plain frame first. */
const ready = (language: Language) =>
  language === "text" || highlighter?.has(language) === true;

const kinds = new Set([
  "comment",
  "function",
  "heading",
  "keyword",
  "marker",
  "number",
  "punctuation",
  "string",
  "type",
]);

/**
 * Code drawn in mori's syntax colors as a `pre.md-code-tokens`.
 *
 * Each token is a `span` with a class for its kind, such as `md-tok-keyword`, and
 * plain code is text. The tokens are hidden from assistive technology, since they
 * draw for the eye what the element they sit under, such as a `textarea`, carries.
 */
export const CodeTokens = Html.component({
  name: "CodeTokens",
  props: Schema.Struct({ code: Schema.String, language: Language }),
  model: Schema.Struct({ ready: Schema.Boolean }),
  message: CodeTokensMessage,
  restore: false,
}).make({
  init: ($) =>
    ready($.props.language)
      ? $.set({ ready: true })
      : $.set({ ready: false }).run(LoadLanguage.make({ language: $.props.language })),
  update: {
    SucceededLoadLanguage: ($) => $.evolve({ ready: true }),
    FailedLoadLanguage: ($) => $.model,
  },
  view: (h, model) => {
    const { code, language } = h.props;
    const lines =
      language !== "text" && model.ready && highlighter !== undefined
        ? highlighter.tokenize(code, language)
        : undefined;

    return h.pre
      .class("md-code-tokens")
      .attrs({ "aria-hidden": "true", "data-language": language })
      .children(
        lines === undefined
          ? code
          : lines.flatMap((line, at) => [
              ...line.map((token) =>
                token.kind !== undefined && kinds.has(token.kind)
                  ? h.span.class(`md-tok-${token.kind}`).children(token.content)
                  : token.content,
              ),
              at < lines.length - 1 ? "\n" : "",
            ]),
        // A pre draws no line after a final newline, which a textarea does, so a space
        // holds that line open and both layers keep the same height.
        code.endsWith("\n") ? " " : "",
      );
  },
});
