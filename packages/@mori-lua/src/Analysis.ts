/**
 * Finds what each Lua cell defines and reads, and how the cells connect.
 *
 * A cell defines the names its top-level `local` statements and `local function`
 * declarations bind, and the globals it assigns outside any function, such as `x = 1`
 * or `function f() end`. Names that start with `_` stay private to the cell. A cell
 * refers to the free names it reads that another cell defines or the runtime does not
 * provide, and the cells defining them are its parents.
 *
 * {@link analyze} publishes the protocol's `multiple-definitions` and
 * `cycle-dependencies` diagnostics on every cell involved, and a `syntax-error` with
 * its position on a cell that does not parse. A function that assigns a global the
 * cell does not define gets an `undeclared-assignment` error, since a cell's
 * definitions are only what its top level binds. Each is an error, so the cell fails
 * instead of running.
 *
 * Cells parse as Lua 5.3 with the Lua 5.4 `<const>` and `<close>` attributes. The last
 * statement decides a cell's output: an explicit `return`, a function call, or an
 * expression on its own lines, such as `total` or `a + b`, which Lua would not accept
 * as a statement, gives the value the cell displays.
 *
 * A cell whose whole code is `local name = mori.load(handle)` or `mori.export(name)`
 * is an import or export {@link Form}, which a composite host writes into the
 * notebooks it projects, and `local name = mori.live(value, control)` declares a
 * runtime binding. On a host without a spool, {@link analyze} gives an import or
 * export a `spool-unavailable` error.
 *
 * @module
 */
import type * as Document from "@mori/core/Document";
import type * as Protocol from "@mori/core/Protocol";
import * as Bindings from "@mori/protocol/Bindings";
import * as Syntax from "@mori/protocol/Syntax";
import luaparse from "luaparse";
import type * as Lua from "luaparse";
import { Option, Schema } from "effect";

/** A finding about a cell, in the protocol's diagnostic form. */
export type Diagnostic = Protocol.CellAnalysis["diagnostics"][number];

type Range = NonNullable<Diagnostic["range"]>;

/**
 * An import or export cell form.
 *
 * An import binds `name` to the value staged under `handle`, and an import whose
 * handle is nil defines the name and fails if it runs. An export captures the value
 * `name` holds.
 */
export type Form =
  | { readonly kind: "load"; readonly name: string; readonly handle: string | null }
  | { readonly kind: "export"; readonly name: string }
  | Live;

/**
 * A live value, `local name = mori.live(value, control)`, which the runtime declares
 * as a runtime binding when it starts. `problem` explains a form whose value or
 * control the runtime cannot declare, which keeps the cell from running.
 */
export type Live = {
  readonly kind: "live";
  readonly name: string;
} & (
  | {
      readonly value: Schema.Json;
      readonly control: Bindings.Control;
      /** Whether the value is a Lua float, as a fractional literal or grid makes it. */
      readonly float: boolean;
      readonly problem: null;
    }
  | { readonly problem: string }
);

/**
 * How a cell's last statement becomes its output: the UTF-16 span of the statement
 * and the source of the values it gives.
 */
export interface Ending {
  readonly start: number;
  readonly end: number;
  readonly values: string;
}

/** What one cell declares and reads on its own. */
export interface Cell {
  /**
   * The code the runtime evaluates: the cell's own code with any Lua 5.4 attribute
   * blanked and `return ` before a trailing expression, or null when it does not parse.
   */
  readonly text: string | null;
  /** The statement that gives the output, or null when the cell displays nothing. */
  readonly ending: Ending | null;
  /** Public names the cell defines, in source order. */
  readonly defs: ReadonlyArray<string>;
  /** Free names the cell reads. */
  readonly reads: ReadonlyArray<string>;
  /** Globals the cell assigns at the top level, which scratch code reads first. */
  readonly assigned: ReadonlyArray<string>;
  /** Where each public name is defined. */
  readonly sites: ReadonlyMap<string, Range>;
  /** The error that keeps the cell from running, whether or not it parsed. */
  readonly error: Diagnostic | null;
  /** The import, export, or live form the cell is, or null for ordinary code. */
  readonly form: Form | null;
}

/** A document's analysis together with each cell's own findings. */
export interface Graph {
  readonly cells: Readonly<Record<string, Protocol.CellAnalysis>>;
  readonly sources: ReadonlyMap<string, Cell>;
}

const source = "lua";

/**
 * Names the runtime gives every cell: Lua 5.4's standard globals and the notebook
 * helpers. A cell reading one refers to no other cell unless a cell defines it.
 */
export const provided: ReadonlySet<string> = new Set([
  "_ENV",
  "_G",
  "_VERSION",
  "assert",
  "collectgarbage",
  "coroutine",
  "debug",
  "dofile",
  "draw",
  "error",
  "getmetatable",
  "io",
  "ipairs",
  "load",
  "loadfile",
  "math",
  "mori",
  "next",
  "os",
  "package",
  "pairs",
  "pcall",
  "print",
  "rawequal",
  "rawget",
  "rawlen",
  "rawset",
  "require",
  "select",
  "setmetatable",
  "string",
  "table",
  "tonumber",
  "tostring",
  "type",
  "utf8",
  "warn",
  "xpcall",
]);

const isPrivate = (name: string) => name.startsWith("_");

/** The LSP position of a UTF-16 offset in `code`. */
function position(code: string, offset: number) {
  const before = code.slice(0, offset).split("\n");

  return { line: before.length - 1, character: before.at(-1)?.length ?? 0 };
}

/** The range of `[start, end)` in `code`. */
const range = (code: string, start: number, end: number): Range => ({
  start: position(code, start),
  end: position(code, end),
});

/** An error diagnostic from this analyzer. */
const error = (
  kind: string,
  message: string,
  at: Range | null,
  related: Diagnostic["related"] = [],
): Diagnostic => ({ source, kind, severity: "error", message, range: at, related });

/** The UTF-16 span luaparse records on a node parsed with `ranges`. */
const Span = Schema.Struct({ range: Schema.Tuple([Schema.Number, Schema.Number]) });
const decodeSpan = Schema.decodeUnknownOption(Span);

function span(node: Lua.Node): readonly [number, number] {
  return Option.match(decodeSpan(node), {
    onNone: () => [0, 0] as const,
    onSome: ({ range }) => range,
  });
}

/** What luaparse's syntax errors carry: a message and the offset it points at. */
const decodeSyntaxError = Schema.decodeUnknownOption(
  Schema.Struct({ message: Schema.String, index: Schema.Number }),
);

const parse = (code: string): Lua.Chunk =>
  luaparse.parse(code, { ranges: true, luaVersion: "5.3", comments: false });

/** A syntax error luaparse threw, with luaparse's position prefix removed. */
function syntaxError(thrown: unknown) {
  const failure = Option.getOrElse(decodeSyntaxError(thrown), () => ({
    message: String(thrown),
    index: 0,
  }));

  return {
    index: failure.index,
    message: failure.message.replace(/^\[\d+:\d+\] /, ""),
  };
}

/** Code luaparse read, with the text it read, which may differ from the cell's code. */
interface Parsed {
  readonly chunk: Lua.Chunk;
  readonly text: string;
}

/** A Lua 5.4 attribute on a local name, such as `<const>`, at `index`. */
const attribute = /^<\s*(?:const|close)\s*>/;

/**
 * Parses `code`, blanking each Lua 5.4 attribute luaparse stops at so the offsets of
 * everything else stay where they are. The answer's `text` is `code` itself, with its
 * attributes, since Lua 5.4 runs them.
 */
function parseAttributed(code: string): Parsed {
  let text = code;

  for (let attempt = 0; ; attempt++) {
    try {
      return { chunk: parse(text), text: code };
    } catch (error_) {
      const { index } = syntaxError(error_);
      const found = attempt < 200 ? attribute.exec(text.slice(index)) : null;
      const before = text.slice(0, index);

      if (found === null || !/\blocal\s+[\p{L}\w\s,]*$/u.test(before)) {
        throw error_;
      }
      text = before + " ".repeat(found[0].length) + text.slice(index + found[0].length);
    }
  }
}

/**
 * Parses a cell, reading a trailing expression on its own lines as the cell's output.
 *
 * When the code does not parse as statements, each line from the end is tried as the
 * start of an expression, with `return ` before it, and the first that parses wins.
 * Otherwise the original error stands.
 */
function parseCellText(code: string): Parsed | { readonly error: Diagnostic } {
  try {
    return parseAttributed(code);
  } catch (error_) {
    const lines = code.split("\n");
    let offset = code.length;

    for (let line = lines.length - 1; line >= 0 && line >= lines.length - 60; line--) {
      offset -= (lines[line]?.length ?? 0) + (line < lines.length - 1 ? 1 : 0);

      if (lines[line]?.trim() === "") {
        continue;
      }
      const start =
        offset + (lines[line]?.length ?? 0) - (lines[line] ?? "").trimStart().length;
      const candidate = code.slice(0, start) + "return " + code.slice(start);

      try {
        return parseAttributed(candidate);
      } catch {
        // Try the expression starting a line earlier.
      }
    }

    const failure = syntaxError(error_);
    const at = Math.min(failure.index, code.length);

    return {
      error: error(
        "syntax-error",
        failure.message,
        range(code, at, Math.min(code.length, at + 1)),
      ),
    };
  }
}

/** Decodes the raw text of a Lua string literal, or undefined for one this reader skips. */
export function stringValue(raw: string): string | undefined {
  const long = /^\[(=*)\[([\s\S]*)\]\1\]$/.exec(raw);

  if (long !== null) {
    const body = long[2] ?? "";

    return body.startsWith("\r\n")
      ? body.slice(2)
      : body.startsWith("\n")
        ? body.slice(1)
        : body;
  }

  const quote = raw[0];

  if ((quote !== '"' && quote !== "'") || raw.at(-1) !== quote || raw.length < 2) {
    return undefined;
  }
  const escapes = new Map([
    ["a", "\u0007"],
    ["b", "\b"],
    ["f", "\f"],
    ["n", "\n"],
    ["r", "\r"],
    ["t", "\t"],
    ["v", "\v"],
    ["\\", "\\"],
    ['"', '"'],
    ["'", "'"],
    ["\n", "\n"],
  ]);
  let text = "";
  const body = raw.slice(1, -1);

  for (let index = 0; index < body.length; index++) {
    const char = body[index] ?? "";

    if (char !== "\\") {
      text += char;
      continue;
    }
    const next = body[index + 1] ?? "";
    const named = escapes.get(next);

    if (named !== undefined) {
      text += named;
      index++;
      continue;
    }
    if (next === "z") {
      index++;
      while (/\s/.test(body[index + 1] ?? "")) {
        index++;
      }
      continue;
    }
    const rest = body.slice(index + 1);
    const escape =
      /^\d{1,3}/.exec(rest) ??
      /^x[0-9a-fA-F]{2}/.exec(rest) ??
      /^u\{[0-9a-fA-F]+\}/.exec(rest);
    const written = escape?.[0];
    const code =
      written === undefined
        ? undefined
        : written.startsWith("x")
          ? Number.parseInt(written.slice(1), 16)
          : written.startsWith("u")
            ? Number.parseInt(written.slice(2, -1), 16)
            : Number(written);

    // A byte above ASCII is part of an encoded character this reader does not rebuild.
    if (
      written === undefined ||
      code === undefined ||
      (!written.startsWith("u") && code > 0x7f) ||
      code > 0x10_ff_ff
    ) {
      return undefined;
    }
    text += String.fromCodePoint(code);
    index += written.length;
  }

  return text;
}

/** The number a numeric literal spells, as Lua reads it. */
function numberValue(node: Lua.NumericLiteral): number {
  return node.value;
}

/** The JSON value a literal-only expression spells, or undefined for any other code. */
function literalJson(node: Lua.Expression | undefined): Schema.Json | undefined {
  switch (node?.type) {
    case "NumericLiteral": {
      const value = numberValue(node);

      return Number.isFinite(value) ? value : undefined;
    }
    case "StringLiteral":
      return stringValue(node.raw);
    case "BooleanLiteral":
      return node.value;
    case "NilLiteral":
      return null;
    case "UnaryExpression": {
      const operand = literalJson(node.argument);

      return node.operator === "-" && typeof operand === "number"
        ? -operand
        : undefined;
    }
    case "TableConstructorExpression": {
      if (node.fields.every((field) => field.type === "TableValue")) {
        const items = node.fields.map((field) => literalJson(field.value));

        if (items.length > 0) {
          return items.every((item) => item !== undefined) ? items : undefined;
        }
      }
      const entries: Array<[string, Schema.Json]> = [];

      for (const field of node.fields) {
        const key =
          field.type === "TableKeyString"
            ? field.key.name
            : field.type === "TableKey" && field.key.type === "StringLiteral"
              ? stringValue(field.key.raw)
              : undefined;
        const value = literalJson(field.value);

        if (key === undefined || value === undefined) {
          return undefined;
        }
        entries.push([key, value]);
      }

      return Object.fromEntries(entries);
    }
    default:
      return undefined;
  }
}

/** Whether `node` calls `mori.<method>`, returning its arguments. */
function moriCall(
  node: Lua.Expression | undefined,
  method: string,
): ReadonlyArray<Lua.Expression> | undefined {
  if (
    node?.type !== "CallExpression" ||
    node.base.type !== "MemberExpression" ||
    node.base.indexer !== "." ||
    node.base.base.type !== "Identifier" ||
    node.base.base.name !== "mori" ||
    node.base.identifier.name !== method
  ) {
    return undefined;
  }

  return node.arguments;
}

/** Reads the value and control of `mori.live(value, control)`. */
function liveOf(name: string, args: ReadonlyArray<Lua.Expression>): Live {
  const [first, second, ...rest] = args;
  const value = literalJson(first);
  const options = second === undefined ? {} : literalJson(second);

  if (value === undefined || value === null || rest.length > 0) {
    return {
      kind: "live",
      name,
      problem: "mori.live takes a literal value and its control",
    };
  }
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    return {
      kind: "live",
      name,
      problem: "The control of mori.live is a literal table",
    };
  }
  let control: Bindings.Control;
  const field = (key: string) =>
    Object.entries(options).find(([entry]) => entry === key)?.[1];

  if (typeof value === "number") {
    const [min, max, step] = [field("min"), field("max"), field("step")];

    if (
      typeof min !== "number" ||
      typeof max !== "number" ||
      typeof step !== "number" ||
      step <= 0 ||
      min > max
    ) {
      return {
        kind: "live",
        name,
        problem:
          "A numeric live value needs { min, max, step } with min ≤ max and step > 0",
      };
    }
    control = { kind: "number", min, max, step };
  } else {
    if (Object.keys(options).length > 0) {
      return {
        kind: "live",
        name,
        problem: "Only a numeric live value takes a control",
      };
    }
    control =
      typeof value === "boolean"
        ? { kind: "boolean" }
        : typeof value === "string"
          ? { kind: "text" }
          : { kind: "json" };
  }

  const written = first?.type === "UnaryExpression" ? first.argument : first;
  const float =
    control.kind === "number" &&
    ((written?.type === "NumericLiteral" &&
      (/^0[xX]/.test(written.raw)
        ? /[.pP]/.test(written.raw)
        : /[.eE]/.test(written.raw))) ||
      ![control.min, control.max, control.step].every((number) =>
        Number.isInteger(number),
      ));

  return Bindings.accepts(control, value)
    ? { kind: "live", name, value, control, float, problem: null }
    : {
        kind: "live",
        name,
        problem: `${JSON.stringify(value)} is outside the control of ${name}`,
      };
}

/** The form a chunk is, or null when it is ordinary code. */
function formOf(chunk: Lua.Chunk): Form | null {
  const [statement, ...rest] = chunk.body;

  if (statement === undefined || rest.length > 0) {
    return null;
  }

  if (statement.type === "CallStatement") {
    const call = statement.expression;
    const [argument, ...others] =
      call.type === "CallExpression" ? (moriCall(call, "export") ?? []) : [];

    return argument?.type === "Identifier" && others.length === 0
      ? { kind: "export", name: argument.name }
      : null;
  }

  const assignment =
    statement.type === "LocalStatement" || statement.type === "AssignmentStatement"
      ? statement
      : null;
  const [target, ...targets] = assignment?.variables ?? [];
  const [init, ...inits] = assignment?.init ?? [];

  if (target?.type !== "Identifier" || targets.length > 0 || inits.length > 0) {
    return null;
  }

  const live = moriCall(init, "live");

  if (live !== undefined) {
    return liveOf(target.name, live);
  }

  const load = moriCall(init, "load");
  const [argument, ...others] = load ?? [];
  const handle =
    argument?.type === "StringLiteral"
      ? stringValue(argument.raw)
      : argument?.type === "NilLiteral"
        ? null
        : undefined;

  return handle === undefined || others.length > 0
    ? null
    : { kind: "load", name: target.name, handle };
}

/** The lexical scopes a walk is inside, innermost first. */
interface Scope {
  readonly names: Set<string>;
  readonly parent: Scope | null;
}

/** What walking a chunk found about its free names. */
interface Walked {
  /** Locals the chunk's own body declares, with their first site. */
  readonly locals: Map<string, readonly [number, number]>;
  /** Globals assigned outside any function, with their first site. */
  readonly globals: Map<string, readonly [number, number]>;
  /** Globals assigned inside functions, with their first site. */
  readonly nested: Map<string, readonly [number, number]>;
  /** Globals read anywhere, in source order. */
  readonly reads: Set<string>;
}

/** Collects a chunk's top-level declarations and the free names it reads and writes. */
function walk(chunk: Lua.Chunk): Walked {
  const found: Walked = {
    locals: new Map(),
    globals: new Map(),
    nested: new Map(),
    reads: new Set(),
  };
  const top: Scope = { names: new Set(), parent: null };

  const resolves = (scope: Scope | null, name: string): boolean =>
    scope !== null && (scope.names.has(name) || resolves(scope.parent, name));

  const declare = (scope: Scope, identifier: Lua.Identifier) => {
    scope.names.add(identifier.name);

    if (scope === top && !found.locals.has(identifier.name)) {
      found.locals.set(identifier.name, span(identifier));
    }
  };

  const write = (identifier: Lua.Identifier, scope: Scope, depth: number) => {
    if (resolves(scope, identifier.name)) {
      return;
    }
    const sites = depth === 0 ? found.globals : found.nested;

    if (!sites.has(identifier.name)) {
      sites.set(identifier.name, span(identifier));
    }
  };

  const block = (body: ReadonlyArray<Lua.Statement>, scope: Scope, depth: number) => {
    for (const statement of body) {
      visitStatement(statement, scope, depth);
    }
  };

  const fn = (node: Lua.FunctionDeclaration, scope: Scope, depth: number) => {
    const inner: Scope = { names: new Set(), parent: scope };

    if (
      node.identifier?.type === "MemberExpression" &&
      node.identifier.indexer === ":"
    ) {
      inner.names.add("self");
    }
    for (const parameter of node.parameters) {
      if (parameter.type === "Identifier") {
        inner.names.add(parameter.name);
      }
    }
    block(node.body, inner, depth + 1);
  };

  const target = (
    node: Lua.Identifier | Lua.MemberExpression | Lua.IndexExpression,
    scope: Scope,
    depth: number,
  ) => {
    if (node.type === "Identifier") {
      write(node, scope, depth);
    } else {
      visitExpression(node.base, scope, depth);

      if (node.type === "IndexExpression") {
        visitExpression(node.index, scope, depth);
      }
    }
  };

  function visitStatement(node: Lua.Statement, scope: Scope, depth: number): void {
    switch (node.type) {
      case "LocalStatement":
        for (const init of node.init) {
          visitExpression(init, scope, depth);
        }
        for (const variable of node.variables) {
          declare(scope, variable);
        }
        return;
      case "AssignmentStatement":
        for (const init of node.init) {
          visitExpression(init, scope, depth);
        }
        for (const variable of node.variables) {
          target(variable, scope, depth);
        }
        return;
      case "CallStatement":
        visitExpression(node.expression, scope, depth);
        return;
      case "FunctionDeclaration":
        if (node.isLocal && node.identifier?.type === "Identifier") {
          declare(scope, node.identifier);
        } else if (node.identifier !== null) {
          target(node.identifier, scope, depth);
        }
        fn(node, scope, depth);
        return;
      case "ReturnStatement":
        for (const argument of node.arguments) {
          visitExpression(argument, scope, depth);
        }
        return;
      case "IfStatement":
        for (const clause of node.clauses) {
          if (clause.type !== "ElseClause") {
            visitExpression(clause.condition, scope, depth);
          }
          block(clause.body, { names: new Set(), parent: scope }, depth);
        }
        return;
      case "WhileStatement":
        visitExpression(node.condition, scope, depth);
        block(node.body, { names: new Set(), parent: scope }, depth);
        return;
      case "DoStatement":
        block(node.body, { names: new Set(), parent: scope }, depth);
        return;
      case "RepeatStatement": {
        const inner: Scope = { names: new Set(), parent: scope };

        block(node.body, inner, depth);
        visitExpression(node.condition, inner, depth);
        return;
      }
      case "ForNumericStatement": {
        visitExpression(node.start, scope, depth);
        visitExpression(node.end, scope, depth);

        if (node.step !== null) {
          visitExpression(node.step, scope, depth);
        }
        const inner: Scope = { names: new Set([node.variable.name]), parent: scope };

        block(node.body, inner, depth);
        return;
      }
      case "ForGenericStatement": {
        for (const iterator of node.iterators) {
          visitExpression(iterator, scope, depth);
        }
        const inner: Scope = {
          names: new Set(node.variables.map((variable) => variable.name)),
          parent: scope,
        };

        block(node.body, inner, depth);
        return;
      }
      case "LabelStatement":
      case "BreakStatement":
      case "GotoStatement":
        return;
    }
  }

  function visitExpression(node: Lua.Expression, scope: Scope, depth: number): void {
    switch (node.type) {
      case "Identifier":
        if (!resolves(scope, node.name)) {
          found.reads.add(node.name);
        }
        return;
      case "FunctionDeclaration":
        fn(node, scope, depth);
        return;
      case "TableConstructorExpression":
        for (const field of node.fields) {
          if (field.type === "TableKey") {
            visitExpression(field.key, scope, depth);
          }
          visitExpression(field.value, scope, depth);
        }
        return;
      case "BinaryExpression":
      case "LogicalExpression":
        visitExpression(node.left, scope, depth);
        visitExpression(node.right, scope, depth);
        return;
      case "UnaryExpression":
        visitExpression(node.argument, scope, depth);
        return;
      case "MemberExpression":
        visitExpression(node.base, scope, depth);
        return;
      case "IndexExpression":
        visitExpression(node.base, scope, depth);
        visitExpression(node.index, scope, depth);
        return;
      case "CallExpression":
        visitExpression(node.base, scope, depth);
        for (const argument of node.arguments) {
          visitExpression(argument, scope, depth);
        }
        return;
      case "TableCallExpression":
        visitExpression(node.base, scope, depth);
        visitExpression(node.arguments, scope, depth);
        return;
      case "StringCallExpression":
        visitExpression(node.base, scope, depth);
        visitExpression(node.argument, scope, depth);
        return;
      case "StringLiteral":
      case "NumericLiteral":
      case "BooleanLiteral":
      case "NilLiteral":
      case "VarargLiteral":
        return;
    }
  }

  block(chunk.body, top, 0);

  return found;
}

/** The statement that gives a chunk's output, when its last statement gives one. */
function endingOf(chunk: Lua.Chunk, text: string): Ending | null {
  const last = chunk.body.at(-1);

  if (last?.type === "ReturnStatement") {
    const [start, end] = span(last);

    // The values keep their parentheses and line breaks, which the argument ranges
    // leave out.
    return {
      start,
      end,
      values: text
        .slice(start + "return".length, end)
        .replace(/^[ \t]+/, "")
        .replace(/;\s*$/, ""),
    };
  }
  if (last?.type === "CallStatement") {
    const [start, end] = span(last);

    return { start, end, values: text.slice(start, end) };
  }

  return null;
}

/** Reads one cell's declarations, free names, form, and output. */
export function parseCell(code: string): Cell {
  const parsed = parseCellText(code);

  if ("error" in parsed) {
    return {
      text: null,
      ending: null,
      defs: [],
      reads: [],
      assigned: [],
      sites: new Map(),
      error: parsed.error,
      form: null,
    };
  }

  const { chunk, text } = parsed;
  const form = formOf(chunk);

  if (form !== null) {
    const binds = form.kind !== "export";

    return {
      text,
      ending: null,
      defs: binds && !isPrivate(form.name) ? [form.name] : [],
      reads: form.kind === "export" ? [form.name] : [],
      assigned: [],
      sites: new Map(),
      error: null,
      form,
    };
  }

  const walked = walk(chunk);
  const defs: Array<string> = [];
  const sites = new Map<string, Range>();
  const defines = (name: string, at: readonly [number, number]) => {
    if (!isPrivate(name) && !defs.includes(name)) {
      defs.push(name);
      sites.set(name, range(code, at[0], at[1]));
    }
  };

  for (const [name, at] of [...walked.locals, ...walked.globals].sort(
    ([, a], [, b]) => a[0] - b[0],
  )) {
    defines(name, at);
  }

  const declared = new Set([...walked.locals.keys(), ...walked.globals.keys()]);
  const nested = [...walked.nested].find(([name]) => !declared.has(name));

  return {
    text,
    ending: endingOf(chunk, text),
    defs,
    reads: [...walked.reads].filter((name) => !declared.has(name)),
    assigned: [...walked.globals.keys()],
    sites,
    error:
      nested === undefined
        ? null
        : error(
            "undeclared-assignment",
            "Assigns " +
              nested[0] +
              " inside a function without defining it in the cell",
            range(code, nested[1][0], nested[1][1]),
          ),
    form: null,
  };
}

/** Finds the strongly connected cells that depend on each other. */
function cycles(parents: ReadonlyMap<string, ReadonlyArray<string>>) {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: Array<string> = [];
  const active = new Set<string>();
  const found: Array<Array<string>> = [];

  const visit = (id: string) => {
    const at = index.size;

    index.set(id, at);
    low.set(id, at);
    stack.push(id);
    active.add(id);

    for (const parent of parents.get(id) ?? []) {
      if (!index.has(parent)) {
        visit(parent);
        low.set(id, Math.min(low.get(id) ?? at, low.get(parent) ?? at));
      } else if (active.has(parent)) {
        low.set(id, Math.min(low.get(id) ?? at, index.get(parent) ?? at));
      }
    }

    if (low.get(id) !== at) {
      return;
    }
    const members: Array<string> = [];

    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      active.delete(member);
      members.push(member);

      if (member === id) {
        break;
      }
    }

    if (members.length > 1 || (parents.get(id) ?? []).includes(id)) {
      found.push(members);
    }
  };

  for (const id of parents.keys()) {
    if (!index.has(id)) {
      visit(id);
    }
  }

  return found;
}

/**
 * Analyzes every cell of one revision.
 *
 * Without `spool`, which is the default, import and export forms get a
 * `spool-unavailable` error, since the host has no values to give them.
 */
export function analyze(
  document: Document.State,
  options: { readonly spool?: boolean | undefined } = {},
): Graph {
  const sources = new Map<string, Cell>();
  const owners = new Map<string, Array<Protocol.CellId>>();

  for (const cell of document.cells.values()) {
    const parsed = parseCell(cell.code);

    sources.set(cell.id, parsed);

    for (const name of parsed.defs) {
      owners.set(name, [...(owners.get(name) ?? []), cell.id]);
    }
  }

  const refs = new Map<string, Array<string>>();
  const parents = new Map<string, Array<Protocol.CellId>>();
  const diagnostics = new Map<string, Array<Diagnostic>>();

  for (const { id } of document.cells.values()) {
    const parsed = sources.get(id);
    const names = (parsed?.reads ?? []).filter(
      (name) => !isPrivate(name) && (owners.has(name) || !provided.has(name)),
    );
    const from = new Set(names.flatMap((name) => owners.get(name) ?? []));

    from.delete(id);
    refs.set(id, names);
    parents.set(id, [...from]);
    diagnostics.set(id, [
      ...(parsed?.error ? [parsed.error] : []),
      ...(parsed?.form?.kind === "live" && parsed.form.problem !== null
        ? [error("invalid-live-value", parsed.form.problem, null)]
        : []),
      ...(parsed?.form && parsed.form.kind !== "live" && options.spool !== true
        ? [
            error(
              "spool-unavailable",
              "This host has no spool, so mori.load and mori.export cannot run here",
              null,
            ),
          ]
        : []),
    ]);
  }

  for (const [name, definers] of owners) {
    if (definers.length < 2) {
      continue;
    }
    const related = definers.map((cellId) => ({
      cell_id: cellId,
      range: sources.get(cellId)?.sites.get(name) ?? null,
      message: "Defines " + name,
    }));

    for (const cellId of definers) {
      diagnostics
        .get(cellId)
        ?.push(
          error(
            "multiple-definitions",
            "Multiple cells define " + name,
            sources.get(cellId)?.sites.get(name) ?? null,
            related,
          ),
        );
    }
  }

  const order = [...document.cells.values()].map((cell) => cell.id);

  for (const found of cycles(parents)) {
    const members = order.filter((id) => found.includes(id));
    const related = members.flatMap((child) =>
      members.flatMap((parent) => {
        if (!(parents.get(child) ?? []).includes(parent)) {
          return [];
        }
        const through = (refs.get(child) ?? []).filter((name) =>
          (owners.get(name) ?? []).includes(parent),
        );

        return [
          {
            cell_id: child,
            range: null,
            message: "Depends on " + parent + " through " + through.join(", "),
          },
        ];
      }),
    );

    for (const member of members) {
      diagnostics
        .get(member)
        ?.push(
          error(
            "cycle-dependencies",
            "These cells depend on each other",
            null,
            related,
          ),
        );
    }
  }

  const cells: Record<string, Protocol.CellAnalysis> = {};

  for (const id of sources.keys()) {
    cells[id] = {
      defs: sources.get(id)?.defs ?? [],
      refs: refs.get(id) ?? [],
      parents: parents.get(id) ?? [],
      diagnostics: diagnostics.get(id) ?? [],
    };
  }

  return { cells, sources };
}

/** The first error diagnostic on a cell, which keeps it from running. */
export const blocking = (analysis: Protocol.CellAnalysis | undefined) =>
  analysis?.diagnostics.find((diagnostic) => diagnostic.severity === "error");

/**
 * Orders cells so each comes after its parents, breaking ties by document order.
 *
 * Cells in a cycle keep document order among themselves.
 */
export function topological(
  graph: Graph,
  selected: ReadonlySet<string>,
  order: ReadonlyArray<string>,
): Array<string> {
  const sorted: Array<string> = [];
  const seen = new Set<string>();

  const visit = (id: string) => {
    if (seen.has(id) || !selected.has(id)) {
      return;
    }
    seen.add(id);

    for (const parent of graph.cells[id]?.parents ?? []) {
      visit(parent);
    }
    sorted.push(id);
  };

  for (const id of order) {
    visit(id);
  }

  return sorted;
}

/** The cells that read, directly or not, from any of `roots`. */
export function descendants(graph: Graph, roots: Iterable<string>): Set<string> {
  const children = new Map<string, Array<string>>();

  for (const [id, cell] of Object.entries(graph.cells)) {
    for (const parent of cell.parents ?? []) {
      children.set(parent, [...(children.get(parent) ?? []), id]);
    }
  }
  const found = new Set<string>();
  const queue = [...roots];

  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const child of children.get(id) ?? []) {
      if (!found.has(child)) {
        found.add(child);
        queue.push(child);
      }
    }
  }

  return found;
}

/** The literal a parameter assignment writes, or undefined for any other expression. */
function parameterLiteral(
  text: string,
  node: Lua.Expression,
): Syntax.Literal | undefined {
  const value = literalJson(node);
  const [start, end] = span(node);
  const written = text.slice(start, end);

  if (typeof value === "boolean") {
    return { kind: "boolean", value, spelling: ["false", "true"] };
  }
  if (
    typeof value === "string" &&
    node.type === "StringLiteral" &&
    (written.startsWith('"') || written.startsWith("'"))
  ) {
    return { kind: "text", value, quote: written.startsWith("'") ? "'" : '"' };
  }
  if (typeof value === "number" && node.type !== "TableConstructorExpression") {
    const integer = /^-?\s*0[xX]/.test(written)
      ? !/[.pP]/.test(written)
      : !/[.eE]/.test(written);

    return !integer || Number.isSafeInteger(value)
      ? { kind: "number", value, integer }
      : undefined;
  }

  return undefined;
}

/**
 * Describes a cell for clients: Lua, with a parameter for each literal of a cell whose
 * every statement assigns number, string, or boolean literals to names, such as
 * `local floor = 160`.
 */
export function describe(code: string): Syntax.Description {
  const description = { language: "lua", parameters: [], sql: null, manual: false };
  let chunk: Lua.Chunk;
  let text: string;

  try {
    ({ chunk, text } = parseAttributed(code));
  } catch {
    return description;
  }
  const parameters: Array<Syntax.Parameter> = [];
  const names = new Set<string>();

  for (const statement of chunk.body) {
    if (
      (statement.type !== "LocalStatement" &&
        statement.type !== "AssignmentStatement") ||
      statement.variables.length !== statement.init.length
    ) {
      return description;
    }
    for (const [index, target] of statement.variables.entries()) {
      const value = statement.init[index];
      const literal = value === undefined ? undefined : parameterLiteral(text, value);

      if (
        target.type !== "Identifier" ||
        names.has(target.name) ||
        literal === undefined ||
        value === undefined
      ) {
        return description;
      }
      const [start, end] = span(value);

      names.add(target.name);
      parameters.push({
        name: target.name,
        range: Syntax.range(code, start, end),
        literal,
      });
    }
  }

  return { ...description, parameters };
}

/** Whether `name` is a Lua identifier other than a reserved word. */
export const isIdentifier = (name: string): boolean =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !keywords.has(name);

const keywords = new Set([
  "and",
  "break",
  "do",
  "else",
  "elseif",
  "end",
  "false",
  "for",
  "function",
  "goto",
  "if",
  "in",
  "local",
  "nil",
  "not",
  "or",
  "repeat",
  "return",
  "then",
  "true",
  "until",
  "while",
]);

/** Quotes text as a Lua string literal that reads back as the same text. */
export function quote(text: string): string {
  let quoted = '"';

  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;

    quoted +=
      char === "\\" || char === '"'
        ? "\\" + char
        : char === "\n"
          ? String.raw`\n`
          : code < 0x20 || code === 0x7f
            ? "\\" + String(code).padStart(3, "0")
            : char;
  }

  return quoted + '"';
}
