/**
 * The composite cell grammar: an optional engine marker on the first line, then a body.
 *
 * ```text
 * code    = [marker LF] body
 * marker  = "%%" kind [SP argument]
 * kind    = "sql" | "js" | "lua" | "malloy" | "hurl" | "r" | "python" | "link" | "md"
 * ```
 *
 * A cell whose first line does not start with `%%` is Python, whatever host serves it,
 * so the same code computes the same thing everywhere. The marker is the whole first
 * line, so a marker with nothing after it is an empty cell of that kind.
 *
 * @module
 */
import type * as Protocol from "@mori/core/Protocol";

/** What a marker can name: an engine, a link to another notebook, or Markdown. */
type Kind = "sql" | "js" | "lua" | "malloy" | "hurl" | "r" | "python" | "link" | "md";

const kinds = new Set<string>([
  "sql",
  "js",
  "lua",
  "malloy",
  "hurl",
  "r",
  "python",
  "link",
  "md",
]);

const isKind = (value: string): value is Kind => kinds.has(value);

/** A composite cell's code, split by the grammar. */
export interface Parsed {
  /** The kind the cell names, or null for a marker whose kind the grammar lacks. */
  readonly kind: Kind | null;
  /** The marker's kind as written, or null for a cell without a marker. */
  readonly marker: string | null;
  /** The text after the kind on the marker line, or null without one. */
  readonly argument: string | null;
  /** The code after the marker line, or the whole code without a marker. */
  readonly body: string;
}

/** Splits a cell's code into its marker and body. */
export function parse(code: string): Parsed {
  if (!code.startsWith("%%")) {
    return { kind: "python", marker: null, argument: null, body: code };
  }

  const end = code.indexOf("\n");
  const line = end === -1 ? code : code.slice(0, end);
  const body = end === -1 ? "" : code.slice(end + 1);
  const space = line.indexOf(" ");
  const marker = space === -1 ? line.slice(2) : line.slice(2, space);
  const argument = space === -1 ? null : line.slice(space + 1).trim() || null;

  return {
    kind: isKind(marker) ? marker : null,
    marker,
    argument,
    body,
  };
}

type Range = NonNullable<Protocol.CellAnalysis["diagnostics"][number]["range"]>;

/**
 * Moves a range an engine reported for a body into the cell's code.
 *
 * A marked cell's body starts on the second line, so every line moves down by one.
 */
export function shift<R extends Range | null>(range: R, parsed: Parsed): R {
  if (range === null || parsed.marker === null) {
    return range;
  }

  return {
    ...range,
    start: { ...range.start, line: range.start.line + 1 },
    end: { ...range.end, line: range.end.line + 1 },
  };
}

/** The path and variable names declared by a link cell. */
export interface Link {
  readonly locator: string;
  readonly names: ReadonlyMap<string, string>;
}

/** Parses the local assignment on each nonblank line of a link cell. */
export function link(parsed: Parsed): Link | string {
  if (!parsed.argument) {
    return "A link marker needs a document path";
  }
  const names = new Map<string, string>();
  for (const line of parsed.body.split("\n")) {
    const body = line.split("#", 1)[0].trim();
    if (!body) {
      continue;
    }
    const match = /^([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*=\s*([^\s=]+)$/u.exec(body);
    if (!match) {
      return "Expected local = source_name in a link cell";
    }
    if (names.has(match[1])) {
      return "A link binds " + match[1] + " twice";
    }
    names.set(match[1], match[2]);
  }
  return names.size
    ? { locator: parsed.argument, names }
    : "A link needs at least one variable";
}
