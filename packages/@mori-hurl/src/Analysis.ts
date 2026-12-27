/**
 * Finds what each Hurl cell defines and reads.
 *
 * A cell holds Hurl entries, each a request with an optional response section. A cell
 * defines the names its `[Captures]` sections capture and its `[Options]` sections set
 * with `variable: name=value`, and reads the names its `{{name}}` templates use that
 * it does not define itself, other than Hurl's functions `newUuid` and `newDate` and
 * the names the host provides. `hurlfmt` reads the entries, so a cell that stock
 * `hurl` rejects gets a `syntax-error` with the place `hurlfmt` reports. The template
 * names come from the cell's lines, kept where a value `hurlfmt` read spells them, so
 * a name in a comment that ends a line is not a read.
 *
 * A cell of comment lines alone is Markdown: its text without each line's `#` renders
 * as the cell's output, and stock `hurl` skips it. A cell whose whole code is
 * `# name = mori.load("handle")` or `# mori.export(name)` is an import or export
 * form, which a composite host writes into the documents it projects.
 *
 * A request whose method is not GET, HEAD, OPTIONS, or TRACE changes something on the
 * server, unless it is a POST whose GraphQL document holds no mutation. Its cell is
 * manual: it runs only when a run names it, never as a dependent or an ancestor
 * another cell needs. {@link describe} reads the methods from the cell's lines and
 * reports them to clients through `mori.syntax`, and {@link parseCell} also reads the
 * entries `hurlfmt` read, so a run holds a cell back when either finds a change.
 *
 * @module
 */
import type * as Graph from "@mori/core/Graph";
import type * as Syntax from "@mori/protocol/Syntax";
import type * as Hurl from "./Hurl.ts";

type Diagnostic = Graph.Diagnostic;

type Range = Graph.Range;

/** An import or export cell form. An import whose handle is null fails if it runs. */
export type Form = Exclude<Graph.Form, Graph.Live>;

/** What one cell holds and needs on its own. */
export interface Cell extends Graph.Cell {
  /** The entries `hurlfmt` read, empty for Markdown, forms, and invalid cells. */
  readonly entries: ReadonlyArray<Hurl.Entry>;
  /** The Markdown a comment-only cell shows, or null. */
  readonly markdown: string | null;
  readonly form: Form | null;
  /** Names the cell defines, in source order. */
  readonly defs: ReadonlyArray<string>;
  /** Names its templates read that it does not define. */
  readonly reads: ReadonlyArray<string>;
  /** `the server`, when running the cell changes something on it. */
  readonly changes: "the server" | null;
  /** The error that keeps the cell from running. */
  readonly error: Diagnostic | null;
}

const source = "hurl";

/** Hurl's template functions, which no variable may be named after. */
const functions: ReadonlySet<string> = new Set(["newUuid", "newDate", "getEnv"]);

/** The methods RFC 9110 calls safe, which only read. */
const safeMethods = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);

const error = (
  kind: string,
  message: string,
  range: Range | null,
  related: Diagnostic["related"] = [],
): Diagnostic => ({ source, kind, severity: "error", message, range, related });

/** Whether `name` is a variable name a mori engine can share with Hurl. */
export const isIdentifier = (name: string): boolean =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !functions.has(name);

/** One line of a cell, as the lexical pass sees it. */
interface Line {
  readonly index: number;
  readonly text: string;
  /** Whether the line is a comment outside any multiline string. */
  readonly comment: boolean;
  /** Whether the line lies inside a multiline string, fences excluded. */
  readonly fenced: boolean;
  /** The language a multiline string's opening fence names, on its lines. */
  readonly language: string | null;
}

/** Splits a cell into lines, marking comments and multiline strings. */
function lines(code: string): ReadonlyArray<Line> {
  const found: Array<Line> = [];
  let fence: string | null = null;

  for (const [index, text] of code.split("\n").entries()) {
    const trimmed = text.trim();

    if (fence !== null) {
      if (trimmed === "```") {
        found.push({ index, text, comment: false, fenced: false, language: null });
        fence = null;
      } else {
        found.push({ index, text, comment: false, fenced: true, language: fence });
      }
      continue;
    }
    const opening = /^```(\w*)/.exec(trimmed);

    if (opening !== null && !trimmed.slice(3).includes("```")) {
      fence = opening[1] ?? "";
    }
    found.push({
      index,
      text,
      comment: trimmed.startsWith("#"),
      fenced: false,
      language: null,
    });
  }

  return found;
}

const template = /\{\{\s*([\p{L}\p{N}_-]+)\s*\}\}/gu;

/** The names a cell's templates read, outside comment lines, in source order. */
function templates(code: string): ReadonlyArray<string> {
  const names: Array<string> = [];

  for (const line of lines(code)) {
    if (line.comment) {
      continue;
    }
    for (const match of line.text.matchAll(template)) {
      const name = match[1] ?? "";

      if (!functions.has(name) && !names.includes(name)) {
        names.push(name);
      }
    }
  }

  return names;
}

/**
 * The method a request line, `METHOD target`, starts with, or undefined for any other
 * line. A response's status line, `HTTP 200`, and a header such as `NAME : value` are
 * not request lines.
 */
function methodOf(text: string): string | undefined {
  const method = /^\s*([A-Z][A-Z0-9_-]*)[ \t]+(?![ \t]*:)\S/.exec(text)?.[1];

  return method === "HTTP" ? undefined : method;
}

/**
 * Whether a GraphQL document sends a mutation: the word `mutation` outside every
 * comment, string, and bracket, where an operation's type stands. A fragment named
 * `mutation` counts too, which errs toward running only when named.
 */
function mutates(document: string): boolean {
  let depth = 0;

  for (let at = 0; at < document.length;) {
    const char = document[at] ?? "";

    if (char === "#") {
      const end = document.indexOf("\n", at);
      at = end === -1 ? document.length : end + 1;
    } else if (document.startsWith('"""', at)) {
      let end = document.indexOf('"""', at + 3);
      while (end !== -1 && document[end - 1] === "\\") {
        end = document.indexOf('"""', end + 3);
      }
      at = end === -1 ? document.length : end + 3;
    } else if (char === '"') {
      at++;
      while (at < document.length && document[at] !== '"' && document[at] !== "\n") {
        at += document[at] === "\\" ? 2 : 1;
      }
      at++;
    } else if ("{([".includes(char)) {
      depth++;
      at++;
    } else if ("})]".includes(char)) {
      depth = Math.max(0, depth - 1);
      at++;
    } else if (/[A-Za-z_]/.test(char)) {
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(document.slice(at))?.[0] ?? char;

      if (depth === 0 && word === "mutation") {
        return true;
      }
      at += word.length;
    } else {
      at++;
    }
  }
  return false;
}

/**
 * Whether one request changes something on the server: any method RFC 9110 does not
 * call safe, other than a POST whose GraphQL document sends no mutation.
 */
const changes = (method: string, graphql: string | null) =>
  safeMethods.has(method)
    ? false
    : method === "POST" && graphql !== null
      ? mutates(graphql)
      : true;

/** Every request of the code: its method, and the GraphQL document it sends, if any. */
function requests(code: string) {
  const found: Array<{ method: string; graphql: string | null }> = [];

  for (const line of lines(code)) {
    const last = found.at(-1);

    if (line.fenced) {
      if (line.language === "graphql" && last !== undefined) {
        last.graphql = (last.graphql ?? "") + line.text + "\n";
      }
      continue;
    }
    const method = line.comment ? undefined : methodOf(line.text);

    if (method !== undefined) {
      found.push({ method, graphql: null });
    }
  }

  return found;
}

/**
 * Whether running the code changes something on the server: a request whose method
 * is not safe, other than a POST that sends a GraphQL query.
 */
export function manual(code: string): boolean {
  return requests(code).some(({ method, graphql }) => changes(method, graphql));
}

/** {@link manual}, from the entries `hurlfmt` read. */
const changesServer = (entries: ReadonlyArray<Hurl.Entry>) =>
  entries.some(({ request }) =>
    changes(
      request.method,
      request.body?.type === "graphql" && typeof request.body.value === "string"
        ? request.body.value
        : null,
    ),
  );

const loadForm =
  /^#\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*mori\.load\((null|"[^"\\]*")\)\s*$/;
const exportForm = /^#\s*mori\.export\(([A-Za-z_][A-Za-z0-9_]*)\)\s*$/;

/** The import or export form a cell's whole code is, or null. */
export function form(code: string): Form | null {
  const body = code.trim();
  const load = loadForm.exec(body);

  if (load !== null) {
    const handle = load[2] === "null" ? null : (load[2] ?? '""').slice(1, -1);
    return { kind: "load", name: load[1] ?? "", handle };
  }
  const exported = exportForm.exec(body);

  return exported === null ? null : { kind: "export", name: exported[1] ?? "" };
}

/** The Markdown a comment-only cell shows: each comment without its `#` and one space. */
function markdownOf(code: string): string | null {
  const found = lines(code);

  if (!found.some((line) => line.comment)) {
    return null;
  }
  if (found.some((line) => !line.comment && line.text.trim() !== "")) {
    return null;
  }
  return found
    .map((line) => line.text.trim().replace(/^#\s?/, ""))
    .join("\n")
    .trim();
}

/** The name and value text of an `[Options]` variable, `name=value`. */
const optionVariable = (value: unknown) => {
  const text = typeof value === "string" ? value : "";
  const at = text.indexOf("=");

  return at <= 0 ? null : { name: text.slice(0, at), value: text.slice(at + 1) };
};

/** The names an entry's captures and `[Options]` variables define, in order. */
function definitions(entries: ReadonlyArray<Hurl.Entry>): ReadonlyArray<string> {
  const names: Array<string> = [];
  const add = (name: string) => {
    if (!names.includes(name)) {
      names.push(name);
    }
  };

  for (const entry of entries) {
    for (const option of entry.request.options ?? []) {
      if (option.name === "variable") {
        const variable = optionVariable(option.value);

        if (variable !== null) {
          add(variable.name);
        }
      }
    }
    for (const capture of entry.response?.captures ?? []) {
      add(capture.name);
    }
  }

  return names;
}

/** The value text of each `[Options]` variable, by name, in the order they are set. */
export function optionVariables(
  entries: ReadonlyArray<Hurl.Entry>,
): ReadonlyArray<{ readonly name: string; readonly value: string }> {
  return entries.flatMap((entry) =>
    (entry.request.options ?? []).flatMap((option) => {
      const variable = option.name === "variable" ? optionVariable(option.value) : null;
      return variable === null ? [] : [variable];
    }),
  );
}

/** Reads one cell from its code and what `hurlfmt` made of it. */
export function parseCell(code: string, parsed: Hurl.Parsed): Cell {
  const found = form(code);

  if (found !== null) {
    return {
      entries: [],
      markdown: null,
      form: found,
      defs: found.kind === "load" ? [found.name] : [],
      reads: found.kind === "export" ? [found.name] : [],
      changes: null,
      error: null,
    };
  }
  const reads = templates(code);

  if (parsed.kind === "invalid") {
    const { line, column, message } = parsed.problem;
    const range =
      line === null
        ? null
        : {
            start: { line, character: column ?? 0 },
            end: { line, character: (column ?? 0) + 1 },
          };

    return {
      entries: [],
      markdown: null,
      form: null,
      defs: [],
      reads,
      changes: manual(code) ? "the server" : null,
      error: error("syntax-error", message, range),
    };
  }
  const defs = definitions(parsed.entries);
  const reserved = defs.find((name) => functions.has(name));
  // A comment can end any line, as in `GET {{github}}/a # see {{b}}`, and `hurlfmt`
  // leaves it out. A name reads only when a value it kept spells its template, or is
  // the name alone, as `hurlfmt` writes an assert's bare placeholder.
  const bare = new Set(
    parsed.entries.flatMap(
      (entry) =>
        entry.response?.asserts?.flatMap(({ predicate }) =>
          typeof predicate.value === "string" ? [predicate.value] : [],
        ) ?? [],
    ),
  );
  const spelled = new Set(
    parsed.strings.flatMap((text) =>
      [...text.matchAll(template)].map((match) => match[1] ?? ""),
    ),
  );

  return {
    entries: parsed.entries,
    markdown: parsed.entries.length === 0 ? markdownOf(code) : null,
    form: null,
    defs,
    reads: reads.filter(
      (name) => !defs.includes(name) && (spelled.has(name) || bare.has(name)),
    ),
    changes: manual(code) || changesServer(parsed.entries) ? "the server" : null,
    error:
      reserved === undefined
        ? null
        : error(
            "reserved-name",
            reserved + " is a Hurl function, so a variable cannot take its name",
            null,
          ),
  };
}

/** Reads one cell from its lines alone, which leaves its entries and names to `hurlfmt`. */
export const outline = (code: string): Cell =>
  parseCell(code, { kind: "parsed", entries: [], strings: [code] });

/** An `[Options]` variable line, `variable: name=value`. */
const optionLine = /^(\s*variable\s*:\s*)([A-Za-z_][A-Za-z0-9_-]*)(\s*=\s*)(.*?)\s*$/;

/** The literal an `[Options]` variable's value spells, as Hurl infers its type. */
function literalOf(text: string): Syntax.Literal | undefined {
  if (text === "true" || text === "false") {
    return { kind: "boolean", value: text === "true", spelling: ["false", "true"] };
  }
  if (/^-?\d+$/.test(text) && Number.isSafeInteger(Number(text))) {
    return { kind: "number", value: Number(text), integer: true };
  }
  if (/^-?\d+\.\d+$/.test(text) && Number.isFinite(Number(text))) {
    return { kind: "number", value: Number(text), integer: false };
  }
  if (/^"[^"\\]*"$/.test(text)) {
    return { kind: "text", value: text.slice(1, -1), quote: '"' };
  }
  return undefined;
}

/**
 * Describes a cell for clients: Hurl, with a parameter for each `[Options]` variable
 * set to a number, a boolean, or a quoted string, such as `variable: per_page=5`, and
 * whether the cell is manual.
 */
export function describe(code: string): Syntax.Description {
  const parameters: Array<Syntax.Parameter> = [];
  let options = false;

  for (const line of lines(code)) {
    if (line.comment || line.fenced) {
      continue;
    }
    const section = /^\s*\[([A-Za-z]+)\]\s*$/.exec(line.text);

    if (section !== null) {
      options = section[1] === "Options";
      continue;
    }
    if (methodOf(line.text) !== undefined) {
      options = false;
    }
    const match = options ? optionLine.exec(line.text) : null;

    if (match === null) {
      continue;
    }
    const literal = literalOf(match[4] ?? "");

    if (literal !== undefined) {
      const start =
        (match[1] ?? "").length + (match[2] ?? "").length + (match[3] ?? "").length;

      parameters.push({
        name: match[2] ?? "",
        range: {
          start: { line: line.index, character: start },
          end: { line: line.index, character: start + (match[4] ?? "").length },
        },
        literal,
      });
    }
  }

  return { language: "hurl", parameters, sql: null, manual: manual(code) };
}
