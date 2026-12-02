/** Query scopes and projection names for incomplete SQL. @module */
import type * as Sql from "@mori/protocol/Sql";
import { identifier, keyword, readName, tokenize } from "../Lexer.ts";
import type { Dialect, Token } from "../Lexer.ts";

type Column = Pick<Sql.Relation["columns"][number], "name" | "type"> & {
  quoted?: boolean;
};
type Columns = ReadonlyArray<Column | undefined>;
interface Projection {
  columns: Columns;
  complete: boolean;
}
interface Source {
  alias: string;
  projection: Projection;
}
interface Cte {
  name: Token;
  body: Range;
  names: ReadonlyArray<Token>;
}
type Ctes = ReadonlyMap<string, { name: Token; project: () => Projection }>;
interface Range {
  start: number;
  end: number;
}
interface Scope {
  ctes: Ctes;
  sources: ReadonlyArray<Source>;
  relationPosition: boolean;
}

const unknown: Projection = { columns: [], complete: false };
const key = (value: string) => value.toLowerCase();
const named = (token: Token): Column => ({
  name: token.value,
  type: "",
  quoted: token.kind === "identifier",
});

const queryHeads = new Set(["SELECT", "WITH", "VALUES", "FROM", "TABLE"]);
const compounds = new Set(["UNION", "INTERSECT", "EXCEPT"]);
const clauses = new Set([
  "WHERE",
  "GROUP",
  "ORDER",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "WINDOW",
  "QUALIFY",
  "RETURNING",
  "SET",
  "VALUES",
  "SELECT",
  "FOR",
  "PIVOT",
  "UNPIVOT",
  "SAMPLE",
  "USING",
]);
const sourceHeads = new Set(["FROM", "JOIN", "UPDATE", "INTO"]);
export const reserved = new Set([
  ...queryHeads,
  ...compounds,
  ...clauses,
  ...sourceHeads,
  ..."ALL AND ANTI AS ASC BY CASE CAST COLLATE CREATE CROSS DELETE DESC DISTINCT DROP ELSE END FALSE FILTER FULL IN INDEXED INNER INSERT IS LATERAL LEFT LIKE MATERIALIZED NATURAL NOT NULL ON ONLY OR OUTER OVER PARTITION RECURSIVE RIGHT SEMI TABLE THEN TRUE VIEW WHEN".split(
    " ",
  ),
]);

const nameToken = (t: Token | undefined) => identifier(t) && !reserved.has(keyword(t));
const symbol = (t: Token | undefined, value: string) =>
  t?.kind === "symbol" && t.value === value;

const closing = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);

export function catalogQualifier(
  relation: Sql.Relation,
  parts: ReadonlyArray<string>,
  dialect: Dialect,
) {
  const reference =
    readName(tokenize(relation.reference, dialect).tokens, 0)?.parts ?? [];
  const schemas = reference.slice(0, -1).map(key);
  return (
    (parts.length === schemas.length &&
      parts.every((part, i) => part === schemas[i])) ||
    (dialect === "duckdb" &&
      relation.schema === "temp" &&
      parts[0] === "temp" &&
      parts[1] === "main" &&
      parts.length === 2) ||
    (dialect === "duckdb" &&
      schemas[1] === "main" &&
      parts.length === 1 &&
      parts[0] === schemas[0])
  );
}

function rename(projection: Projection, labels: ReadonlyArray<Token>, exact: boolean) {
  if (labels.length === 0) {
    return projection;
  }
  return {
    columns: [
      ...labels.map(named),
      ...(exact || !projection.complete ? [] : projection.columns.slice(labels.length)),
    ],
    complete: exact || projection.complete,
  };
}

function visible(local: ReadonlyArray<Source>, outer: ReadonlyArray<Source>) {
  const aliases = new Set(local.map((source) => key(source.alias)));
  return [...local, ...outer.filter((source) => !aliases.has(key(source.alias)))];
}

export function completionScope(
  tokens: ReadonlyArray<Token>,
  caret: number,
  target: number,
  dialect: Dialect,
  relations: ReadonlyArray<Sql.Relation>,
) {
  const ends = new Map<number, number>();
  const stack: Array<number> = [];
  for (const [i, token] of tokens.entries()) {
    if (token.kind !== "symbol") {
      continue;
    }
    if (closing.has(token.value)) {
      stack.push(i);
    } else if (token.value === closing.get(tokens[stack.at(-1) ?? -1]?.value ?? "")) {
      const open = stack.pop();
      if (open !== undefined) {
        ends.set(open, i);
      }
    }
  }

  const head = (i: number) => keyword(tokens[i]);
  const is = (i: number, value: string) => symbol(tokens[i], value);
  const group = (i: number, end: number) => ({
    start: i + 1,
    end: Math.min(ends.get(i) ?? end, end),
  });

  function* top({ start, end }: Range) {
    for (let i = start; i < end; i++) {
      yield i;
      if (tokens[i].kind === "symbol" && closing.has(tokens[i].value)) {
        i = group(i, end).end;
      }
    }
  }

  const contains = ({ start, end }: Range) =>
    (tokens[start - 1]?.end ?? 0) <= caret && caret <= (tokens[end]?.start ?? Infinity);

  function columnList(open: number, end: number) {
    const close = ends.get(open);
    if (!is(open, "(") || close === undefined || close >= end) {
      return undefined;
    }

    const labels: Array<Token> = [];
    for (let i = open + 1; i < close; i += 2) {
      if (!nameToken(tokens[i]) || (i + 1 < close && !is(i + 1, ","))) {
        return undefined;
      }
      labels.push(tokens[i]);
    }
    return labels.length > 0 && !is(close - 1, ",")
      ? { labels, end: close + 1 }
      : undefined;
  }

  function withClause({ start, end }: Range) {
    const declarations: Array<Cte> = [];
    if (head(start) !== "WITH") {
      return { declarations, start, recursive: false };
    }

    let i = start + 1;
    const recursive = head(i) === "RECURSIVE";
    if (recursive) {
      i++;
    }
    while (i < end && nameToken(tokens[i])) {
      const name = tokens[i++];
      const columns = columnList(i, end);
      i = columns?.end ?? i;
      if (head(i++) !== "AS") {
        break;
      }
      if (head(i) === "NOT") {
        i++;
      }
      if (head(i) === "MATERIALIZED") {
        i++;
      }
      if (!is(i, "(")) {
        break;
      }
      const body = group(i, end);
      declarations.push({ name, body, names: columns?.labels ?? [] });
      i = body.end + 1;
      if (!is(i, ",") || i >= end) {
        break;
      }
      i++;
    }
    return { declarations, start: Math.min(i, end), recursive };
  }

  function lookup(parts: ReadonlyArray<string>, ctes: Ctes): Projection {
    const name = key(parts.at(-1) ?? "");
    const cte = parts.length === 1 ? ctes.get(name) : undefined;
    if (cte) {
      return cte.project();
    }

    const candidates = relations.filter((entry) => key(entry.name) === name);
    let relation: Sql.Relation | undefined;
    if (parts.length > 1) {
      const qualifiers = parts.slice(0, -1).map(key);
      const matches = candidates.filter((entry) =>
        catalogQualifier(entry, qualifiers, dialect),
      );
      relation = matches.length === 1 ? matches[0] : undefined;
    } else {
      relation =
        candidates.find((entry) => entry.schema === "temp") ??
        candidates.find((entry) => entry.schema === "main") ??
        (candidates.length === 1 ? candidates[0] : undefined);
    }
    return relation && relation.columns.length
      ? { columns: relation.columns, complete: true }
      : unknown;
  }

  const resolving = new Set<Cte>();
  function bindings(range: Range, inherited: Ctes, depth: number) {
    const { declarations, start, recursive } = withClause(range);
    const local = new Map(inherited);
    const bodies: Array<{ body: Range; ctes: Ctes }> = [];

    for (const cte of declarations) {
      // SQLite resolves forward references. DuckDB binds each declaration in order.
      const visible = dialect === "sqlite" ? local : new Map(local);
      let projection: Projection | undefined;
      const binding = {
        name: cte.name,
        project: (): Projection => {
          if (dialect === "sqlite" && cte.names.length) {
            return rename(unknown, cte.names, true);
          }
          if (projection) {
            return projection;
          }
          if (resolving.has(cte) || resolving.size >= 64) {
            return rename(unknown, cte.names, false);
          }
          resolving.add(cte);
          const shape = project(cte.body, visible, [], depth + 1);
          resolving.delete(cte);
          projection = rename(shape, cte.names, false);
          return projection;
        },
      };
      if (recursive && dialect === "duckdb") {
        visible.set(key(cte.name.value), binding);
      }
      local.set(key(cte.name.value), binding);
      bodies.push({ body: cte.body, ctes: visible });
    }

    return { bodies, ctes: local, main: { start, end: range.end } };
  }

  function block(
    range: Range,
    ctes: Ctes,
    outer: ReadonlyArray<Source>,
    depth: number,
  ) {
    const sources: Array<Source> = [];
    const derived = new Map<number, ReadonlyArray<Source>>();
    let inFrom = false;
    let relationPosition = false;
    let coalesced = false;
    let transformed = false;

    for (const i of top(range)) {
      const word = head(i);
      if (word === "NATURAL" || (inFrom && word === "USING")) {
        coalesced = true;
      }
      if ((word === "PIVOT" || word === "UNPIVOT") && inFrom) {
        transformed = true;
      }
      const from = word === "FROM" && head(i - 1) !== "DISTINCT";
      const startsSource =
        from ||
        (sourceHeads.has(word) && word !== "FROM") ||
        (inFrom && is(i, ",")) ||
        (i === range.start && word === "TABLE");
      if (clauses.has(word) && word !== "USING") {
        inFrom = false;
      }
      if (!startsSource) {
        if (["TABLE", "VIEW"].includes(word) && target === i + 1) {
          relationPosition = true;
        }
        continue;
      }
      if (from || word === "JOIN") {
        inFrom = true;
      }

      let at = i + 1;
      if (head(at) === "LATERAL" || head(at) === "ONLY") {
        at++;
      }
      if (word === "UPDATE" && head(at) === "OR") {
        at += 2;
      }
      if (target === at) {
        relationPosition = true;
      }

      let projection = unknown;
      let alias = "";
      if (is(at, "(")) {
        const body = group(at, range.end);
        const parents = dialect === "duckdb" ? visible(sources, outer) : outer;
        derived.set(at, parents);
        projection = project(body, ctes, parents, depth + 1);
        at = body.end + 1;
      } else {
        const relation = nameToken(tokens[at]) && readName(tokens, at);
        if (!relation || relation.end > range.end) {
          // A missing source still leaves the width of SELECT * indeterminate.
          sources.push({ alias, projection });
          continue;
        }
        alias = relation.parts.at(-1) ?? "";
        at = relation.end;

        if (is(at, "(") && word !== "INTO" && word !== "UPDATE") {
          at = group(at, range.end).end + 1;
        } else {
          projection = lookup(relation.parts, ctes);
        }
      }

      if (head(at) === "AS") {
        at++;
      }
      if (at < range.end && nameToken(tokens[at])) {
        alias = tokens[at++].value;
        if (dialect === "duckdb") {
          const columns = columnList(at, range.end);
          projection = rename(projection, columns?.labels ?? [], false);
        }
      }
      sources.push({ alias, projection });
    }

    return { sources, derived, relationPosition, coalesced, transformed };
  }

  function projectionAlias(start: number, positions: ReadonlyArray<number>) {
    const last = positions.at(-1) ?? -1;
    if (!nameToken(tokens[last])) {
      return undefined;
    }
    if (positions.length >= 3 && head(positions.at(-2) ?? -1) === "AS") {
      return tokens[last];
    }

    // A trailing identifier after a single expression can be an implicit alias.
    // For more complex expressions require AS, since the last word may be an operand.
    if (last <= start || tokens[last - 1].end === tokens[last].start) {
      return undefined;
    }
    const atom = tokens[start];
    const reference = readName(tokens, start);
    const call =
      reference && is(reference.end, "(") && ends.get(reference.end) === last - 1;
    const parenthesized = is(start, "(") && ends.get(start) === last - 1;
    const literal =
      ["string", "number"].includes(atom.kind) ||
      ["NULL", "TRUE", "FALSE"].includes(head(start));
    const simple =
      (nameToken(atom) && reference?.end === last) || (literal && start + 1 === last);
    const caseExpression = head(start) === "CASE" && head(last - 1) === "END";
    return simple || call || parenthesized || caseExpression ? tokens[last] : undefined;
  }

  function project(
    range: Range,
    inherited: Ctes,
    outer: ReadonlyArray<Source>,
    depth: number,
  ): Projection {
    if (depth >= 64 || range.start >= range.end) {
      return unknown;
    }
    if (is(range.start, "(") && ends.get(range.start) === range.end - 1) {
      return project(group(range.start, range.end), inherited, outer, depth + 1);
    }
    const { ctes, main } = bindings(range, inherited, depth);
    const first = head(main.start);
    if (!["SELECT", "TABLE", "FROM"].includes(first)) {
      return unknown;
    }

    const positions = [...top(main)];
    const end = positions.find((i) => compounds.has(head(i))) ?? main.end;
    const { sources, coalesced, transformed } = block(
      { start: main.start, end },
      ctes,
      outer,
      depth,
    );
    const select = positions.find((i) => i < end && head(i) === "SELECT");

    function star(qualifier?: string): Projection {
      const eligible =
        qualifier === undefined
          ? sources
          : visible(sources, outer).filter(
              (source) => key(source.alias) === key(qualifier),
            );
      if (
        !eligible.length ||
        (qualifier !== undefined && eligible.length !== 1) ||
        (qualifier === undefined && coalesced) ||
        transformed
      ) {
        return unknown;
      }
      return {
        columns: eligible.flatMap((source) => source.projection.columns),
        complete: eligible.every((source) => source.projection.complete),
      };
    }

    if (select === undefined) {
      return star();
    }

    let start = select + 1;
    if (["ALL", "DISTINCT"].includes(head(start))) {
      start++;
    }
    if (head(start) === "ON" && is(start + 1, "(")) {
      start = group(start + 1, end).end + 1;
    }
    const columns: Array<Column | undefined> = [];
    let complete = true;
    let items: Array<number> = [];

    const append = (stop: number) => {
      const alias = projectionAlias(start, items);
      const reference = nameToken(tokens[start]) && readName(tokens, start);
      if (alias !== undefined) {
        columns.push(named(alias));
      } else if (items.length === 1 && is(start, "*")) {
        const shape = star();
        columns.push(...shape.columns);
        complete &&= shape.complete;
      } else if (
        reference &&
        reference.end === stop - 2 &&
        is(stop - 2, ".") &&
        is(stop - 1, "*")
      ) {
        const shape = star(reference.parts.at(-1));
        columns.push(...shape.columns);
        complete &&= shape.complete;
      } else if (
        reference &&
        reference.end === stop &&
        reference.parts.every((part) => part.length > 0)
      ) {
        columns.push(named(tokens[stop - 1]));
      } else {
        columns.push(undefined);
      }
      items = [];
    };

    for (const i of positions) {
      if (i < start) {
        continue;
      }
      if (
        i >= end ||
        (head(i) === "FROM" && head(i - 1) !== "DISTINCT") ||
        clauses.has(head(i))
      ) {
        break;
      }
      if (is(i, ",")) {
        append(i);
        start = i + 1;
      } else {
        items.push(i);
      }
    }
    if (items.length) {
      const last = items.at(-1) ?? start;
      const stop =
        tokens[last].kind === "symbol" && closing.has(tokens[last].value)
          ? group(last, end).end + 1
          : last + 1;
      append(stop);
    }
    return { columns, complete };
  }

  function atCaret(
    range: Range,
    inherited: Ctes,
    outer: ReadonlyArray<Source>,
    depth: number,
  ): Scope {
    if (depth >= 64) {
      return { ctes: inherited, sources: [], relationPosition: false };
    }

    const command = head(range.start);
    if (["CREATE", "EXPLAIN", "INSERT"].includes(command)) {
      for (const i of top(range)) {
        if (
          head(i) === "WITH" &&
          caret >= tokens[i].start &&
          (command !== "CREATE" || head(i - 1) === "AS")
        ) {
          return atCaret({ start: i, end: range.end }, inherited, outer, depth + 1);
        }
      }
    }

    const { bodies, ctes, main } = bindings(range, inherited, depth);
    const declaration = bodies.find(({ body }) => contains(body));
    if (declaration) {
      return atCaret(declaration.body, declaration.ctes, outer, depth + 1);
    }

    let start = main.start;
    let end = main.end;
    for (const i of top(main)) {
      if (compounds.has(head(i))) {
        if (caret <= tokens[i].start) {
          end = i;
          break;
        }
        start = ["ALL", "DISTINCT"].includes(head(i + 1)) ? i + 2 : i + 1;
      }
    }

    const current = { start, end };
    const { sources, derived, relationPosition } = block(current, ctes, outer, depth);
    const available = visible(sources, outer);
    function nested(
      range: Range,
      parents: ReadonlyArray<Source>,
      depth: number,
    ):
      | {
          body: Range;
          parents: ReadonlyArray<Source>;
        }
      | undefined {
      if (depth >= 64) {
        return undefined;
      }
      for (const i of top(range)) {
        if (tokens[i].kind !== "symbol" || !closing.has(tokens[i].value)) {
          continue;
        }
        const body = group(i, range.end);
        if (!contains(body)) {
          continue;
        }
        const inherited = derived.get(i) ?? parents;
        if (is(i, "(") && queryHeads.has(head(body.start))) {
          return { body, parents: inherited };
        }
        return nested(body, inherited, depth + 1);
      }
      return undefined;
    }

    const child = nested(current, available, depth);
    if (child) {
      return atCaret(child.body, ctes, child.parents, depth + 1);
    }
    return { ctes, sources: available, relationPosition };
  }

  return atCaret({ start: 0, end: tokens.length }, new Map(), [], 0);
}
