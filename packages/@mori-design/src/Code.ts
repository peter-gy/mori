/**
 * Code in mori's syntax colors, highlighted by Shiki once its language loads.
 *
 * {@link CodeTokens} draws code at once as plain text and in color as soon as its
 * answer arrives from Shiki, which runs in a worker of the page. The worker and the
 * grammars of a {@link Language} load the first time code of that language mounts, so a
 * page that shows no code never downloads them, and coloring never holds up the page.
 * An edit keeps the colors around it until its own arrive.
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
import { Effect, Predicate, Schema } from "effect";
import * as Coloring from "./coloring.ts";
import type { Lines } from "./highlighter.ts";

/** The languages mori colors. */
export const Language = Schema.Literals([
  "cpp",
  "hurl",
  "javascript",
  "lua",
  "malloy",
  "markdown",
  "mojo",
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
    case "cpp":
    case "hurl":
    case "lua":
    case "malloy":
    case "markdown":
    case "mojo":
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

/** The fewest lines that are worth skipping while they are off screen. */
const longCode = 60;

/**
 * The style by which an `md-code` surface of long code knows its height before it is laid
 * out, which lets the browser skip it while it is off screen.
 *
 * The browser checks each such surface in every frame of a scroll. In a notebook of a
 * thousand short cells the checks cost more than the few lines they skip.
 */
export const codeHeight = (code: string) => {
  const lines = code.split("\n").length;
  return lines < longCode ? {} : { "--code-lines": String(lines) };
};

/** The colors of some code, which compare as one value. */
const Colored = Schema.declare(
  (value: unknown): value is Coloring.Colored =>
    Predicate.hasProperty(value, "code") && Predicate.hasProperty(value, "lines"),
);

/**
 * What happens to a {@link CodeTokens}: its code changed, perhaps to another language, its
 * colors arrived, or its language failed to load.
 */
export const CodeTokensMessage = UiSchema.TaggedEnum({
  ChangedCode: { isOther: Schema.Boolean },
  SucceededColor: { colored: Colored },
  FailedColor: {},
});

/** Colors code with Shiki and the grammars its language needs, beside the page. */
export const Color = Command.make(
  "Color",
  { args: { code: Schema.String, language: Language }, mode: "switch" },
  ({ code, language }) =>
    Effect.tryPromise(() => Coloring.color(code, language)).pipe(
      Effect.match({
        onSuccess: (colored) => CodeTokensMessage.SucceededColor({ colored }),
        // The code keeps the colors it has or stays plain, which still reads and edits.
        onFailure: () => CodeTokensMessage.FailedColor(),
      }),
    ),
);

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
const lineView = <M>(h: Html.H<M>, line: Lines[number], key: string, last: boolean) =>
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
  model: Schema.Struct({
    /** The colors that arrived last, which the code may have moved on from. */
    colored: Schema.NullOr(Colored),
  }),
  message: CodeTokensMessage,
  restore: false,
}).make({
  init: ($) => {
    const { code, language } = $.props;
    const known = Coloring.peek(code, language) ?? null;
    const drawn = $.set({ colored: known });
    return known !== null || language === "text"
      ? drawn
      : drawn.run(Color.make({ code, language }));
  },
  onPropsChange: ({ language }, previous) =>
    CodeTokensMessage.ChangedCode({ isOther: language !== previous.language }),
  update: {
    ChangedCode: ($, { isOther }) => {
      const { code, language } = $.props;
      const known = Coloring.peek(code, language);
      const drawn = $.set({
        colored: known ?? (isOther ? null : $.model.colored),
      });
      return known !== undefined || language === "text"
        ? drawn
        : drawn.run(Color.make({ code, language }));
    },
    // An answer that comes after the colors of the present code were known is older.
    SucceededColor: ($, { colored }) =>
      $.model.colored?.code === $.props.code ? $.model : { colored },
    FailedColor: ($) => $.model,
  },
  view: (h, model) => {
    const { code, language } = h.props;
    const lines =
      language === "text" || model.colored === null
        ? Coloring.plain(code)
        : Coloring.carry(model.colored, code);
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
