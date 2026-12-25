/**
 * Resolves direct relation reads against the cells of one document revision.
 * @module
 */
import type * as Document from "@mori/core/Document";
import * as Memo from "@mori/core/Memo";
import type * as Protocol from "@mori/core/Protocol";
import { fingerprint, parseSqlCell } from "./SqlCell.ts";
import {
  identifier,
  keyword,
  qualified,
  readName,
  tokenize,
} from "@mori/sql-language/Lexer";
import type { Dialect, Token } from "@mori/sql-language/Lexer";

/** Classification used for rendering and execution policy. */
type StatementKind =
  | "select"
  | "view"
  | "table"
  | "dml"
  | "ddl"
  | "parameter"
  | "markdown"
  | "import"
  | "export"
  | "empty";

/** A protocol diagnostic ready to publish in cell analysis. */
export type Diagnostic = Protocol.CellAnalysis["diagnostics"][number];

/** SQL source span, measured in UTF-16 code units. */
export interface Statement {
  readonly sql: string;
  readonly start: number;
  readonly end: number;
  readonly tokens: ReadonlyArray<Token>;
}

/** `read` with what it reads from recent texts remembered for each dialect. */
function remembered<A>(read: (text: string, dialect: Dialect | undefined) => A) {
  const plain = Memo.byText((text) => read(text, undefined));
  const readers = {
    duckdb: Memo.byText((text) => read(text, "duckdb")),
    sqlite: Memo.byText((text) => read(text, "sqlite")),
  };

  return (text: string, dialect?: Dialect) =>
    (dialect === undefined ? plain : readers[dialect])(text);
}

/** Splits statements at unquoted semicolons. */
export const splitStatements = remembered(split);

function split(sql: string, dialect?: Dialect): ReadonlyArray<Statement> {
  const { tokens } = tokenize(sql, dialect);
  const statements: Array<Statement> = [];
  let current: Array<Token> = [];

  const finish = () => {
    const last = current.at(-1);
    if (!last) {
      return;
    }
    const start = current[0].start;
    const end = last.end;
    statements.push({ sql: sql.slice(start, end), start, end, tokens: current });
    current = [];
  };

  let trigger = false,
    body = false;

  for (const token of tokens) {
    const word = keyword(token);

    if (
      dialect !== "duckdb" &&
      word === "TRIGGER" &&
      keyword(current[0]) === "CREATE" &&
      current.length <= 2
    ) {
      trigger = true;
    }

    if (trigger && word === "BEGIN") {
      body = true;
    }

    if (body && word === "END" && current.at(-1)?.value === ";") {
      body = false;
    }

    if (!body && token.kind === "symbol" && token.value === ";") {
      finish();
      trigger = false;
    } else {
      current.push(token);
    }
  }

  finish();

  return statements;
}

/** Reads how a statement opens, ends, or nests a transaction, or answers null. */
export function transactionControl({ tokens }: Pick<Statement, "tokens">) {
  const words = tokens.map(keyword);
  const name = tokens.at(-1)?.value.toLowerCase() ?? "";

  switch (words[0]) {
    case "BEGIN":
    case "START":
      return { kind: "begin" } as const;
    case "COMMIT":
    case "END":
      return { kind: "commit" } as const;
    case "SAVEPOINT":
      return { kind: "savepoint", name } as const;
    case "RELEASE":
      return { kind: "release", name } as const;
    case "ROLLBACK":
    case "ABORT":
      return words[1] === "TO" || words[2] === "TO"
        ? ({ kind: "rollback-to", name } as const)
        : ({ kind: "rollback" } as const);
    default:
      return null;
  }
}

/** SQLite settings that change what the same query answers. */
const sqliteSettings = new Set([
  "CASE_SENSITIVE_LIKE",
  "FULL_COLUMN_NAMES",
  "REVERSE_UNORDERED_SELECTS",
  "SHORT_COLUMN_NAMES",
]);
/** DuckDB settings that change how fast a query answers, and nothing it answers. */
const duckdbLimits = new Set([
  "ENABLE_PROGRESS_BAR",
  "MAX_MEMORY",
  "MEMORY_LIMIT",
  "TEMP_DIRECTORY",
  "THREADS",
  "WORKER_THREADS",
]);

/**
 * Reads whether a statement changes how the session answers others: the `values` of any
 * query, such as a time zone, or the `names` a query finds, such as a search path.
 */
export function sessionSetting(
  { tokens }: Pick<Statement, "tokens">,
  dialect: Dialect,
): "values" | "names" | null {
  const words = tokens.map(keyword);
  const [first] = words;

  if (dialect === "sqlite") {
    const at = tokens[2]?.value === "." ? 3 : 1;
    return first === "PRAGMA" &&
      sqliteSettings.has(words[at] ?? "") &&
      tokens.length > at + 1
      ? "values"
      : null;
  }
  if (first === "USE") {
    return "names";
  }
  const assigns = first === "PRAGMA" && tokens.some((token) => symbol(token, "="));
  if (first !== "SET" && first !== "RESET" && !assigns) {
    return null;
  }
  const scoped = ["GLOBAL", "LOCAL", "SESSION"].includes(words[1] ?? "");
  const name = words[scoped ? 2 : 1] ?? "";
  if (duckdbLimits.has(name)) {
    return null;
  }
  return name === "SCHEMA" || name === "SEARCH_PATH" ? "names" : "values";
}

/** The name under which a macro or a prepared statement is tracked. */
const callable = (name: string) => name.toLowerCase() + "()";

/** Places a diagnostic in editor coordinates, including the Python wrapper. */
export function diagnostic(
  code: string,
  message: string,
  kind: string,
  start?: number,
  end = (start ?? 0) + 1,
  severity: Diagnostic["severity"] = "error",
): Diagnostic {
  const position = (at: number) => {
    const lines = code.slice(0, at).split("\n");

    return { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 };
  };

  return {
    kind,
    source: "sql",
    severity,
    message,
    range: start === undefined ? null : { start: position(start), end: position(end) },
    related: [],
  };
}

const clauses = new Set([
  "WHERE",
  "GROUP",
  "ORDER",
  "HAVING",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "LIMIT",
  "WINDOW",
  "QUALIFY",
  "RETURNING",
  "SET",
  "VALUES",
]);

const symbol = (t: Token | undefined, s: string) =>
  t?.kind === "symbol" && t.value === s;

function inspect(
  tokens: ReadonlyArray<Token>,
  dialect: Dialect | undefined,
  problem: (message: string, t: Token) => void,
) {
  const reads = new Set<string>();
  const writes = new Set<string>();
  const definitions = new Set<string>();
  /** The definitions a statement makes or replaces, unless it leaves an existing one. */
  const creates = new Set<string>();
  /** The functions a statement calls, which can be another cell's macros. */
  const calls = new Set<string>();
  let macro: string | undefined;
  const ends = new Map<number, number>();
  const stack: Array<number> = [];

  for (const [i, t] of tokens.entries()) {
    if (symbol(t, "(")) {
      stack.push(i);
      if (identifier(tokens[i - 1])) {
        calls.add(callable(tokens[i - 1].value));
      }
    }

    if (symbol(t, ")")) {
      const open = stack.pop();

      if (open === undefined) {
        problem("Unexpected closing parenthesis", t);
      } else {
        ends.set(open, i);
      }
    }
  }

  for (const i of stack) {
    problem("Unclosed parenthesis", tokens[i]);
  }
  const afterGroup = (i: number) => (ends.get(i) ?? i) + 1;
  const head = (i: number) => keyword(tokens[i]);

  function scope(
    start: number,
    end: number,
    inherited: ReadonlySet<string>,
    content: "query" | "expression" | "relations" = "query",
  ): number {
    const expression = content === "expression";
    const local = new Set(inherited);
    let i = start;

    if (head(i) === "WITH") {
      i++;

      if (head(i) === "RECURSIVE") {
        i++;
      }
      const bodies: Array<[number, number]> = [];

      while (i < end && identifier(tokens[i])) {
        local.add(tokens[i++].value.toLowerCase());

        if (symbol(tokens[i], "(")) {
          i = afterGroup(i);
        }

        if (head(i++) !== "AS") {
          break;
        }

        if (head(i) === "NOT") {
          i++;
        }

        if (head(i) === "MATERIALIZED") {
          i++;
        }

        if (!symbol(tokens[i], "(")) {
          break;
        }
        const close = ends.get(i);

        if (close === undefined) {
          break;
        }
        bodies.push([i + 1, close]);
        i = close + 1;

        if (!symbol(tokens[i], ",")) {
          break;
        }
        i++;
      }

      for (const [first, last] of bodies) {
        scope(first, last, local);
      }
    }

    const main = i;

    if (
      !expression &&
      ["TABLE", "SUMMARIZE", "DESCRIBE", "PIVOT", "UNPIVOT"].includes(head(i)) &&
      !["SELECT", "WITH", "FROM"].includes(head(i + 1))
    ) {
      const rel = readName(tokens, i + 1);

      if (rel && (rel.parts.length !== 1 || !local.has(rel.parts[0].toLowerCase()))) {
        reads.add(rel.name);
      }
    }

    // Parentheses after FROM or JOIN hold a query, or relations joined among themselves.
    let inFrom = content === "relations";

    for (; i < end; i++) {
      const t = tokens[i];
      const k = head(i);

      if (k === "WITH" && i !== start) {
        scope(i, end, local);
        break;
      }

      if (symbol(t, "(")) {
        const close = ends.get(i);

        if (close !== undefined) {
          const query = ["SELECT", "WITH", "FROM", "VALUES", "TABLE"].includes(
            head(i + 1),
          );
          const relations =
            ["FROM", "JOIN", "LATERAL"].includes(head(i - 1)) ||
            (inFrom && (i === start || symbol(tokens[i - 1], ",")));

          scope(
            i + 1,
            close,
            local,
            query ? "query" : relations && !expression ? "relations" : "expression",
          );
          i = close;
        }

        continue;
      }

      if (
        k === "UPDATE" &&
        ["ON", "DO", "FOR", "AFTER", "BEFORE"].includes(head(i - 1))
      ) {
        continue;
      }

      if (k === "USING" && head(main) !== "DELETE" && head(main) !== "MERGE") {
        continue;
      }

      if (
        (expression && k !== "REFERENCES") ||
        (k === "FROM" && head(i - 1) === "DISTINCT")
      ) {
        continue;
      }

      const source =
        ["FROM", "JOIN", "INTO", "UPDATE", "REFERENCES", "USING"].includes(k) ||
        (inFrom && symbol(t, ",")) ||
        (content === "relations" && i === start);

      if (k === "FROM" || k === "JOIN") {
        inFrom = true;
      } else if (clauses.has(k)) {
        inFrom = false;
      }

      if (!source) {
        continue;
      }
      let at = content === "relations" && i === start ? i : i + 1;

      if (head(at) === "LATERAL" || head(at) === "ONLY") {
        at++;
      }

      if (k === "UPDATE" && head(at) === "OR") {
        at += 2;
      }
      const relation = readName(tokens, at);

      if (!relation) {
        continue;
      }

      const target =
        k === "INTO" || k === "UPDATE" || (k === "FROM" && head(i - 1) === "DELETE");

      if (!target && k !== "REFERENCES" && symbol(tokens[relation.end], "(")) {
        continue;
      }

      // A statement writes the table itself, whatever its WITH clause names.
      if (
        !target &&
        relation.parts.length === 1 &&
        local.has(relation.parts[0].toLowerCase())
      ) {
        continue;
      }
      reads.add(relation.name);

      if (target) {
        writes.add(relation.name);
      }
    }

    return main;
  }

  const main = scope(0, tokens.length, new Set());
  const op = head(main);

  // DuckDB takes the relation as a string here, and some of its pragmas do.
  for (const [i, t] of tokens.entries()) {
    const word = keyword(t);

    if (
      dialect !== "sqlite" &&
      symbol(tokens[i + 1], "(") &&
      (["QUERY_TABLE", "QUERY"].includes(word) || (op === "PRAGMA" && i === main + 1))
    ) {
      for (const { kind, value } of tokens.slice(i + 2, ends.get(i + 1))) {
        const inner = kind === "string" ? tokenize(value, dialect).tokens : [];
        const names =
          word === "QUERY"
            ? inspect(inner, dialect, () => undefined).reads
            : [readName(inner, 0)?.name ?? ""];

        for (const name of names) {
          if (name !== "") {
            reads.add(name);
          }
        }
      }
    }
  }

  if (dialect !== "sqlite" && (op === "PREPARE" || op === "EXECUTE")) {
    const name = tokens[main + 1]?.value ?? "";

    if (op === "PREPARE") {
      macro = callable(name);
    } else {
      calls.add(callable(name));
    }
  }

  let kind: StatementKind =
    ["SELECT", "FROM", "VALUES", "TABLE", "EXPLAIN"].includes(op) ||
    (dialect !== "sqlite" &&
      ["SUMMARIZE", "DESCRIBE", "SHOW", "PIVOT", "UNPIVOT", "PRAGMA", "CALL"].includes(
        op,
      ))
      ? "select"
      : ["INSERT", "UPDATE", "DELETE", "MERGE", "REPLACE"].includes(op)
        ? "dml"
        : "ddl";

  let replacement: string | undefined;
  let temp = false;
  let tempView: { name: string; offset: number } | undefined;

  if (op === "CREATE") {
    let i = main + 1;
    const replace = head(i) === "OR" && head(i + 1) === "REPLACE";

    if (replace) {
      i += 2;
    }

    if (["TEMP", "TEMPORARY"].includes(head(i))) {
      temp = true;
      i++;
    }

    if (head(i) === "VIRTUAL") {
      i++;
    }

    if (["MACRO", "FUNCTION"].includes(head(i))) {
      const at = head(i + 1) === "IF" ? i + 4 : i + 1;

      macro = callable(readName(tokens, at)?.parts.at(-1) ?? "");
      if (replace) {
        replacement = macro;
      }
    }

    if (["TABLE", "VIEW"].includes(head(i))) {
      kind = head(i++) === "TABLE" ? "table" : "view";

      const ifAbsent =
        head(i) === "IF" && head(i + 1) === "NOT" && head(i + 2) === "EXISTS";

      if (ifAbsent) {
        i += 3;
      }
      const relation = readName(tokens, i);

      if (relation) {
        definitions.add(relation.name);
        if (!ifAbsent || temp) {
          creates.add(relation.name);
        }

        if (replace && !temp && kind === "table") {
          replacement = relation.name;
          writes.add(relation.name);
        }

        if (
          temp &&
          !ifAbsent &&
          kind === "view" &&
          relation.parts.length === 1 &&
          head(relation.end) === "AS" &&
          tokens[relation.end + 1]
        ) {
          tempView = {
            name: relation.parts[0],
            offset: tokens[relation.end + 1].start,
          };
        }
      } else {
        problem("Expected a relation name", tokens[i] ?? tokens[i - 1]);
      }
    }
  }

  const dropsMacro = op === "DROP" && ["MACRO", "FUNCTION"].includes(head(main + 1));

  if (dropsMacro) {
    const at = ["TABLE"].includes(head(main + 2)) ? main + 3 : main + 2;
    const name = readName(tokens, head(at) === "IF" ? at + 2 : at)?.parts.at(-1);

    if (name !== undefined) {
      reads.add(callable(name));
      writes.add(callable(name));
    }
  } else if (op === "DROP" || op === "ALTER" || op === "TRUNCATE") {
    let i = op === "TRUNCATE" && head(main + 1) !== "TABLE" ? main + 1 : main + 2;

    if (head(i) === "IF") {
      i += 2;
    }
    const relation = readName(tokens, i);

    if (relation && op === "DROP" && ["SCHEMA", "DATABASE"].includes(head(main + 1))) {
      writes.add(qualified([...relation.parts, "*"]));
    } else if (relation) {
      reads.add(relation.name);
      writes.add(relation.name);
    }
  }

  if (op === "DETACH") {
    const at = head(main + 1) === "DATABASE" ? main + 2 : main + 1;
    const database = readName(tokens, head(at) === "IF" ? at + 2 : at);

    if (database) {
      writes.add(qualified([...database.parts, "*"]));
    }
  }

  return {
    reads,
    writes,
    definitions,
    creates,
    calls,
    macro,
    kind,
    temp,
    tempView,
    replacement,
  };
}

/** Public variable shared by other cells, including a named raw SQL cell. */
export function bindingName(
  parsed: ReturnType<typeof parseSqlCell>,
  fallback?: string,
) {
  const name = parsed.name ?? (parsed.kind === "sql" ? fallback : null);

  return name && !name.startsWith("_") ? name : null;
}

/** Extracts direct SQL reads and writes before resolving notebook names. */
export const analyzeCell = remembered(read);

function read(code: string, dialect?: Dialect) {
  const parsed = parseSqlCell(code);
  const diagnostics: Array<Diagnostic> = [];
  const defs = new Set<string>();
  const refs = new Set<string>();
  const writes = new Set<string>();
  let statementKind: StatementKind = parsed.kind === "sql" ? "empty" : parsed.kind;
  const replacements = new Set<string>();
  let mutating = false;
  let target: string | undefined;
  let tempView: { name: string; sql: string; offset: number } | undefined;
  const local = new Set<string>();
  const creates = new Set<string>();
  const calls = new Set<string>();
  /** What each macro of the cell reads, which its callers read through it. */
  const macros = new Map<string, ReadonlyArray<string>>();
  /** The relations its macros read when somebody calls them, and the cell does not. */
  const deferred = new Set<string>();
  /** The temporary relations earlier statements of this cell made. */
  const temporary = new Set<string>();
  const binding = bindingName(parsed);

  if (binding) {
    defs.add(binding);
  }

  if (parsed.kind === "export") {
    refs.add(parsed.exported);
  }

  if (parsed.kind === "sql") {
    const { tokens, issues } = tokenize(parsed.text, dialect);

    if (parsed.placeholders.length) {
      const braces = new Set(tokens.filter((t) => symbol(t, "{")).map((t) => t.start));

      for (const { name, start, end } of parsed.placeholders) {
        if (!/^[A-Za-z_]\w*$/.test(name) || !braces.has(start)) {
          diagnostics.push(
            diagnostic(
              code,
              "Use {name} as an SQL value outside quotes and comments.",
              "invalid-parameter",
              parsed.offset(start),
              parsed.offset(end),
            ),
          );
        } else {
          refs.add(name);
        }
      }
    }

    for (const issue of issues) {
      diagnostics.push(
        diagnostic(
          code,
          issue.message,
          "syntax",
          parsed.offset(issue.start),
          parsed.offset(issue.end),
        ),
      );
    }

    for (const stmt of splitStatements(parsed.text, dialect)) {
      const info = inspect(stmt.tokens, dialect, (msg, t) =>
        diagnostics.push(
          diagnostic(code, msg, "syntax", parsed.offset(t.start), parsed.offset(t.end)),
        ),
      );

      statementKind = info.kind;

      if (info.replacement) {
        replacements.add(info.replacement);
      }

      for (const n of info.reads) {
        if (!local.has(n.toLowerCase())) {
          (info.macro === undefined ? refs : deferred).add(n);
        }
      }

      for (const n of info.definitions) {
        defs.add(n);
        local.add(n.toLowerCase());
        if (info.temp) {
          temporary.add(n.toLowerCase());
        }
      }

      for (const n of info.creates) {
        creates.add(n);
      }
      if (info.macro === undefined) {
        for (const n of info.calls) {
          calls.add(n);
        }
      } else {
        macros.set(info.macro, [...info.reads, ...info.calls]);
        defs.add(info.macro);
        creates.add(info.macro);
      }

      target = [...info.definitions][0];
      tempView = info.tempView && {
        name: info.tempView.name,
        sql: parsed.text.slice(info.tempView.offset, stmt.end),
        offset: info.tempView.offset,
      };

      for (const n of info.writes) {
        writes.add(n);
      }

      // A write into the cell's own temporary relation persists nothing.
      const fills =
        info.writes.size > 0 &&
        [...info.writes].every((n) => temporary.has(n.toLowerCase()));

      if (info.kind !== "select" && !info.temp && !fills) {
        mutating = true;
      }
    }
  }

  return {
    defs: [...defs],
    refs: [...refs],
    parsed,
    /** The relations it changes. `shop.*` is everything in a schema it drops. */
    writes: [...writes],
    creates: [...creates],
    calls: [...calls],
    macros,
    deferred: [...deferred],
    statementKind,
    replacements,
    target,
    tempView,
    diagnostics,
    mutating,
  };
}

/** Catalog identity for resolving generated cell names and schema-relative reads. */
export interface Relation {
  kind: "table" | "view";
  name: string;
  schema: string;
  sql: string;
  binding: string;
}

/** Recognizes an unchanged catalog definition across wrapper and formatting edits. */
export function catalogSource<T extends Relation>(
  source: T | undefined,
  sql: string,
  dialect: Dialect,
) {
  return source &&
    (source.sql === sql ||
      fingerprint(source.sql, dialect) === fingerprint(sql, dialect))
    ? source
    : undefined;
}

/** `shop.main.t` as `shop.t`, which reads the same relation. */
const withoutMain = (name: string) => name.replace(/^([^.]+)\.main\./i, "$1.");

const lastPart = (name: string, dialect: Dialect) =>
  readName(tokenize(name, dialect).tokens, 0)?.parts.at(-1)?.toLowerCase();

/** Resolves direct parents and canonicalizes references to the variables they bind. */
export function analyzeDocument(
  document: Document.State,
  dialect: Dialect,
  relations: ReadonlyMap<string, Relation> = new Map(),
  readWrite = true,
) {
  const cells: Record<string, Protocol.CellAnalysis> = {};
  Object.setPrototypeOf(cells, null);
  const owners = new Map<string, Set<Protocol.CellId>>();
  const short = new Map<string, Set<Protocol.CellId>>();

  const register = (map: typeof owners, name: string, id: Protocol.CellId) => {
    const key = name.toLowerCase();
    const ids = map.get(key) ?? new Set();
    ids.add(id);
    map.set(key, ids);
  };

  const source = new Map<
    string,
    { cell: Document.Cell; info: ReturnType<typeof read> }
  >();
  const bindings = new Map<string, string>();
  const parameters = new Set<string>();

  const catalogNames = new Set(
    [...relations.values()].flatMap((r) =>
      [qualified([r.name]), qualified([r.schema, r.name])].map((n) => n.toLowerCase()),
    ),
  );

  const originalDefs = new Set<string>();

  for (const cell of document.cells.values()) {
    const found = analyzeCell(cell.code, dialect);
    // Resolving the names of this document changes these, which other documents share.
    const info = {
      ...found,
      defs: [...found.defs],
      refs: [...found.refs],
      diagnostics: [...found.diagnostics],
    };
    source.set(cell.id, { cell, info });

    for (const name of info.defs) {
      if (!info.replacements.has(name)) {
        originalDefs.add(name.toLowerCase());
      }
    }
  }

  for (const { cell, info } of source.values()) {
    const { parsed } = info;
    const relation = catalogSource(relations.get(cell.id), parsed.text, dialect);
    const binding = bindingName(parsed, cell.name);

    // An import binds a scalar the way a parameter does, so placeholders may name it.
    if ((parsed.kind === "parameter" || parsed.kind === "import") && binding) {
      parameters.add(binding);
    }

    for (const replace of info.replacements) {
      if (
        !relation &&
        (catalogNames.has(replace.toLowerCase()) ||
          originalDefs.has(replace.toLowerCase()))
      ) {
        info.defs = info.defs.filter((n) => n !== replace);

        if (!info.refs.includes(replace)) {
          info.refs.push(replace);
        }
      }
    }

    if (binding) {
      bindings.set(cell.id, binding);
    }
    const defs = new Set(info.defs);

    if (binding) {
      defs.add(binding);
    }

    if (relation) {
      const name = qualified([relation.schema, relation.name]);
      defs.add(name);
      register(short, qualified([relation.name]), cell.id);
    }

    for (const name of defs) {
      const parts = name.endsWith("()")
        ? undefined
        : readName(tokenize(name, dialect).tokens, 0)?.parts;

      if (!relation || parts?.length !== 1 || name === binding) {
        register(owners, name, cell.id);
      }

      if (parts?.length) {
        register(short, qualified(parts.slice(-1)), cell.id);
        register(short, withoutMain(name), cell.id);
      }
    }

    if (!readWrite && info.mutating && !relation) {
      info.diagnostics.push(
        diagnostic(
          cell.code,
          "Persistent changes require a read-write workspace.",
          "read-only",
          undefined,
          undefined,
          "warning",
        ),
      );
    }
    cells[cell.id] = {
      defs: [...defs],
      refs: [],
      parents: [],
      diagnostics: info.diagnostics,
    };
  }

  /** The name `id` binds for the relation another cell spells its own way. */
  const spelled = (id: string, name: string) => {
    const defs = cells[id].defs;
    return (
      defs.find((def) => def.toLowerCase() === name.toLowerCase()) ??
      defs.find((def) => lastPart(def, dialect) === lastPart(name, dialect))
    );
  };

  const macros = new Map([...source.values()].flatMap(({ info }) => [...info.macros]));
  /** The macros among `calls` and what they read, also through each other. */
  const through = (calls: ReadonlyArray<string>) => {
    const found = new Set(calls);

    for (const name of found) {
      for (const read of macros.get(name) ?? []) {
        found.add(read);
      }
    }
    return [...found].filter((name) => candidatesOf(name) !== undefined);
  };
  const candidatesOf = (name: string) => {
    const key = name.toLowerCase();
    return (
      owners.get(key) ??
      short.get(key) ??
      short.get(withoutMain(key)) ??
      // A cell that leaves the schema out makes its relation in one of these.
      owners.get(key.replace(/^(?:main|temp)\./, ""))
    );
  };

  for (const { cell, info } of source.values()) {
    const refs = new Set<string>(),
      parents = new Set<Protocol.CellId>();

    const { parsed } = info;

    if (parsed.kind === "sql") {
      for (const { name, start, end } of parsed.placeholders) {
        if (name && !parameters.has(name)) {
          info.diagnostics.push(
            diagnostic(
              cell.code,
              "Unbound literal parameter: " + name,
              "unbound-parameter",
              parsed.offset(start),
              parsed.offset(end),
            ),
          );
        }
      }
    }

    const reads = [
      ...info.refs,
      ...through(info.calls).filter((name) => !info.macros.has(name)),
    ];

    // A macro is made after the relations it names and reads them for its callers alone,
    // so a change of one leaves the cell that makes the macro as it is.
    for (const name of info.deferred) {
      for (const id of candidatesOf(name) ?? []) {
        if (id !== cell.id) {
          parents.add(id);
        }
      }
    }

    for (const name of reads) {
      const key = name.toLowerCase(),
        relation = relations.get(cell.id);

      const candidates =
        (relation &&
          owners.get(qualified([relation.schema]).toLowerCase() + "." + key)) ||
        candidatesOf(name);

      if (candidates && candidates.size > 1) {
        for (const id of candidates) {
          parents.add(id);
        }
      }
      const parent = candidates?.size === 1 ? [...candidates][0] : undefined;

      if (
        parent === cell.id &&
        relation?.kind === "table" &&
        info.statementKind === "table"
      ) {
        continue;
      }

      if (parent) {
        parents.add(parent);
      }
      refs.add((parent && (bindings.get(parent) ?? spelled(parent, name))) || name);
    }

    cells[cell.id] = { ...cells[cell.id], refs: [...refs], parents: [...parents] };
  }

  for (const [name, ids] of owners) {
    if (ids.size < 2) {
      continue;
    }

    for (const id of ids) {
      const issue = diagnostic(
        "",
        "Multiple cells define " + name,
        "multiple-definitions",
      );
      const owner = source.get(id);
      if (!owner) {
        throw new Error("Missing SQL definition owner " + id);
      }
      owner.info.diagnostics.push({
        ...issue,
        related: ids
          .values()
          .filter((other) => other !== id)
          .map((cell_id) => ({
            cell_id,
            range: null,
            message: "Also defines " + name,
          }))
          .toArray(),
      });
    }
  }

  const indices = new Map<string, number>();

  const stack: Array<string> = [],
    active = new Set<string>();

  function visit(id: string): number {
    const index = indices.size;
    indices.set(id, index);
    let low = index;
    stack.push(id);
    active.add(id);

    for (const parent of cells[id].parents ?? []) {
      const parentIndex = indices.get(parent);
      if (parentIndex === undefined) {
        low = Math.min(low, visit(parent));
      } else if (active.has(parent)) {
        low = Math.min(low, parentIndex);
      }
    }

    if (low !== index) {
      return low;
    }
    const members: Array<string> = [];

    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      active.delete(member);
      members.push(member);

      if (member === id) {
        break;
      }
    }

    if (members.length === 1 && !cells[id].parents?.some((p) => p === id)) {
      return low;
    }

    const foreignKeys = members.every(
      (member) =>
        relations.get(member)?.kind === "table" &&
        source.get(member)?.info.statementKind === "table",
    );

    for (const member of members) {
      const issue = diagnostic(
        "",
        foreignKeys ? "Foreign keys form a cycle" : "Circular relation dependency",
        "cycle-dependencies",
        undefined,
        undefined,
        foreignKeys ? "information" : "error",
      );

      cells[member] = {
        ...cells[member],
        diagnostics: [...cells[member].diagnostics, issue],
      };
    }
    return low;
  }

  for (const cell of document.cells.values()) {
    if (!indices.has(cell.id)) {
      visit(cell.id);
    }
  }

  return cells;
}

/**
 * Orders the requested cells and any prerequisites the runtime needs to evaluate first.
 *
 * With `descendants`, which is the default, the cells that read from the requested
 * ones join as well.
 */
export function executionOrder(
  graph: Readonly<Record<string, Protocol.CellAnalysis>>,
  requested: ReadonlyArray<string>,
  needsParent?: (id: string) => boolean,
  descendants = true,
) {
  const children = new Map<string, Array<string>>();

  for (const [id, cell] of Object.entries(graph)) {
    for (const p of cell.parents ?? []) {
      const list = children.get(p) ?? [];
      list.push(id);
      children.set(p, list);
    }
  }

  const selected = new Set(requested);

  for (const id of descendants ? selected : []) {
    for (const child of children.get(id) ?? []) {
      selected.add(child);
    }
  }

  if (needsParent) {
    for (const id of selected) {
      for (const parent of graph[id]?.parents ?? []) {
        if (needsParent(parent)) {
          selected.add(parent);
        }
      }
    }
  }

  const seen = new Set<string>(),
    sorted: Array<string> = [];

  function visit(id: string) {
    if (seen.has(id) || !selected.has(id)) {
      return;
    }
    seen.add(id);

    for (const p of graph[id]?.parents ?? []) {
      visit(p);
    }
    sorted.push(id);
  }

  for (const id of selected) {
    visit(id);
  }

  return sorted;
}
