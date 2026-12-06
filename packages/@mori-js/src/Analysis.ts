/**
 * Finds what each JavaScript cell defines and reads, and how the cells connect.
 *
 * A cell defines its top-level `const`, `let`, `var`, `function`, and `class`
 * declarations, and the names it assigns at the top level without declaring them.
 * Names that start with `_` stay private to the cell. A cell refers to the public
 * free names it reads that another cell defines or the runtime does not provide, as
 * marimo leaves builtins out of a cell's references. The cells defining them are its
 * parents.
 *
 * {@link analyze} publishes the protocol's `multiple-definitions` and
 * `cycle-dependencies` diagnostics on every cell involved, and a `syntax-error` on a
 * cell that does not parse. A cell that assigns an undeclared name inside a function
 * gets an `undeclared-assignment` error, since its definitions are only what its top
 * level binds, as in marimo, and the assignment would reach the worker's globals.
 * Each is an error, so the cell fails instead of running.
 *
 * A cell whose whole code is `const name = await mori.load(handle);` or
 * `mori.export(name);` is an import or export {@link Form}, which a composite host
 * writes into the notebooks it projects. A form is syntax the runtime executes, not a
 * call to a helper, so a cell that defines `mori` never intercepts one. On a host
 * without a spool, {@link analyze} gives a form a `spool-unavailable` error.
 *
 * @module
 */
import type * as Document from "@mori/core/Document";
import type * as Protocol from "@mori/core/Protocol";
import * as Bindings from "@mori/protocol/Bindings";
import * as Syntax from "@mori/protocol/Syntax";
import * as Acorn from "acorn";
import { Option, Schema } from "effect";
import * as Scope from "eslint-scope";
import type * as ESTree from "estree";

/** A finding about a cell, in the protocol's diagnostic form. */
export type Diagnostic = Protocol.CellAnalysis["diagnostics"][number];

type Range = NonNullable<Diagnostic["range"]>;

/**
 * An import or export cell form.
 *
 * An import binds `name` to the value staged under `handle`, and an import whose handle
 * is null defines the name and fails if it runs. An export captures the value `name`
 * holds.
 */
export type Form =
  | { readonly kind: "load"; readonly name: string; readonly handle: string | null }
  | { readonly kind: "export"; readonly name: string }
  | Live;

/**
 * A live value: `const name = mori.live(value, control)`, which the runtime declares as
 * a runtime binding when it starts. `problem` explains a form whose value or control
 * the runtime cannot declare, which keeps the cell from running.
 */
export type Live = {
  readonly kind: "live";
  readonly name: string;
} & (
  | {
      readonly value: Schema.Json;
      readonly control: Bindings.Control;
      readonly problem: null;
    }
  | { readonly problem: string }
);

/** What one cell declares and reads on its own. */
export interface Cell {
  /** The parsed program, or null when the cell has a syntax error. */
  readonly program: Acorn.Program | null;
  /** Public names the cell defines, in source order. */
  readonly defs: ReadonlyArray<string>;
  /** Every name the cell declares at the top level, including private ones. */
  readonly declared: ReadonlyArray<string>;
  /** Names the cell assigns without declaring them, which it binds like declarations. */
  readonly assigned: ReadonlyArray<string>;
  /** Free names the cell reads. */
  readonly reads: ReadonlyArray<string>;
  /** Where each public name is defined. */
  readonly sites: ReadonlyMap<string, Range>;
  /** The error that keeps the cell from running, whether or not it parsed. */
  readonly error: Diagnostic | null;
  /** The import or export form the cell is, or null for ordinary code. */
  readonly form: Form | null;
}

/** A document's analysis together with each cell's own findings. */
export interface Graph {
  readonly cells: Readonly<Record<string, Protocol.CellAnalysis>>;
  readonly sources: ReadonlyMap<string, Cell>;
}

const source = "js";

/** Parses code the way cells evaluate it: a script whose top level may await. */
const parseProgram = (code: string): Acorn.Program =>
  Acorn.parse(code, {
    ecmaVersion: "latest",
    sourceType: "script",
    allowAwaitOutsideFunction: true,
    allowHashBang: false,
    ranges: true,
  });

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

const isPrivate = (name: string) => name.startsWith("_");

/** Names the worker defines for every cell, besides the JavaScript globals. */
const helpers = new Set(["md", "html", "svg", "chart", "print", "Arrow"]);

/** Whether the runtime provides `name`, so a cell reading it refers to no other cell. */
const provided = (name: string) => helpers.has(name) || name in globalThis;

/** What acorn's syntax errors carry: a message and the offset it points at. */
const decodeSyntaxError = Schema.decodeUnknownOption(
  Schema.Struct({ message: Schema.String, pos: Schema.Number }),
);

/** Whether `node` calls `mori.<method>`. */
const callsMori = (
  node: Acorn.Expression | Acorn.Super | null | undefined,
  method: string,
): node is Acorn.CallExpression =>
  node?.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  !node.callee.computed &&
  node.callee.object.type === "Identifier" &&
  node.callee.object.name === "mori" &&
  node.callee.property.type === "Identifier" &&
  node.callee.property.name === method;

/** The JSON value a literal-only expression spells, or undefined for any other code. */
function literalJson(
  expression:
    | Acorn.Expression
    | Acorn.SpreadElement
    | Acorn.Pattern
    | Acorn.PrivateIdentifier
    | null
    | undefined,
): Schema.Json | undefined {
  if (expression === null || expression === undefined) {
    return undefined;
  }

  switch (expression.type) {
    case "Literal": {
      const value = expression.value;

      if (typeof value === "string" || typeof value === "boolean") {
        return value;
      }
      if (typeof value === "number") {
        return Number.isFinite(value) ? value : undefined;
      }

      return value === null && expression.raw === "null" ? null : undefined;
    }
    case "UnaryExpression": {
      const operand = literalJson(expression.argument);

      return expression.operator === "-" && typeof operand === "number"
        ? -operand
        : undefined;
    }
    case "ArrayExpression": {
      const items = expression.elements.map((element) =>
        element?.type === "SpreadElement" ? undefined : literalJson(element),
      );

      return items.every((item) => item !== undefined) ? items : undefined;
    }
    case "ObjectExpression": {
      const entries: Array<[string, Schema.Json]> = [];

      for (const property of expression.properties) {
        if (
          property.type !== "Property" ||
          property.computed ||
          property.kind !== "init" ||
          property.method
        ) {
          return undefined;
        }
        const key =
          property.key.type === "Identifier"
            ? property.key.name
            : property.key.type === "Literal" && typeof property.key.value === "string"
              ? property.key.value
              : undefined;
        const value = literalJson(property.value);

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

/** Reads the value and control of `mori.live(value, control)`. */
function liveOf(
  name: string,
  args: ReadonlyArray<Acorn.Expression | Acorn.SpreadElement>,
): Live {
  const [first, second, ...rest] = args;
  const value = literalJson(first);
  const options = second === undefined ? {} : literalJson(second);

  if (value === undefined || rest.length > 0) {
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
      problem: "The control of mori.live is a literal object",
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

  return Bindings.accepts(control, value)
    ? { kind: "live", name, value, control, problem: null }
    : { kind: "live", name, problem: `${value} is outside the control of ${name}` };
}

/** The import or export form a program is, or null when it is ordinary code. */
function formOf(program: Acorn.Program): Form | null {
  const [statement, ...rest] = program.body;

  if (statement === undefined || rest.length > 0) {
    return null;
  }

  if (statement.type === "ExpressionStatement") {
    const call = statement.expression;
    const [argument, ...others] = callsMori(call, "export") ? call.arguments : [];

    return argument?.type === "Identifier" && others.length === 0
      ? { kind: "export", name: argument.name }
      : null;
  }

  if (
    statement.type !== "VariableDeclaration" ||
    statement.kind !== "const" ||
    statement.declarations.length !== 1
  ) {
    return null;
  }

  const [declaration] = statement.declarations;
  const init = declaration?.init;

  if (declaration?.id.type === "Identifier" && callsMori(init, "live")) {
    return liveOf(declaration.id.name, init.arguments);
  }

  const call = init?.type === "AwaitExpression" ? init.argument : undefined;
  const [argument, ...others] = callsMori(call, "load") ? call.arguments : [];

  if (
    declaration?.id.type !== "Identifier" ||
    argument?.type !== "Literal" ||
    others.length > 0 ||
    !(typeof argument.value === "string" || argument.raw === "null")
  ) {
    return null;
  }

  return {
    kind: "load",
    name: declaration.id.name,
    handle: typeof argument.value === "string" ? argument.value : null,
  };
}

/** Reads one cell's declarations and free names. */
export function parseCell(code: string): Cell {
  let program: Acorn.Program;

  try {
    program = parseProgram(code);
  } catch (error_) {
    const failure = Option.getOrElse(decodeSyntaxError(error_), () => ({
      message: String(error_),
      pos: 0,
    }));
    const at = failure.pos;
    const message = failure.message;

    return {
      program: null,
      defs: [],
      declared: [],
      assigned: [],
      reads: [],
      sites: new Map(),
      error: error(
        "syntax-error",
        message,
        range(code, at, Math.min(code.length, at + 1)),
      ),
      form: null,
    };
  }

  const form = formOf(program);

  if (form !== null) {
    const binds = form.kind === "load" || form.kind === "live";
    const name = binds && !isPrivate(form.name) ? [form.name] : [];

    return {
      program,
      defs: name,
      declared: binds ? [form.name] : [],
      assigned: [],
      reads: form.kind === "export" ? [form.name] : [],
      sites: new Map(),
      error: null,
      form,
    };
  }

  // SAFETY: acorn parses to ESTree, and `ecmaVersion: "latest"` covers every node
  // eslint-scope visits. acorn declares those nodes with interfaces of its own, which
  // TypeScript compares structurally and finds narrower in places eslint-scope does
  // not read, such as `BlockStatement` appearing among a program's statements.
  // @ts-expect-error acorn's Program is not assignable to the ESTree Program.
  const tree: ESTree.Program = program;
  const manager = Scope.analyze(tree, {
    ecmaVersion: 2026,
    sourceType: "script",
    nodejsScope: true,
  });
  const global = manager.globalScope;
  const top = global?.childScopes[0];
  const sites = new Map<string, Range>();
  const defs: Array<string> = [];
  const declared = new Set<string>();

  for (const variable of top?.variables ?? []) {
    if (variable.name === "arguments") {
      continue;
    }

    declared.add(variable.name);
    const node = variable.defs[0]?.name;

    if (!isPrivate(variable.name)) {
      defs.push(variable.name);

      if (node?.range) {
        sites.set(variable.name, range(code, ...node.range));
      }
    }
  }

  const assigned: Array<string> = [];
  const reads = new Set<string>();

  for (const reference of global?.through ?? []) {
    const name = reference.identifier.name;

    if (
      reference.isWrite() &&
      reference.from.variableScope === top &&
      !declared.has(name)
    ) {
      declared.add(name);
      assigned.push(name);

      if (!isPrivate(name)) {
        defs.push(name);

        if (reference.identifier.range) {
          sites.set(name, range(code, ...reference.identifier.range));
        }
      }
    }
  }

  let nested: Diagnostic | null = null;

  for (const reference of global?.through ?? []) {
    const name = reference.identifier.name;

    if (reference.isRead() && !declared.has(name)) {
      reads.add(name);
    }

    if (reference.isWrite() && !declared.has(name) && reference.identifier.range) {
      nested ??= error(
        "undeclared-assignment",
        "Assigns " + name + " inside a function without declaring it",
        range(code, ...reference.identifier.range),
      );
    }
  }

  return {
    program,
    defs,
    declared: [...declared],
    assigned,
    reads: [...reads],
    sites,
    error: nested,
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
      (name) => !isPrivate(name) && (owners.has(name) || !provided(name)),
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
  code: string,
  node: Acorn.Expression,
): Syntax.Literal | undefined {
  const value = literalJson(node);
  const text = code.slice(node.start, node.end);

  if (typeof value === "boolean") {
    return { kind: "boolean", value, spelling: ["false", "true"] };
  }
  if (typeof value === "string" && node.type === "Literal") {
    return { kind: "text", value, quote: text.startsWith("'") ? "'" : '"' };
  }
  if (typeof value === "number") {
    const integer = !/[.eE]/.test(text) || /^[-+]?0[xob]/i.test(text);

    return !integer || Number.isSafeInteger(value)
      ? { kind: "number", value, integer }
      : undefined;
  }

  return undefined;
}

/**
 * Describes a cell for clients: JavaScript, with a parameter for each literal of a cell
 * whose every statement assigns a number, string, or boolean literal to a name, such as
 * `const growth = 0.08;`.
 */
export function describe(code: string): Syntax.Description {
  const description = {
    language: "javascript",
    parameters: [],
    sql: null,
    manual: false,
  };
  let program: Acorn.Program;

  try {
    program = parseProgram(code);
  } catch {
    return description;
  }
  const parameters: Array<Syntax.Parameter> = [];
  const names = new Set<string>();

  for (const statement of program.body) {
    const assignments =
      statement.type === "VariableDeclaration"
        ? statement.declarations.map((declaration) => ({
            target: declaration.id,
            value: declaration.init,
          }))
        : statement.type === "ExpressionStatement" &&
            statement.expression.type === "AssignmentExpression" &&
            statement.expression.operator === "="
          ? [{ target: statement.expression.left, value: statement.expression.right }]
          : [];

    if (assignments.length === 0) {
      return description;
    }
    for (const { target, value } of assignments) {
      const literal =
        value === null || value === undefined
          ? undefined
          : parameterLiteral(code, value);

      if (
        target.type !== "Identifier" ||
        names.has(target.name) ||
        literal === undefined ||
        value === null ||
        value === undefined
      ) {
        return description;
      }
      names.add(target.name);
      parameters.push({
        name: target.name,
        range: Syntax.range(code, value.start, value.end),
        literal,
      });
    }
  }

  return { ...description, parameters };
}
