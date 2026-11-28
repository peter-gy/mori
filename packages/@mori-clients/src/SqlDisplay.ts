/**
 * Shows `mo.sql` and `mo.md` cells as SQL and Markdown, and writes edits back as the
 * Python that marimo stores.
 *
 * {@link parse} recognizes the shapes marimo's editor writes: a SQL cell assigns one
 * `mo.sql` call on an f-string to a name, optionally after comment lines and with
 * `output=` and `engine=` arguments, and a Markdown cell is a single `mo.md` call on a
 * string literal. Any other code is Python. {@link format} writes a view back in the
 * layout of marimo's smart-cells package, keeping the dataframe name, comments,
 * `output`, `engine`, and quote prefix the cell had, so the cell reads the same in
 * marimo, moku, and mori.
 *
 * @example
 * ```ts
 * import * as SqlDisplay from "@mori/clients/SqlDisplay";
 *
 * const view = SqlDisplay.parse(cell.code);
 * if (view.kind === "sql") {
 *   const code = SqlDisplay.format({ ...view, text: "SELECT * FROM orders" });
 * }
 * ```
 *
 * @module
 */

/** The engine marimo uses when `mo.sql` names none. */
const defaultEngine = "__marimo_duckdb";

/** A cell as its editor shows it. */
export type View =
  | {
      readonly kind: "sql";
      /** The query, as the f-string's source with `{name}` fields and `{{` braces. */
      readonly text: string;
      /** The name the query's result is assigned to, `_df` in a fresh cell. */
      readonly dataframe: string;
      /** Whether the cell shows its result, the `output=` argument. */
      readonly output: boolean;
      /** The `engine=` expression, or null for marimo's default engine. */
      readonly engine: string | null;
      /** Comment lines that precede the assignment. */
      readonly comments: ReadonlyArray<string>;
    }
  | {
      readonly kind: "markdown";
      readonly text: string;
      /** The string prefix, `r` in a fresh cell. */
      readonly prefix: string;
    }
  | { readonly kind: "python"; readonly text: string };

/** What a SQL statement does, used to group query cells. */
export type Statement = "table" | "view" | "query" | "mutation" | "other";

/** Reads a cell as SQL, Markdown, or Python. */
export function parse(code: string): View {
  return parseSql(code) ?? parseMarkdown(code) ?? { kind: "python", text: code };
}

/** Writes a view back as cell code. */
export function format(view: View): string {
  switch (view.kind) {
    case "python":
      return view.text;
    case "markdown":
      return formatMarkdown(view.text, view.prefix);
    case "sql": {
      const start = `${view.dataframe} = mo.sql(\n    f"""\n`;

      const body = escapeQuoteRuns(view.text.trim())
        .split("\n")
        .map((line) => (line.trim() ? `    ${line}` : line))
        .join("\n");

      const output = view.output ? "" : ",\n    output=False";

      const engine =
        view.engine === null || view.engine === defaultEngine
          ? ""
          : `,\n    engine=${view.engine}`;

      return `${[...view.comments, start].join("\n")}${body}\n    """${output}${engine}\n)`;
    }
  }
}

/** The code of a new SQL cell for `query`, as marimo's editor writes it. */
export function sql(
  query: string,
  options: { readonly dataframe?: string; readonly output?: boolean } = {},
): string {
  return format({
    kind: "sql",
    text: query,
    dataframe: options.dataframe ?? "_df",
    output: options.output ?? true,
    engine: null,
    comments: [],
  });
}

/** The code of a new Markdown cell for `text`. */
export function markdown(text: string): string {
  return formatMarkdown(text, "r");
}

/** Replaces the text a cell shows, keeping how the rest of the cell is written. */
export function edit(code: string, text: string): string {
  return format({ ...parse(code), text });
}

/** What a query's first statement does, judged by its leading keywords. */
export function statement(query: string): Statement {
  const head = query
    .replaceAll(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ")
    .trim()
    .toUpperCase();

  if (/^CREATE\s+(OR\s+REPLACE\s+)?(TEMP(ORARY)?\s+)?TABLE\b/.test(head)) {
    return "table";
  }

  if (/^CREATE\s+(OR\s+REPLACE\s+)?(TEMP(ORARY)?\s+)?VIEW\b/.test(head)) {
    return "view";
  }

  if (/^(SELECT|WITH|FROM|VALUES|SHOW|DESCRIBE|SUMMARIZE|PIVOT|EXPLAIN)\b/.test(head)) {
    return "query";
  }

  if (/^(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|COPY|ATTACH)\b/.test(head)) {
    return "mutation";
  }

  return "other";
}

// Python statements that open with an SQL keyword: `from x import y`, `with x as y:`.
const pythonLike = /^(from\s+[\w.]+\s+import\b|with\b.*:\s*(#.*)?$)/;

/** Whether text a person typed reads as SQL rather than Python. */
export function looksLikeSql(text: string): boolean {
  const first = text.trimStart().split("\n", 1)[0] ?? "";

  return !pythonLike.test(first) && statement(text) !== "other";
}

// ---- SQL --------------------------------------------------------------

interface Literal {
  readonly prefix: string;
  readonly quote: string;
  readonly body: string;
  readonly end: number;
}

/** Reads a Python string literal at `start`, or undefined when there is none. */
function literal(code: string, start: number): Literal | undefined {
  const match = /^([rRfFbBuU]{0,2})("""|'''|"|')/.exec(code.slice(start));

  if (!match) {
    return undefined;
  }
  const prefix = match[1] ?? "";
  const quote = match[2] ?? "";

  if (/[bBuU]/.test(prefix)) {
    return undefined;
  }
  const from = start + match[0].length;

  for (let index = from; index < code.length; index++) {
    const char = code[index];

    if (char === "\\") {
      index++;
      continue;
    }

    if (quote.length === 1 && char === "\n") {
      return undefined;
    }

    if (code.startsWith(quote, index)) {
      return {
        prefix,
        quote,
        body: code.slice(from, index),
        end: index + quote.length,
      };
    }
  }

  return undefined;
}

function parseSql(code: string): View | undefined {
  const trimmed = code.trim();

  if (trimmed.split("mo.sql").length !== 2) {
    return undefined;
  }
  const lines = trimmed.split("\n");
  const comments: Array<string> = [];

  while (lines[0]?.startsWith("#")) {
    comments.push(lines[0]);
    lines.shift();
  }
  const rest = lines.join("\n");
  const head = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*mo\.sql\(\s*/.exec(rest);

  if (!head) {
    return undefined;
  }
  const string = literal(rest, head[0].length);

  if (!string) {
    return undefined;
  }
  let output = true;
  let engine: string | null = null;
  let tail = rest.slice(string.end);

  for (;;) {
    const argument = /^\s*,\s*(output|engine)\s*=\s*([A-Za-z_][\w.]*)/.exec(tail);

    if (!argument) {
      break;
    }

    if (argument[1] === "output") {
      if (argument[2] !== "True" && argument[2] !== "False") {
        return undefined;
      }
      output = argument[2] === "True";
    } else {
      engine = argument[2] ?? null;
    }

    tail = tail.slice(argument[0].length);
  }

  if (!/^\s*,?\s*\)\s*$/.test(tail)) {
    return undefined;
  }
  const fString = /[fF]/.test(string.prefix);
  const source = fString ? string.body : string.body.replaceAll(/[{}]/g, "$&$&");

  return {
    kind: "sql",
    text: dedent(unescapeQuoteRuns(source)),
    dataframe: head[1] ?? "_df",
    output,
    engine: engine === defaultEngine ? null : engine,
    comments,
  };
}

/** Escapes each run of three or more double quotes, which would end the f-string. */
function escapeQuoteRuns(text: string): string {
  return text.replaceAll(/"{3,}/g, (quotes) => quotes.replaceAll('"', String.raw`\"`));
}

function unescapeQuoteRuns(text: string): string {
  return text.replaceAll(/(?:\\"){3,}/g, (quotes) =>
    quotes.replaceAll(String.raw`\"`, '"'),
  );
}

// ---- Markdown ---------------------------------------------------------

function parseMarkdown(code: string): View | undefined {
  const trimmed = code.trim();
  const head = /^mo\.md\(\s*/.exec(trimmed);

  if (!head) {
    return undefined;
  }
  const string = literal(trimmed, head[0].length);

  if (!string || /[fF]/.test(string.prefix)) {
    return undefined;
  }

  if (!/^\s*,?\s*\)$/.test(trimmed.slice(string.end))) {
    return undefined;
  }
  const quote = string.quote[0] ?? '"';

  return {
    kind: "markdown",
    text: dedent(string.body.replaceAll(`\\${quote.repeat(3)}`, quote.repeat(3))),
    prefix: string.prefix,
  };
}

function formatMarkdown(text: string, prefix: string): string {
  const body = text === "" ? " " : text;
  const quote = body.includes('"""') && !body.includes("'''") ? "'" : '"';
  const triple = quote.repeat(3);

  return `mo.md(${prefix}${triple}\n${body.replaceAll(triple, `\\${triple}`)}\n${triple})`;
}

// ---- text -------------------------------------------------------------

/** Removes the indentation every non-blank line shares, then trims the ends. */
function dedent(text: string): string {
  const lines = text.split("\n");

  const indents = lines
    .filter((line) => line.trim() !== "")
    .map((line) => /^[ \t]*/.exec(line)?.[0].length ?? 0);

  const shared = indents.length === 0 ? 0 : Math.min(...indents);

  return lines
    .map((line) => line.slice(Math.min(shared, /^[ \t]*/.exec(line)?.[0].length ?? 0)))
    .join("\n")
    .trim();
}
