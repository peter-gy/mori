/**
 * Reads marimo's Python cells as `mori.syntax` describes them, for hosts that publish no
 * syntax of their own, such as stock marimo.
 *
 * The marimo convention has two shapes. A cell whose every statement assigns a literal
 * to a name, such as `growth = 0.08`, is a parameter cell, and each literal is a
 * parameter. Comment lines and blank lines may separate the assignments. A cell that
 * calls `mo.sql` on a string literal, optionally assigning the result and after comment
 * lines, embeds the SQL inside that literal. Generated Python cells import marimo
 * under a private name so they can run independently.
 *
 * @example
 * ```ts
 * import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
 *
 * const { parameters } = MarimoSyntax.describe("growth = 0.08");
 * // [{ name: "growth", literal: { kind: "number", value: 0.08, integer: false }, ... }]
 * ```
 *
 * @module
 */
import * as Syntax from "@mori/protocol/Syntax";

/** The language every marimo cell is written in. */
export const language = "python";

const assignment =
  /^(\s*)([A-Za-z_]\w*)(\s*=\s*)([+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][-+]?\d(?:_?\d)*)?|True|False|"(?:[^"\\\r\n]|\\[\\'"nrt])*"|'(?:[^'\\\r\n]|\\[\\'"nrt])*')\s*(?:#.*)?$/;

const escapes = new Map([
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);

const literalOf = (text: string): Syntax.Literal | undefined => {
  if (text === "True" || text === "False") {
    return { kind: "boolean", value: text === "True", spelling: ["False", "True"] };
  }
  if (text.startsWith('"') || text.startsWith("'")) {
    return {
      kind: "text",
      value: text
        .slice(1, -1)
        .replaceAll(/\\(.)/g, (_, char: string) => escapes.get(char) ?? char),
      quote: text.startsWith('"') ? '"' : "'",
    };
  }
  const value = Number(text.replaceAll("_", ""));
  const integer = /^[+-]?[\d_]+$/.test(text);

  return Number.isFinite(value) && (!integer || Number.isSafeInteger(value))
    ? { kind: "number", value, integer }
    : undefined;
};

/** The parameters of a parameter cell, or none when any statement is not an assignment. */
function parametersOf(code: string): ReadonlyArray<Syntax.Parameter> {
  const found: Array<Syntax.Parameter> = [];
  const names = new Set<string>();
  const lines = code.split("\n");

  for (const [line, text] of lines.entries()) {
    const trimmed = text.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const match = assignment.exec(text);

    if (match === null) {
      return [];
    }
    const [, indent, name, equals, written] = match;
    const literal = literalOf(written);

    if (indent !== "" || names.has(name) || literal === undefined) {
      return [];
    }
    names.add(name);
    const character = indent.length + name.length + equals.length;

    found.push({
      name,
      range: {
        start: { line, character },
        end: { line, character: character + written.length },
      },
      literal,
    });
  }

  return found;
}

const sqlCall =
  /^\s*(?:#[^\n]*\n\s*)*(?:import marimo as _mo\s+)?(?:[A-Za-z_]\w*\s*=\s*)?_?mo\.sql\(\s*([rRfF]{0,2})("""|'''|"|')/;

/** The SQL inside a `mo.sql` call's string literal, or null for any other cell. */
function sqlOf(code: string): Syntax.Embedded | null {
  const head = sqlCall.exec(code);

  if (head === null) {
    return null;
  }
  const [, prefix, quote] = head;
  const raw = prefix.toLowerCase().includes("r");
  const start = head[0].length;
  let end = start;

  while (end < code.length && !code.startsWith(quote, end)) {
    end += code[end] === "\\" ? 2 : 1;
  }

  return {
    range: Syntax.range(code, start, Math.min(end, code.length)),
    quoted: { quote, escapes: !raw, braces: prefix.toLowerCase().includes("f") },
  };
}

/** Describes one marimo cell by the marimo convention, which names no engine. */
export function describe(code: string): Omit<Syntax.Description, "engine"> {
  return { language, parameters: parametersOf(code), sql: sqlOf(code), manual: false };
}

const literal = (text: string) =>
  '"""' + Syntax.encode(text, { quote: '"""', escapes: true, braces: false }) + '"""';

/** Shows the table in the document and prints its values for the terminal. */
export function sql(query: string): string {
  return `import marimo as _mo\n_df = _mo.sql(${literal(query)})\nprint(_df)`;
}

/** SQL documents read the Markdown call directly. Python needs its own import. */
export function markdown(text: string, target: "python" | "sql" = "python"): string {
  const receiver = target === "sql" ? "mo" : "import marimo as _mo\n_mo";
  return `${receiver}.md(${literal(text)})`;
}

// Python statements that open with an SQL keyword: `from x import y`, `with x as y:`.
const pythonLike = /^(from\s+[\w.]+\s+import\b|with\b.*:\s*(#.*)?$)/;

const sqlStatement =
  /^(SELECT|WITH|FROM|VALUES|SHOW|DESCRIBE|SUMMARIZE|PIVOT|EXPLAIN|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|COPY|ATTACH)\b/;

/** Whether text a person typed reads as SQL rather than Python, by its leading keyword. */
export function looksLikeSql(text: string): boolean {
  const first = text.trimStart().split("\n", 1)[0] ?? "";
  const head = text
    .replaceAll(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ")
    .trim()
    .toUpperCase();

  return !pythonLike.test(first) && sqlStatement.test(head);
}
