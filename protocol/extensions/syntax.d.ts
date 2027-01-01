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
import { Range } from "../../marimo/Schemas.js";
import { Schema } from "effect";
/** A literal a client may replace with another value of the same kind. */
export declare const Literal: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"number">;
    readonly value: Schema.Finite;
    readonly integer: Schema.Boolean;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"boolean">;
    readonly value: Schema.Boolean;
    readonly spelling: Schema.Tuple<readonly [Schema.String, Schema.String]>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"text">;
    readonly value: Schema.String;
    readonly quote: Schema.Literals<readonly ["\"", "'"]>;
}>]>;
export type Literal = typeof Literal.Type;
/** A literal that initializes a name, and where it is written in the cell. */
export declare const Parameter: Schema.Struct<{
    readonly name: Schema.String;
    readonly range: Schema.Struct<{
        readonly start: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
        readonly end: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
    }>;
    readonly literal: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"number">;
        readonly value: Schema.Finite;
        readonly integer: Schema.Boolean;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"boolean">;
        readonly value: Schema.Boolean;
        readonly spelling: Schema.Tuple<readonly [Schema.String, Schema.String]>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"text">;
        readonly value: Schema.String;
        readonly quote: Schema.Literals<readonly ["\"", "'"]>;
    }>]>;
}>;
export type Parameter = typeof Parameter.Type;
/** The string literal that holds embedded text, which decides how the text is escaped. */
export declare const Quoted: Schema.Struct<{
    readonly quote: Schema.NonEmptyString;
    readonly escapes: Schema.Boolean;
    readonly braces: Schema.Boolean;
}>;
export type Quoted = typeof Quoted.Type;
/** Text in another language that a cell embeds. */
export declare const Embedded: Schema.Struct<{
    readonly range: Schema.Struct<{
        readonly start: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
        readonly end: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
    }>;
    readonly quoted: Schema.NullOr<Schema.Struct<{
        readonly quote: Schema.NonEmptyString;
        readonly escapes: Schema.Boolean;
        readonly braces: Schema.Boolean;
    }>>;
}>;
export type Embedded = typeof Embedded.Type;
/** What a host's parser found in one cell's code. */
export declare const Cell: Schema.Struct<{
    readonly etag: Schema.brand<Schema.String, "Etag">;
    readonly engine: Schema.NullOr<Schema.String>;
    readonly language: Schema.String;
    readonly parameters: Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        readonly range: Schema.Struct<{
            readonly start: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
            readonly end: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
        }>;
        readonly literal: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"number">;
            readonly value: Schema.Finite;
            readonly integer: Schema.Boolean;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"boolean">;
            readonly value: Schema.Boolean;
            readonly spelling: Schema.Tuple<readonly [Schema.String, Schema.String]>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"text">;
            readonly value: Schema.String;
            readonly quote: Schema.Literals<readonly ["\"", "'"]>;
        }>]>;
    }>>;
    readonly sql: Schema.NullOr<Schema.Struct<{
        readonly range: Schema.Struct<{
            readonly start: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
            readonly end: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
        }>;
        readonly quoted: Schema.NullOr<Schema.Struct<{
            readonly quote: Schema.NonEmptyString;
            readonly escapes: Schema.Boolean;
            readonly braces: Schema.Boolean;
        }>>;
    }>>;
    readonly manual: Schema.Boolean;
    readonly reversible: Schema.optionalKey<Schema.Boolean>;
}>;
export type Cell = typeof Cell.Type;
/** The syntax of every cell of one document revision. */
export declare const Syntax: Schema.Struct<{
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly document_etag: Schema.brand<Schema.String, "Etag">;
    readonly engine: Schema.NullOr<Schema.String>;
    readonly language: Schema.String;
    readonly cells: Schema.$Record<Schema.String, Schema.Struct<{
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly engine: Schema.NullOr<Schema.String>;
        readonly language: Schema.String;
        readonly parameters: Schema.$Array<Schema.Struct<{
            readonly name: Schema.String;
            readonly range: Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>;
            readonly literal: Schema.Union<readonly [Schema.Struct<{
                readonly kind: Schema.Literal<"number">;
                readonly value: Schema.Finite;
                readonly integer: Schema.Boolean;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"boolean">;
                readonly value: Schema.Boolean;
                readonly spelling: Schema.Tuple<readonly [Schema.String, Schema.String]>;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"text">;
                readonly value: Schema.String;
                readonly quote: Schema.Literals<readonly ["\"", "'"]>;
            }>]>;
        }>>;
        readonly sql: Schema.NullOr<Schema.Struct<{
            readonly range: Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>;
            readonly quoted: Schema.NullOr<Schema.Struct<{
                readonly quote: Schema.NonEmptyString;
                readonly escapes: Schema.Boolean;
                readonly braces: Schema.Boolean;
            }>>;
        }>>;
        readonly manual: Schema.Boolean;
        readonly reversible: Schema.optionalKey<Schema.Boolean>;
    }>>;
}>;
export type Syntax = typeof Syntax.Type;
type Span = typeof Range.Type;
type Position = Span["start"];
/** A cell's syntax without its etag, as a host's parser reports it. */
export type Description = Omit<Cell, "etag">;
/** The UTF-16 offset of a position in `code`, or undefined when the position is outside it. */
export declare function offset(code: string, position: Position): number | undefined;
/** The position of a UTF-16 offset in `code`. */
export declare function position(code: string, at: number): Position;
/** The range from one UTF-16 offset to another in `code`. */
export declare const range: (code: string, start: number, end: number) => Span;
/** The offsets a range covers in `code`, or undefined when it lies outside the code. */
export declare function span(code: string, { start, end }: Span): {
    readonly start: number;
    readonly end: number;
} | undefined;
/**
 * The literal that spells `value` as another value of `literal`'s kind, or undefined
 * when the value does not fit it.
 *
 * A whole number keeps its literal's integer or fractional form, a boolean takes the
 * declared spelling,
 * and text keeps its quote and escapes backslashes, the quote, and line breaks and tabs
 * with backslash sequences.
 */
export declare function spell(literal: Literal, value: Literal["value"]): string | undefined;
/**
 * The code with one parameter's literal replaced by `value`, or undefined when the
 * parameter no longer lies in `code` or the value does not fit its kind.
 */
export declare function rewrite(code: string, parameter: Parameter, value: Literal["value"]): string | undefined;
/** Embedded text and the source offset of each of its offsets and of its end. */
export interface Decoded {
    readonly text: string;
    readonly offsets: ReadonlyArray<number>;
}
/**
 * Embedded text decoded from `source`, the code between an embedding's start and end,
 * with the source offset of every text offset and of the text's end.
 */
export declare function decode(source: string, quoted: Quoted | null): Decoded;
/**
 * Text written into an embedding so that it decodes back to `text`. `last` says whether
 * the closing delimiter follows it, which a quote at its end would join, and defaults to
 * true. A literal without escapes cannot hold its own delimiter.
 */
export declare function encode(text: string, quoted: Quoted | null, last?: boolean): string;
declare const _default: {
    groups: readonly [];
    objects: readonly {
        readonly kind: "mori.syntax";
        readonly put: Schema.Struct<{
            readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
            readonly document_etag: Schema.brand<Schema.String, "Etag">;
            readonly engine: Schema.NullOr<Schema.String>;
            readonly language: Schema.String;
            readonly cells: Schema.$Record<Schema.String, Schema.Struct<{
                readonly etag: Schema.brand<Schema.String, "Etag">;
                readonly engine: Schema.NullOr<Schema.String>;
                readonly language: Schema.String;
                readonly parameters: Schema.$Array<Schema.Struct<{
                    readonly name: Schema.String;
                    readonly range: Schema.Struct<{
                        readonly start: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                        readonly end: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                    }>;
                    readonly literal: Schema.Union<readonly [Schema.Struct<{
                        readonly kind: Schema.Literal<"number">;
                        readonly value: Schema.Finite;
                        readonly integer: Schema.Boolean;
                    }>, Schema.Struct<{
                        readonly kind: Schema.Literal<"boolean">;
                        readonly value: Schema.Boolean;
                        readonly spelling: Schema.Tuple<readonly [Schema.String, Schema.String]>;
                    }>, Schema.Struct<{
                        readonly kind: Schema.Literal<"text">;
                        readonly value: Schema.String;
                        readonly quote: Schema.Literals<readonly ["\"", "'"]>;
                    }>]>;
                }>>;
                readonly sql: Schema.NullOr<Schema.Struct<{
                    readonly range: Schema.Struct<{
                        readonly start: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                        readonly end: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                    }>;
                    readonly quoted: Schema.NullOr<Schema.Struct<{
                        readonly quote: Schema.NonEmptyString;
                        readonly escapes: Schema.Boolean;
                        readonly braces: Schema.Boolean;
                    }>>;
                }>>;
                readonly manual: Schema.Boolean;
                readonly reversible: Schema.optionalKey<Schema.Boolean>;
            }>>;
        }>;
        readonly streams: readonly ["notebook"];
    }[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.syntax";
};
export default _default;
