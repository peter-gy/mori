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
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Effect, Schema } from "effect";
import type * as Highlighter from "./highlighter.ts";

/** The languages mori colors. */
export const Language = Schema.Literals([
  "hurl",
  "javascript",
  "lua",
  "malloy",
  "markdown",
  "python",
  "r",
  "sql",
  "text",
]);
export type Language = typeof Language.Type;

/**
 * The language to color code in, from the LSP language identifier a host declares,
 * such as `python` or `sql`. A language mori does not color is plain text.
 */
export function languageOf(language: string): Language {
  switch (language) {
    case "javascript":
    case "javascriptreact":
    case "typescript":
    case "typescriptreact":
      return "javascript";
    case "hurl":
    case "lua":
    case "malloy":
    case "markdown":
    case "python":
    case "r":
    case "sql":
      return language;
    default:
      return "text";
  }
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

/**
 * The style by which an `md-code` surface knows its height before it is laid out, which
 * lets the browser skip it while it is off screen.
 */
export const codeHeight = (code: string) => ({
  "--code-lines": String(code.split("\n").length),
});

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

/** One line of code, as text and a `span` for each token with a kind. */
const lineView = <M>(
  h: Html.H<M>,
  line: Highlighter.Lines[number],
  key: string,
  last: boolean,
) =>
  h.span
    .key(key)
    .class("md-code-line")
    .children(
      line.map((token) =>
        token.kind !== undefined && kinds.has(token.kind)
          ? h.span.class(`md-tok-${token.kind}`).children(token.content)
          : token.content,
      ),
      last ? "" : "\n",
    );

/**
 * A key for each line of `code`: its text, and which of the equal lines it is. A line that
 * is added or removed therefore leaves the elements of the others alone.
 */
export function lineKeys(code: string): ReadonlyArray<string> {
  const seen = new Map<string, number>();
  return code.split("\n").map((text) => {
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    return `${count}:${text}`;
  });
}

/** Code as lines without colors. */
const plain = (code: string): Highlighter.Lines =>
  code.split("\n").map((content) => [{ content, kind: undefined }]);

/**
 * Code drawn in mori's syntax colors as a `pre.md-code-tokens`.
 *
 * Each line is a `span`, before its colors load too, so nothing moves when they arrive
 * and a keystroke draws the line it changed. Each token in it is a `span` with a class for
 * its kind, such as `md-tok-keyword`, and plain code is text. The tokens are hidden from assistive technology, since they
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
        : plain(code);
    const keys = lineKeys(code);

    return h.pre
      .class("md-code-tokens")
      .attrs({ "aria-hidden": "true", "data-language": language })
      .children(
        lines.map((line, index) =>
          h.lazy(lineView, line, keys[index], index === lines.length - 1),
        ),
        // A pre draws no line after a final newline, which a textarea does, so a space
        // holds that line open and both layers keep the same height.
        code.endsWith("\n") ? " " : "",
      );
  },
});
