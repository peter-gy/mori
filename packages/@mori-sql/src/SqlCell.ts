/**
 * Encodes notebook source for marimo's SQL and Markdown cell editors.
 * @module
 */
import * as Crypto from "node:crypto";
import * as Syntax from "@mori/protocol/Syntax";
import { readName, tokenize } from "@mori/sql-language/Lexer";
import type { Dialect, Token } from "@mori/sql-language/Lexer";

/** Presentation of synthesized SQL cells. Both forms are accepted on edits. */
export type CellFormat = "mo-sql" | "raw";

/** A scalar Python literal with its display type and SQL spelling. */
export interface Literal {
  type: "int" | "float" | "str" | "bool" | "NoneType";
  preview: string;
  sql: string;
}

interface SourceText {
  text: string;
  name: string | null;
  offset: (index: number) => number;
}

interface Placeholder {
  start: number;
  end: number;
  name: string;
}

/**
 * Decoded cell with a mapping back to positions in the editor.
 *
 * `import` and `export` are the cell forms a composite host writes into the notebooks
 * it projects: `name = mori.load("<handle>")` binds a value another engine captured,
 * and `mori.export(name)` captures the value `name` holds, which `exported` names. An
 * import's handle is null
 * in `name = mori.load(null)`, which defines the name and fails if it runs.
 */
export type ParsedCell = SourceText &
  (
    | { kind: "parameter"; name: string; literal: Literal }
    | { kind: "markdown" }
    | { kind: "sql"; output: boolean; placeholders: Array<Placeholder> }
    | { kind: "import"; name: string; handle: string | null }
    | { kind: "export"; exported: string }
  );

const reserved = new Set(
  "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(
    " ",
  ),
);

/** Allocates a Python identifier and records it in the optional shared name set. */
export function cellName(qualifiedName: string, used = new Set<string>()) {
  const { tokens } = tokenize(qualifiedName);
  const parsed = readName(tokens, 0);
  const parts = parsed?.end === tokens.length ? parsed.parts : [qualifiedName];

  let base =
    parts.map((p) => p.replaceAll(/[^a-zA-Z0-9_]/g, "_")).join("__") || "relation";

  if (/^\d/.test(base) || reserved.has(base)) {
    base = "_" + base;
  }
  let name = base;

  for (let i = 2; used.has(name.toLowerCase()); i++) {
    name = base + "_" + i;
  }
  used.add(name.toLowerCase());

  return name;
}

const indent = (value: string) =>
  value
    .split("\n")
    .map((line) => "    " + line)
    .join("\n");

/** Formats SQL with a named binding for the stock editor. */
export function formatSqlCell(
  sql: string,
  name: string,
  format: CellFormat = "mo-sql",
) {
  if (format === "raw") {
    return sql;
  }

  const escaped = sql
    .replaceAll("\\", String.raw`\\`)
    .replaceAll(/"{3,}/g, (q) => String.raw`\"`.repeat(q.length))
    .replaceAll("{", "{{")
    .replaceAll("}", "}}");

  return name + ' = mo.sql(\n    f"""\n' + indent(escaped) + '\n    """\n)';
}

/** Formats a Markdown cell for the stock editor. */
export function formatMarkdownCell(markdown: string) {
  const raw = !markdown.includes('"""');

  const body = raw
    ? markdown
    : markdown
        .replaceAll("\\", String.raw`\\`)
        .replaceAll(/"{3,}/g, (q) => String.raw`\"`.repeat(q.length));

  return "mo.md(\n    " + (raw ? "r" : "") + '"""\n' + indent(body) + '\n    """\n)';
}

const escapes = new Map([
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["\\", "\\"],
  ['"', '"'],
  ["'", "'"],
]);

function parameter(code: string): ParsedCell | undefined {
  const match =
    /^\s*([A-Za-z_]\w*)\s*=\s*(True|False|None|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')\s*(?:#[^\n]*)?\s*$/.exec(
      code,
    );

  if (!match || reserved.has(match[1])) {
    return;
  }
  const [, name, raw] = match;
  let literal: Literal;

  if (/^['"]/.test(raw)) {
    const value = raw
      .slice(1, -1)
      .replaceAll(/\\(.)/g, (original, char: string) => escapes.get(char) ?? original);

    literal = {
      type: "str",
      preview: value,
      sql: "'" + value.replaceAll("'", "''") + "'",
    };
  } else if (raw === "None") {
    literal = { type: "NoneType", preview: raw, sql: "NULL" };
  } else if (raw === "True" || raw === "False") {
    literal = { type: "bool", preview: raw, sql: raw.toUpperCase() };
  } else {
    literal = { type: /[.eE]/.test(raw) ? "float" : "int", preview: raw, sql: raw };
  }

  return { kind: "parameter", name, text: code, literal, offset: (i) => i };
}

const importForm =
  /^\s*([A-Za-z_]\w*)\s*=\s*mori\.load\(\s*(null|"[^"\\\n]*")\s*\)\s*$/;
const exportForm = /^\s*mori\.export\(\s*([A-Za-z_]\w*)\s*\)\s*$/;

/** The import or export form `code` is, if it is one. */
function form(code: string): ParsedCell | undefined {
  const imported = importForm.exec(code);

  if (
    imported?.[1] !== undefined &&
    imported[2] !== undefined &&
    !reserved.has(imported[1])
  ) {
    return {
      kind: "import",
      name: imported[1],
      handle: imported[2] === "null" ? null : imported[2].slice(1, -1),
      text: code,
      offset: (i) => i,
    };
  }

  const exported = exportForm.exec(code);

  if (exported?.[1] !== undefined && !reserved.has(exported[1])) {
    return {
      kind: "export",
      exported: exported[1],
      name: null,
      text: code,
      offset: (i) => i,
    };
  }

  return undefined;
}

/** Decodes a literal cell without evaluating Python expressions. */
export function parseSqlCell(code: string): ParsedCell {
  const transfer = form(code);

  if (transfer !== undefined) {
    return transfer;
  }

  const raw: ParsedCell = {
    kind: "sql",
    output: true,
    placeholders: [],
    text: code,
    name: null,
    offset: (i) => i,
  };

  const head =
    /^\s*(?:#[^\n]*\n\s*)*(?:([a-zA-Z_]\w*)\s*=\s*)?mo\.(sql|md)\s*\(\s*([rf]{0,2})("""|'''|"|')/i.exec(
      code,
    );

  if (!head) {
    return parameter(code) ?? raw;
  }
  const [, name, method, prefix, quote] = head;
  let start = head[0].length;
  let end = start;

  while (end < code.length && !code.startsWith(quote, end)) {
    end += code[end] === "\\" ? 2 : 1;
  }

  if (
    end >= code.length ||
    !/^\s*(?:,\s*(?:\w+\s*=\s*[\w.]+\s*,?\s*)*)?\)\s*$/.test(
      code.slice(end + quote.length),
    )
  ) {
    return raw;
  }
  const multiline = code[start] === "\n" && quote.length === 3;
  let margin = 0;

  if (multiline) {
    start++;
    const closing = /\n([ \t]*)$/.exec(code.slice(start, end));

    if (closing) {
      end = start + closing.index;

      const widths = code
        .slice(start, end)
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => l.search(/[^ \t]/));

      margin = widths.reduce((n, width) => Math.min(n, width), closing[1].length);
    }
  }

  const options = code.slice(end + quote.length);
  const placeholders: Array<Placeholder> = [];
  let text = "";
  const offsets: Array<number> = [];
  let lineStart = true;

  for (let i = start; i < end; i++) {
    if (lineStart) {
      let skipped = 0;

      while (skipped < margin && /[ \t]/.test(code[i] ?? "")) {
        i++;
        skipped++;
      }

      if (i >= end) {
        break;
      }
    }

    let c = code[i];
    offsets.push(i);
    lineStart = c === "\n";

    if (c === "\\" && !prefix.toLowerCase().includes("r") && i + 1 < end) {
      const escaped = escapes.get(code[i + 1]);
      if (escaped !== undefined) {
        i++;
        c = escaped;
      }
    } else if (
      prefix.toLowerCase().includes("f") &&
      (c === "{" || c === "}") &&
      code[i + 1] === c
    ) {
      i++;
    } else if (
      method === "sql" &&
      prefix.toLowerCase().includes("f") &&
      (c === "{" || c === "}")
    ) {
      const close = c === "{" ? code.indexOf("}", i + 1) : -1;
      const stop = close >= 0 && close < end ? close : i;
      const name = code.slice(i + 1, stop).trim();
      placeholders.push({ name, start: text.length, end: text.length + stop - i + 1 });
      text += code.slice(i, stop + 1);

      while (i < stop) {
        offsets.push(++i);
      }
      continue;
    }

    text += c;
  }

  return {
    ...(method === "md"
      ? { kind: "markdown" as const }
      : {
          kind: "sql" as const,
          placeholders,
          output: !/,\s*output\s*=\s*False\s*[,)]/.test(options),
        }),
    text,
    name: name ?? null,
    offset: (i) => offsets[i] ?? end,
  };
}

/** Substitutes the active f-string fields and preserves escaped braces. */
export function interpolate(
  cell: Extract<ParsedCell, { kind: "sql" }>,
  value: (name: string, width: number) => string,
) {
  let text = "",
    last = 0;

  for (const field of cell.placeholders) {
    text +=
      cell.text.slice(last, field.start) + value(field.name, field.end - field.start);
    last = field.end;
  }

  return text + cell.text.slice(last);
}

/** Symbols that stand alone, whatever comes next to them. */
const lone = new Set(["(", ")", "[", "]", "{", "}", ",", ";", "."]);

const operator = (token: Token) => token.kind === "symbol" && !lone.has(token.value);

/**
 * Marks the space between two tokens where it changes what the engine reads.
 *
 * DuckDB joins two string literals across a line break alone. A prefix belongs to the
 * string it touches, as in `X'41'`. Symbols that touch spell one operator, as in
 * `a @> b`, and a point belongs to the digits it touches.
 */
function gap(sql: string, a: Token, b: Token): ReadonlyArray<string> {
  const between = sql.slice(a.end, b.start);

  if (a.kind === "string" && b.kind === "string") {
    return /[\r\n]/.test(between) ? [] : [" "];
  }
  if ((a.kind === "word" && b.kind === "string") || (operator(a) && operator(b))) {
    return between === "" ? [""] : [];
  }
  const decimal =
    (a.kind === "number" && b.value === ".") ||
    (a.value === "." && b.kind === "number");
  return decimal && between !== "" ? [" "] : [];
}

/** Fingerprints a binding and its SQL tokens while preserving literal content. */
export function fingerprint(code: string, dialect?: Dialect) {
  const cell = parseSqlCell(code);
  const { tokens, issues } = tokenize(cell.text, dialect);
  const template = cell.kind === "sql" && cell.placeholders.length > 0;

  const body =
    cell.kind === "markdown" || issues.length || template
      ? cell.text
      : tokens.flatMap((token, i) => {
          const last = tokens[i - 1];
          return [
            ...(last === undefined ? [] : gap(cell.text, last, token)),
            cell.text.slice(token.start, token.end),
          ];
        });

  return (
    "sql-v1:" +
    Crypto.createHash("sha256")
      .update(
        JSON.stringify([
          cell.kind,
          cell.name,
          body,
          cell.kind === "sql" && [cell.output, cell.placeholders],
        ]),
      )
      .digest("hex")
  );
}

const wrapper =
  /^\s*(?:#[^\n]*\n\s*)*(?:[a-zA-Z_]\w*\s*=\s*)?mo\.sql\s*\(\s*([rf]{0,2})("""|'''|"|')/i;

/** The span of a parameter cell's literal, unless its value is `None`. */
function parameterOf(
  code: string,
  cell: Extract<ParsedCell, { kind: "parameter" }>,
): Syntax.Parameter | undefined {
  const { type, preview } = cell.literal;
  const equals = code.indexOf("=") + 1;
  const start =
    equals + (code.slice(equals).length - code.slice(equals).trimStart().length);
  let literal: Syntax.Literal;
  let end: number;

  switch (type) {
    case "NoneType":
      return undefined;
    case "bool":
      literal = {
        kind: "boolean",
        value: preview === "True",
        spelling: ["False", "True"],
      };
      end = start + preview.length;
      break;
    case "str": {
      const quote = code[start] === "'" ? "'" : '"';
      let at = start + 1;

      while (at < code.length && code[at] !== quote) {
        at += code[at] === "\\" ? 2 : 1;
      }
      literal = { kind: "text", value: preview, quote };
      end = at + 1;
      break;
    }
    case "int":
    case "float": {
      const value = Number(preview);

      if (!Number.isFinite(value) || (type === "int" && !Number.isSafeInteger(value))) {
        return undefined;
      }
      literal = { kind: "number", value, integer: type === "int" };
      end = start + preview.length;
      break;
    }
  }

  return { name: cell.name, range: Syntax.range(code, start, end), literal };
}

/**
 * Describes a cell the way the SQL host reads it: a parameter cell's literal, the SQL
 * of a query cell, and the string literal a `mo.sql` call holds it in.
 */
export function describeSqlCell(code: string): Syntax.Description {
  const cell = parseSqlCell(code);

  switch (cell.kind) {
    case "parameter": {
      const parameter = parameterOf(code, cell);

      return {
        language: "python",
        parameters: parameter ? [parameter] : [],
        sql: null,
        manual: false,
      };
    }
    case "sql": {
      const head = wrapper.exec(code);

      if (head === null) {
        return {
          language: "sql",
          parameters: [],
          sql: { range: Syntax.range(code, 0, code.length), quoted: null },
          manual: false,
        };
      }
      const [, prefix, quote] = head;
      const start = head[0].length;
      let end = start;

      while (end < code.length && !code.startsWith(quote, end)) {
        end += code[end] === "\\" ? 2 : 1;
      }

      return {
        language: "python",
        parameters: [],
        sql: {
          range: Syntax.range(code, start, Math.min(end, code.length)),
          quoted: {
            quote,
            escapes: !prefix.toLowerCase().includes("r"),
            braces: prefix.toLowerCase().includes("f"),
          },
        },
        manual: false,
      };
    }
    case "markdown":
    case "import":
    case "export":
      return { language: "python", parameters: [], sql: null, manual: false };
  }
}

/** The syntax a SQL notebook declares, whose new cells hold SQL. */
export const syntax = { language: "sql", describe: describeSqlCell };
