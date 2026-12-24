/**
 * Reads Malloy cells into the names they define and read, and the notebook into a
 * dependency graph.
 *
 * A cell defines the sources and queries its `source:` and `query:` statements name,
 * the givens its `given:` statements declare, the types its `type:` statements name,
 * and the names its imports bring in. `import "orders.malloy"` brings in every source,
 * query, and given that `orders.malloy` defines itself, as Malloy does, and
 * `import { orders } from "orders.malloy"` brings in `orders`. A cell reads each name
 * it writes where Malloy expects a source or a query: the start of a `source:`,
 * `query:`, or `run:` expression, the source of a join, and an argument of `compose`.
 * It reads a given wherever it writes `$name`. Field names, views after `->`, and
 * connection calls such as `duckdb.table('orders.parquet')` read no cell.
 *
 * The cells that define what a cell reads are its parents. Two cells that define the
 * same name, cells that read from each other, and a cell Malloy cannot parse get error
 * diagnostics with their positions, and such a cell fails without running.
 *
 * @module
 */
import * as Malloy from "@malloydata/malloy";
import type * as Document from "@mori/core/Document";
import * as Graph from "@mori/core/Graph";
import type * as Protocol from "@mori/core/Protocol";
import type * as Syntax from "@mori/protocol/Syntax";
import * as Format from "./Format.ts";

/** A diagnostic as cell analysis publishes it. */
type Diagnostic = Graph.Diagnostic;

type Range = NonNullable<Diagnostic["range"]>;

/** The analyzer's name in diagnostics. */
const source = "malloy";

/**
 * An import or export cell form, which a composite host writes.
 *
 * `name = mori.load("<handle>")` binds a staged value: a table becomes a source of
 * the same name, and a scalar becomes a given that cells read as `$name`. An import
 * whose handle is null defines the name and fails if it runs. `mori.export(name)`
 * captures what `name` holds.
 */
export type Form = Exclude<Graph.Form, Graph.Live>;

/** A `given:` declaration and its default when the default is one literal. */
interface Given {
  readonly name: string;
  readonly type: string;
  readonly literal: { readonly range: Range; readonly value: Syntax.Literal } | null;
}

/** An `import` statement and what it brings in. */
interface Import {
  /** The URL as written, relative to the notebook. */
  readonly url: string;
  /** The names the import selects, or null for every name the file defines. */
  readonly names: ReadonlyArray<string> | null;
  readonly range: Range;
}

/** One cell as the analyzer reads it. */
export interface Cell extends Graph.Cell {
  readonly kind: Format.Kind;
  /** The code Malloy reads, after a marker line. */
  readonly body: string;
  /** How many lines the body starts below the cell's first line. */
  readonly offset: number;
  /** The names the cell's own statements define, in order. */
  readonly defs: ReadonlyArray<string>;
  /** Where each defined name is written. */
  readonly sites: ReadonlyMap<string, Range>;
  /** The names the cell reads in source and given positions, in order. */
  readonly reads: ReadonlyArray<string>;
  readonly imports: ReadonlyArray<Import>;
  readonly givens: ReadonlyArray<Given>;
  /** Whether a `run:` statement or a query on its own runs. */
  readonly runs: boolean;
  /** The last statement's query name, when the cell ends with a `query:` statement. */
  readonly query: string | null;
  readonly form: Form | null;
  readonly error: Diagnostic | null;
}

/** Answers the names a Malloy file at `url`, relative to the notebook, defines. */
export type Resolve = (url: string) => ReadonlyArray<string> | null;

/** The LSP position of a UTF-16 offset in `code`. */
function position(code: string, offset: number) {
  const before = code.slice(0, offset).split("\n");

  return { line: before.length - 1, character: before.at(-1)?.length ?? 0 };
}

const range = (code: string, start: number, end: number): Range => ({
  start: position(code, start),
  end: position(code, end),
});

/** Moves a range in a cell's body down to its place in the cell's code. */
const shift = (at: Range, offset: number): Range =>
  offset === 0
    ? at
    : {
        start: { ...at.start, line: at.start.line + offset },
        end: { ...at.end, line: at.end.line + offset },
      };

/** An error diagnostic from this analyzer. */
const error = (
  kind: string,
  message: string,
  at: Range | null,
  related: Diagnostic["related"] = [],
): Diagnostic => ({ source, kind, severity: "error", message, range: at, related });

/** A lexical token of Malloy source. */
interface Token {
  readonly type: "id" | "given" | "string" | "number" | "punct";
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

const punctuation = ["->", "::", "{", "}", "(", ")", "[", "]", ",", ":", ".", "+", "-"];

/**
 * Splits Malloy source into identifiers, givens, strings, numbers, and punctuation.
 *
 * Comments, annotations, time literals, and other operators produce no tokens. A
 * backquoted name is an identifier, and an identifier's text is its name.
 */
function tokenize(text: string): Array<Token> {
  const tokens: Array<Token> = [];
  let i = 0;

  while (i < text.length) {
    const rest = text.slice(i, i + 3);
    const char = text[i] ?? "";

    if (/\s/.test(char)) {
      i++;
    } else if (rest.startsWith("//") || rest.startsWith("--") || char === "#") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
    } else if (rest.startsWith("/*")) {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else if (rest === '"""') {
      const end = text.indexOf('"""', i + 3);
      const stop = end === -1 ? text.length : end + 3;
      tokens.push({ type: "string", text: text.slice(i, stop), start: i, end: stop });
      i = stop;
    } else if (char === '"' || char === "'" || char === "`") {
      let j = i + 1;

      while (j < text.length && text[j] !== char && text[j] !== "\n") {
        j += text[j] === "\\" ? 2 : 1;
      }
      const stop = Math.min(j + 1, text.length);
      tokens.push(
        char === "`"
          ? { type: "id", text: text.slice(i + 1, j), start: i, end: stop }
          : { type: "string", text: text.slice(i, stop), start: i, end: stop },
      );
      i = stop;
    } else if (char === "$" && /[A-Za-z_]/.test(text[i + 1] ?? "")) {
      const found = /^\$([A-Za-z_]\w*)/.exec(text.slice(i));
      const length = found?.[0].length ?? 1;
      tokens.push({ type: "given", text: found?.[1] ?? "", start: i, end: i + length });
      i += length;
    } else if (char === "@") {
      const found = /^@[\w:.-]*/.exec(text.slice(i));
      i += found?.[0].length ?? 1;
    } else if (/[A-Za-z_]/.test(char)) {
      const found = /^[A-Za-z_]\w*/.exec(text.slice(i))?.[0] ?? char;
      const quoted = /^['"]/.test(text[i + found.length] ?? "");

      // A one-letter prefix such as r'…' or f'…' marks a regular expression or filter.
      if (!(quoted && found.length === 1)) {
        tokens.push({ type: "id", text: found, start: i, end: i + found.length });
      }
      i += found.length;
    } else if (/[0-9]/.test(char)) {
      const found = /^\d+(?:\.\d*)?(?:[eE][+-]?\d+)?/.exec(text.slice(i))?.[0] ?? char;
      tokens.push({ type: "number", text: found, start: i, end: i + found.length });
      i += found.length;
    } else {
      const found = punctuation.find((p) => text.startsWith(p, i));

      if (found) {
        tokens.push({ type: "punct", text: found, start: i, end: i + found.length });
        i += found.length;
      } else {
        i++;
      }
    }
  }

  return tokens;
}

const statements = new Set(["source", "query", "run", "given", "type"]);
const joins = new Set(["join_one", "join_many", "join_cross"]);
const keywords = new Set([
  "all",
  "and",
  "as",
  "by",
  "case",
  "compose",
  "else",
  "end",
  "exclude",
  "extend",
  "false",
  "for",
  "from",
  "import",
  "include",
  "is",
  "not",
  "now",
  "null",
  "on",
  "or",
  "pick",
  "refine",
  "then",
  "true",
  "when",
  "with",
]);

const isPunct = (token: Token | undefined, text: string) =>
  token?.type === "punct" && token.text === text;

const isWord = (token: Token | undefined, text: string) =>
  token?.type === "id" && token.text === text;

/** Whether `index` starts a statement: a statement keyword and its colon, or `import`. */
function startsStatement(tokens: ReadonlyArray<Token>, index: number) {
  const token = tokens[index];

  return (
    (token?.type === "id" &&
      statements.has(token.text) &&
      isPunct(tokens[index + 1], ":")) ||
    isWord(token, "import")
  );
}

/** The value of a Malloy string literal, or undefined for a triple-quoted one. */
function stringValue(written: string): string | undefined {
  const quote = written[0];

  if (
    (quote !== '"' && quote !== "'") ||
    written.length < 2 ||
    written.at(-1) !== quote ||
    written.startsWith('"""')
  ) {
    return undefined;
  }

  let value = "";

  for (let i = 1; i < written.length - 1; i++) {
    const char = written[i] ?? "";

    if (char === "\\") {
      const next = written[++i] ?? "";
      value += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
    } else {
      value += char;
    }
  }

  return value;
}

/** The literal that a given's default spells, when it is one literal. */
function literalOf(
  body: string,
  tokens: ReadonlyArray<Token>,
): Given["literal"] | undefined {
  const [first, second] = tokens;

  if (first === undefined) {
    return undefined;
  }

  if (tokens.length === 2 && isPunct(first, "-") && second?.type === "number") {
    const value = -Number(second.text);

    return {
      range: range(body, first.start, second.end),
      value: { kind: "number", value, integer: !/[.eE]/.test(second.text) },
    };
  }

  if (tokens.length !== 1) {
    return undefined;
  }

  if (first.type === "number") {
    const value = Number(first.text);
    const integer = !/[.eE]/.test(first.text);

    return integer && !Number.isSafeInteger(value)
      ? undefined
      : {
          range: range(body, first.start, first.end),
          value: { kind: "number", value, integer },
        };
  }

  if (first.type === "id" && (first.text === "true" || first.text === "false")) {
    return {
      range: range(body, first.start, first.end),
      value: {
        kind: "boolean",
        value: first.text === "true",
        spelling: ["false", "true"],
      },
    };
  }

  const text = first.type === "string" ? stringValue(first.text) : undefined;

  return text === undefined
    ? undefined
    : {
        range: range(body, first.start, first.end),
        value: { kind: "text", value: text, quote: first.text[0] === "'" ? "'" : '"' },
      };
}

const loadForm =
  /^\s*([A-Za-z_]\w*)\s*=\s*mori\.load\(\s*(null|"(?:[^"\\]|\\.)*")\s*\)\s*$/;
const exportForm = /^\s*mori\.export\(\s*([A-Za-z_]\w*)\s*\)\s*$/;

/** The cell form a body spells, or null for Malloy code. */
function formOf(body: string): Form | null {
  const load = loadForm.exec(body);

  if (load) {
    const written: unknown = load[2] === undefined ? null : JSON.parse(load[2]);
    const handle = typeof written === "string" ? written : null;

    return { kind: "load", name: load[1] ?? "", handle };
  }

  const exported = exportForm.exec(body);

  return exported ? { kind: "export", name: exported[1] ?? "" } : null;
}

/** The first syntax error Malloy's parser reports for a body, or null. */
function syntaxError(body: string, offset: number): Diagnostic | null {
  const url = "internal://mori/cell.malloy";
  const translator = new Malloy.MalloyTranslator(url);

  translator.update({ urls: { [url]: body } });
  translator.metadata();
  const problem = translator
    .problems()
    .find((found) => found.severity === "error" && found.code === "syntax-error");

  if (problem === undefined) {
    return null;
  }

  const found = problem.at?.range;
  // Malloy reports an error at the end of a cell from past its last line to the start of
  // that line.
  const isBackward =
    found !== undefined &&
    (found.end.line < found.start.line ||
      (found.end.line === found.start.line &&
        found.end.character < found.start.character));
  const at = isBackward ? { start: found.end, end: found.end } : found;

  return {
    ...error("syntax-error", problem.message, at ? shift(at, offset) : null),
  };
}

/** Reads one cell's code. */
export function parseCell(code: string): Cell {
  const split = Format.split(code);
  const offset = split.marked ? 1 : 0;
  const body = split.body;
  const empty: Cell = {
    kind: split.kind,
    body,
    offset,
    defs: [],
    sites: new Map(),
    reads: [],
    imports: [],
    givens: [],
    runs: false,
    query: null,
    form: null,
    error: null,
  };

  if (split.kind === "markdown") {
    return empty;
  }

  if (split.kind === "sql") {
    return {
      ...empty,
      error: error(
        "unsupported-cell",
        'Malloy SQL cells are not supported here. Run SQL through a Malloy source such as duckdb.sql("""…""")',
        null,
      ),
    };
  }

  const form = formOf(body);

  if (form !== null) {
    const start = body.indexOf(form.name);

    return {
      ...empty,
      defs: form.kind === "load" ? [form.name] : [],
      sites:
        form.kind === "load"
          ? new Map([
              [form.name, shift(range(body, start, start + form.name.length), offset)],
            ])
          : new Map(),
      reads: form.kind === "export" ? [form.name] : [],
      form,
    };
  }

  const tokens = tokenize(body);
  const defs: Array<string> = [];
  const sites = new Map<string, Range>();
  const reads: Array<string> = [];
  const imports: Array<Import> = [];
  const givens: Array<Given> = [];
  let runs = false;
  let query: string | null = null;

  const define = (token: Token) => {
    if (!sites.has(token.text)) {
      defs.push(token.text);
      sites.set(token.text, shift(range(body, token.start, token.end), offset));
    }
  };

  const read = (name: string) => {
    if (!reads.includes(name)) {
      reads.push(name);
    }
  };

  for (const token of tokens) {
    if (token.type === "given") {
      read(token.text);
    }
  }

  const readImport = (statement: ReadonlyArray<Token>) => {
    const keyword = statement[0];
    const url = statement.find((token) => token.type === "string");
    const open = statement.findIndex((token) => isPunct(token, "{"));
    const close = statement.findIndex((token) => isPunct(token, "}"));
    const names: Array<string> = [];

    for (let i = open + 1; open !== -1 && i < close; i++) {
      const token = statement[i];

      if (
        token?.type === "id" &&
        (isPunct(statement[i - 1], "{") || isPunct(statement[i - 1], ","))
      ) {
        names.push(token.text);
        define(token);
      }
    }

    const written = url === undefined ? undefined : stringValue(url.text);

    if (written !== undefined && url !== undefined && keyword !== undefined) {
      imports.push({
        url: written,
        names: open === -1 ? null : names,
        range: shift(range(body, keyword.start, url.end), offset),
      });
    }
  };

  const readGivens = (statement: ReadonlyArray<Token>) => {
    const items: Array<number> = [];

    for (let i = 2; i < statement.length; i++) {
      if (statement[i]?.type === "id" && isPunct(statement[i + 1], "::")) {
        items.push(i);
      }
    }

    for (const [m, at] of items.entries()) {
      const name = statement[at];
      const item = statement.slice(at, items[m + 1] ?? statement.length);
      const is = item.findIndex((token) => isWord(token, "is"));
      const value = is === -1 ? [] : item.slice(is + 1);
      const literal =
        is === -1
          ? null
          : (literalOf(body, isPunct(value.at(-1), ",") ? value.slice(0, -1) : value) ??
            null);

      if (name !== undefined) {
        define(name);
        givens.push({
          name: name.text,
          type: item
            .slice(2, is === -1 ? undefined : is)
            .flatMap((token) => (isPunct(token, ",") ? [] : [token.text]))
            .join(""),
          literal: literal && { ...literal, range: shift(literal.range, offset) },
        });
      }
    }
  };

  /**
   * Reads a `source:`, `query:`, `type:`, `run:`, or anonymous statement: the names
   * its definition list binds, and the sources its expressions name.
   */
  const readDefinitions = (statement: ReadonlyArray<Token>, kind: string) => {
    // Each open bracket, and whether it is the argument list of `compose`.
    const open: Array<{ readonly bracket: string; readonly compose: boolean }> = [];
    let join = -1;
    let item = true;

    for (let i = kind === "anonymous" ? 0 : 2; i < statement.length; i++) {
      const token = statement[i];
      const previous = statement[i - 1];
      const next = statement[i + 1];

      if (token === undefined) {
        continue;
      }

      if (token.type === "punct" && "{([".includes(token.text)) {
        open.push({ bracket: token.text, compose: isWord(previous, "compose") });
        continue;
      }

      if (token.type === "punct" && "})]".includes(token.text)) {
        open.pop();
        if (open.length < join) {
          join = -1;
        }
        continue;
      }

      const inside = open.at(-1);

      if (inside?.bracket === "{") {
        // In a block only a join names a source: `join_one: c is customers with id`
        // and `join_one: customers with id` both read customers.
        if (token.type === "id" && isPunct(next, ":")) {
          join = joins.has(token.text) ? open.length : -1;
          item = true;
          i++;
        } else if (join === open.length && isPunct(token, ",")) {
          item = true;
        } else if (join === open.length && token.type === "id" && item) {
          if (isWord(next, "is")) {
            i++;
          } else {
            read(token.text);
            item = false;
          }
        }
        continue;
      }

      if (token.type !== "id" || keywords.has(token.text)) {
        continue;
      }

      if (inside !== undefined && !inside.compose) {
        // Source arguments such as `orders(since is @2024)` name parameters.
        continue;
      }

      const defining =
        inside === undefined &&
        (kind === "source" || kind === "query" || kind === "type") &&
        (i === 2 || isPunct(previous, ",")) &&
        (isWord(next, "is") || isPunct(next, "("));

      if (defining) {
        define(token);
        query = kind === "query" ? token.text : query;
      } else if (
        !isPunct(previous, ".") &&
        !isPunct(next, ".") &&
        !isPunct(previous, "->") &&
        !isPunct(previous, "+") &&
        !isPunct(previous, "::") &&
        !isWord(next, "is")
      ) {
        read(token.text);
      }
    }
  };

  // Each statement runs from its keyword to the next statement at depth zero.
  const starts: Array<number> = [];
  let depth = 0;

  for (const [index, token] of tokens.entries()) {
    if (depth === 0 && startsStatement(tokens, index)) {
      starts.push(index);
    }
    if (token.type === "punct" && "{([".includes(token.text)) {
      depth++;
    } else if (token.type === "punct" && "})]".includes(token.text)) {
      depth = Math.max(0, depth - 1);
    }
  }

  if (starts[0] !== 0 && tokens.length > 0) {
    starts.unshift(0);
  }

  for (const [n, start] of starts.entries()) {
    const statement = tokens.slice(start, starts[n + 1] ?? tokens.length);
    const kind = startsStatement(statement, 0)
      ? (statement[0]?.text ?? "")
      : "anonymous";

    if (kind === "import") {
      readImport(statement);
    } else if (kind === "given") {
      readGivens(statement);
    } else {
      query = null;
      runs ||= kind === "run" || kind === "anonymous";
      readDefinitions(statement, kind);
    }
  }

  return {
    ...empty,
    defs,
    sites,
    reads: reads.filter((name) => !sites.has(name)),
    imports,
    givens,
    runs,
    query,
    error: syntaxError(body, offset),
  };
}

/**
 * The names a Malloy model file defines itself, which an import of the whole file
 * brings in.
 */
export function definitions(text: string): ReadonlyArray<string> {
  return Format.parseModel(text).cells.flatMap((cell) => {
    const parsed = parseCell(cell.code);

    return parsed.defs.filter(
      (name) => !parsed.imports.some((i) => i.names?.includes(name)),
    );
  });
}

/**
 * Analyzes every cell of one revision, with `resolve` answering the names each
 * `import` of a whole file brings in. Without `spool`, which is the default, import and
 * export forms get a `spool-unavailable` error. A file `resolve` cannot read gives its
 * import an `import-not-found` error.
 */
export function analyze(
  document: Document.State,
  options: { readonly spool?: boolean | undefined; readonly resolve?: Resolve } = {},
): Graph.Graph<Cell> {
  const sources = new Map<string, Cell>();
  const missing = new Map<string, ReadonlyArray<Diagnostic>>();

  for (const cell of document.cells.values()) {
    const parsed = parseCell(cell.code);
    const found: Array<Diagnostic> = [];
    const imported = parsed.imports.flatMap((entry) => {
      if (entry.names !== null) {
        return [];
      }
      const names = options.resolve?.(entry.url) ?? null;

      if (names === null) {
        found.push(error("import-not-found", "Cannot read " + entry.url, entry.range));
        return [];
      }
      return names.map((name) => [name, entry.range] as const);
    });
    const sites = new Map(parsed.sites);

    for (const [name, at] of imported) {
      if (!sites.has(name)) {
        sites.set(name, at);
      }
    }
    sources.set(cell.id, {
      ...parsed,
      defs: [...sites.keys()],
      sites,
      reads: parsed.reads.filter((name) => !sites.has(name)),
    });
    missing.set(cell.id, found);
  }

  const graph = Graph.analyze(document, sources, {
    source,
    spool: options.spool === true,
    transfer: "mori.load and mori.export",
    provided: () => false,
    isPrivate: () => false,
  });
  const cells: Record<string, Protocol.CellAnalysis> = {};

  // An import Malloy cannot read comes right after the cell's own error, so it blocks
  // the cell before what the graph found.
  for (const [id, analysis] of Object.entries(graph.cells)) {
    const at = sources.get(id)?.error ? 1 : 0;

    cells[id] = {
      ...analysis,
      diagnostics: analysis.diagnostics.toSpliced(at, 0, ...(missing.get(id) ?? [])),
    };
  }

  return { cells, sources };
}

/** The cells that `roots` read from, directly or not. */
export function ancestors(
  graph: Pick<Graph.Graph, "cells">,
  roots: Iterable<string>,
): Set<string> {
  const found = new Set<string>();
  const queue = [...roots];

  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const parent of graph.cells[id]?.parents ?? []) {
      if (!found.has(parent)) {
        found.add(parent);
        queue.push(parent);
      }
    }
  }

  return found;
}

/**
 * Describes a cell for clients: Markdown for a `>>>markdown` cell, and Malloy with a
 * parameter for each `given:` whose default is one number, string, or boolean
 * literal, such as `given: min_orders :: number is 5`.
 */
export function describe(code: string): Syntax.Description {
  const parsed = parseCell(code);

  if (parsed.kind === "markdown") {
    return { language: "markdown", parameters: [], sql: null, manual: false };
  }

  if (parsed.kind === "sql") {
    return { language: "sql", parameters: [], sql: null, manual: false };
  }

  return {
    language: "malloy",
    parameters: parsed.givens.flatMap((given) =>
      given.literal === null
        ? []
        : [
            {
              name: given.name,
              range: given.literal.range,
              literal: given.literal.value,
            },
          ],
    ),
    sql: null,
    manual: false,
  };
}

const declarable = new Map<string, boolean>();

/**
 * Whether a value another engine binds to `name` can become a Malloy source or given.
 *
 * Malloy keeps a given from taking the name of a function, such as `floor` or
 * `count`, so a composite host leaves such names in their own engine.
 */
export function accepts(name: string): boolean {
  if (!isIdentifier(name) || name.startsWith("_")) {
    return false;
  }
  const known = declarable.get(name);

  if (known !== undefined) {
    return known;
  }
  const url = "internal://mori/accepts.malloy";
  const translator = new Malloy.MalloyTranslator(url);

  translator.update({
    urls: { [url]: `##! experimental.givens\ngiven: ${name} :: number` },
  });
  translator.translate();
  const accepted = translator
    .problems()
    .every((problem) => problem.severity !== "error");

  declarable.set(name, accepted);
  return accepted;
}

/** Whether `name` is a Malloy identifier a cell can define and read without quotes. */
const isIdentifier = (name: string): boolean =>
  /^[A-Za-z_]\w*$/.test(name) && !keywords.has(name) && !statements.has(name);
