/**
 * How a client reads and edits each cell's source: the engine that runs it, its language,
 * the literals a client may rewrite in place, the span of SQL a cell embeds, and whether
 * the cell runs only when a run names it.
 *
 * A host parses its own language and publishes the result as `mori.syntax`, so a client
 * never guesses a cell's engine or language from file names or source patterns. The
 * [spec](../../extensions/syntax/spec.md) defines the record and the rules a client
 * follows to rewrite a literal and to decode embedded SQL.
 *
 * @module
 */
import { Etag, NotebookId, Range } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { defineHostExtension } from "../defineHostExtension.ts";

const kind = <const Kind extends string>(name: Kind) =>
  Schema.Literal(name).annotateKey({
    description: "The kind of value the literal holds, which a rewrite keeps.",
  });

const NumberLiteral = Schema.Struct({
  kind: kind("number"),
  value: Schema.Finite.annotateKey({ description: "The number the literal spells." }),
  integer: Schema.Boolean.annotateKey({
    description:
      "Whether the literal is an integer, which a rewrite keeps for a whole value.",
  }),
}).annotate({
  identifier: "MoriSyntaxNumber",
  description: "A decimal number literal.",
});

const BooleanLiteral = Schema.Struct({
  kind: kind("boolean"),
  value: Schema.Boolean.annotateKey({ description: "The boolean the literal spells." }),
  spelling: Schema.Tuple([Schema.String, Schema.String]).annotateKey({
    description: "How the language spells false and true, in that order.",
  }),
}).annotate({
  identifier: "MoriSyntaxBoolean",
  description: "A boolean literal.",
});

const TextLiteral = Schema.Struct({
  kind: kind("text"),
  value: Schema.String.annotateKey({ description: "The string the literal spells." }),
  quote: Schema.Literals(['"', "'"]).annotateKey({
    description: "The quote that delimits the literal, which a rewrite keeps.",
  }),
}).annotate({
  identifier: "MoriSyntaxText",
  description: "A string literal on one line.",
});

/** A literal a client may replace with another value of the same kind. */
export const Literal = Schema.Union([
  NumberLiteral,
  BooleanLiteral,
  TextLiteral,
]).annotate({
  identifier: "MoriSyntaxLiteral",
  description: "A literal a client may replace with another value of the same kind.",
});
export type Literal = typeof Literal.Type;

/** A literal that initializes a name, and where it is written in the cell. */
export const Parameter = Schema.Struct({
  name: Schema.String.annotateKey({ description: "The name the literal initializes." }),
  range: Range.annotateKey({
    description: "The literal's span in the cell's code, delimiters included.",
  }),
  literal: Literal.annotateKey({
    description: "The value now and how the language spells it, tagged on `kind`.",
  }),
}).annotate({
  identifier: "MoriSyntaxParameter",
  description: "A literal that initializes a name, and where it is written.",
});
export type Parameter = typeof Parameter.Type;

/** The string literal that holds embedded text, which decides how the text is escaped. */
export const Quoted = Schema.Struct({
  quote: Schema.NonEmptyString.annotateKey({
    description: 'The delimiter that closes the literal, such as `"""`.',
  }),
  escapes: Schema.Boolean.annotateKey({
    description: "Whether a backslash starts an escape sequence.",
  }),
  braces: Schema.Boolean.annotateKey({
    description: "Whether a doubled brace stands for one brace, as in a format string.",
  }),
}).annotate({
  identifier: "MoriSyntaxQuoted",
  description:
    "The string literal that holds embedded text, which decides its escapes.",
});
export type Quoted = typeof Quoted.Type;

/** Text in another language that a cell embeds. */
export const Embedded = Schema.Struct({
  range: Range.annotateKey({
    description:
      "The text's span in the cell's code, without the delimiters of a string literal.",
  }),
  quoted: Schema.NullOr(Quoted).annotateKey({
    description:
      "The literal that holds the text, or null when the code holds it verbatim.",
  }),
}).annotate({
  identifier: "MoriSyntaxEmbedded",
  description: "Text in another language that a cell embeds.",
});
export type Embedded = typeof Embedded.Type;

/** What a host's parser found in one cell's code. */
export const Cell = Schema.Struct({
  etag: Etag.annotateKey({
    description:
      "The etag of the cell this description belongs to. A cell with another etag has none.",
  }),
  engine: Schema.NullOr(Schema.String).annotateKey({
    description:
      "The kind of the engine the cell belongs to, such as `sql`, also when this host cannot start it. `md` and `link` name the Markdown and link cells that a composite host evaluates itself. Null when the cell names no engine the host knows, so nothing can run it.",
  }),
  language: Schema.String.annotateKey({
    description:
      "The language to edit and highlight the code in, as an LSP language identifier.",
  }),
  parameters: Schema.Array(Parameter).annotateKey({
    description: "The literals a client may rewrite, in source order.",
  }),
  sql: Schema.NullOr(Embedded).annotateKey({
    description: "The SQL the cell evaluates, or null when it has none.",
  }),
  manual: Schema.Boolean.annotateKey({
    description:
      "Whether the cell runs only when a run names it, because running it changes something outside the notebook, as an HTTP POST does. The host never runs it as a dependent or as an ancestor another cell needs, and clients leave it out of the stale cells they run.",
  }),
  reversible: Schema.optionalKey(Schema.Boolean).annotateKey({
    description:
      "Whether a run of the cell can be taken back, because it is quick, can be stopped at any moment, and changes nothing outside the notebook. A client may try such a cell's code while someone types it. Left out for a cell whose runs cannot.",
  }),
}).annotate({
  identifier: "MoriSyntaxCell",
  description: "What a host's parser found in one cell's code.",
});
export type Cell = typeof Cell.Type;

/** The syntax of every cell of one document revision. */
export const Syntax = Schema.Struct({
  notebook_id: NotebookId.annotateKey({
    description: "The notebook the record describes. It has one record.",
  }),
  document_etag: Etag.annotateKey({
    description: "The document revision the record describes.",
  }),
  engine: Schema.NullOr(Schema.String).annotateKey({
    description:
      "The kind of the one engine that runs every cell of the notebook, such as `js`, or null when each cell names its own, as in a composite document.",
  }),
  language: Schema.String.annotateKey({
    description:
      "The language of a cell the record does not describe, such as a new one, and of the code `runtime.execute` runs.",
  }),
  cells: Schema.Record(Schema.String, Cell).annotateKey({
    description: "Each described cell by cell id.",
  }),
}).annotate({
  identifier: "MoriSyntax",
  description: "The syntax of every cell of one document revision.",
});
export type Syntax = typeof Syntax.Type;

type Span = typeof Range.Type;
type Position = Span["start"];

/** A cell's syntax without its etag, as a host's parser reports it. */
export type Description = Omit<Cell, "etag">;

/** The UTF-16 offset of a position in `code`, or undefined when the position is outside it. */
export function offset(code: string, position: Position): number | undefined {
  let start = 0;

  for (let line = 0; line < position.line; line++) {
    const next = code.indexOf("\n", start);

    if (next === -1) {
      return undefined;
    }
    start = next + 1;
  }
  const end = code.indexOf("\n", start);
  const at = start + position.character;

  return at <= (end === -1 ? code.length : end) ? at : undefined;
}

/** The position of a UTF-16 offset in `code`. */
export function position(code: string, at: number): Position {
  const before = code.slice(0, at);
  const line = before.split("\n").length - 1;

  return { line, character: at - (before.lastIndexOf("\n") + 1) };
}

/** The range from one UTF-16 offset to another in `code`. */
export const range = (code: string, start: number, end: number): Span => ({
  start: position(code, start),
  end: position(code, end),
});

/** The offsets a range covers in `code`, or undefined when it lies outside the code. */
export function span(
  code: string,
  { start, end }: Span,
): { readonly start: number; readonly end: number } | undefined {
  const from = offset(code, start);
  const to = offset(code, end);

  return from === undefined || to === undefined || from > to
    ? undefined
    : { start: from, end: to };
}

const quoteEscapes = (text: string, quote: string) =>
  text
    .replaceAll("\\", String.raw`\\`)
    .replaceAll(quote, "\\" + quote)
    .replaceAll("\n", String.raw`\n`)
    .replaceAll("\r", String.raw`\r`)
    .replaceAll("\t", String.raw`\t`);

/**
 * The literal that spells `value` as another value of `literal`'s kind, or undefined
 * when the value does not fit it.
 *
 * A whole number keeps its literal's integer or fractional form, a boolean takes the
 * declared spelling,
 * and text keeps its quote and escapes backslashes, the quote, and line breaks and tabs
 * with backslash sequences.
 */
export function spell(literal: Literal, value: Literal["value"]): string | undefined {
  switch (literal.kind) {
    case "number": {
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (literal.integer && Number.isInteger(value) && !Number.isSafeInteger(value))
      ) {
        return undefined;
      }
      const text = String(value);

      return literal.integer || /[.e]/.test(text) ? text : text + ".0";
    }
    case "boolean":
      return typeof value === "boolean" ? literal.spelling[value ? 1 : 0] : undefined;
    case "text":
      return typeof value === "string"
        ? literal.quote + quoteEscapes(value, literal.quote) + literal.quote
        : undefined;
  }
}

/**
 * The code with one parameter's literal replaced by `value`, or undefined when the
 * parameter no longer lies in `code` or the value does not fit its kind.
 */
export function rewrite(
  code: string,
  parameter: Parameter,
  value: Literal["value"],
): string | undefined {
  const at = span(code, parameter.range);
  const literal = spell(parameter.literal, value);

  return at === undefined || literal === undefined
    ? undefined
    : code.slice(0, at.start) + literal + code.slice(at.end);
}

const escapes = new Map([
  ["\\", "\\"],
  ['"', '"'],
  ["'", "'"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);

/** Embedded text and the source offset of each of its offsets and of its end. */
export interface Decoded {
  readonly text: string;
  readonly offsets: ReadonlyArray<number>;
}

/**
 * Embedded text decoded from `source`, the code between an embedding's start and end,
 * with the source offset of every text offset and of the text's end.
 */
export function decode(source: string, quoted: Quoted | null): Decoded {
  if (quoted === null) {
    return {
      text: source,
      offsets: Array.from({ length: source.length + 1 }, (_, i) => i),
    };
  }
  const offsets: Array<number> = [];
  let text = "";

  for (let i = 0; i < source.length; i++) {
    offsets.push(i);
    const char = source[i];
    const next = source[i + 1] ?? "";
    const escaped = quoted.escapes && char === "\\" ? escapes.get(next) : undefined;

    if (escaped !== undefined) {
      text += escaped;
      i++;
    } else {
      text += char;
      if (quoted.braces && (char === "{" || char === "}") && char === next) {
        i++;
      }
    }
  }
  offsets.push(source.length);

  return { text, offsets };
}

/**
 * Text written into an embedding so that it decodes back to `text`. `last` says whether
 * the closing delimiter follows it, which a quote at its end would join, and defaults to
 * true. A literal without escapes cannot hold its own delimiter.
 */
export function encode(text: string, quoted: Quoted | null, last = true): string {
  if (quoted === null) {
    return text;
  }
  let encoded = text;

  if (quoted.escapes) {
    const mark = quoted.quote[0] ?? "";
    let end = text.length;

    while (last && end > 0 && text[end - 1] === mark) {
      end--;
    }
    encoded =
      text
        .slice(0, end)
        .replaceAll("\\", String.raw`\\`)
        .replaceAll(quoted.quote, ("\\" + mark).repeat(quoted.quote.length)) +
      ("\\" + mark).repeat(text.length - end);

    if (quoted.quote.length === 1) {
      encoded = encoded
        .replaceAll("\n", String.raw`\n`)
        .replaceAll("\r", String.raw`\r`);
    }
  }

  return quoted.braces ? encoded.replaceAll("{", "{{").replaceAll("}", "}}") : encoded;
}

export default defineHostExtension({
  name: "mori.syntax",
  objects: [{ kind: "mori.syntax", put: Syntax, streams: ["notebook"] }],
  groups: [],
});
