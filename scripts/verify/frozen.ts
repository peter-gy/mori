/**
 * Finds the state a spec as written never changes, and why.
 *
 * It starts from the guess that every variable keeps its first value. A write that can
 * give a variable another value, and that the spec can reach while the rest of the guess
 * holds, takes the variable out of it. What is left at the end changes in no run of the
 * spec as written, however long the way from `variant` to it is.
 *
 * What this can't follow counts as a change, so a variable is never called frozen because
 * the code around it is unusual.
 *
 * @module
 */
import ts from "@typescript/typescript6";
import * as Source from "./source.ts";

type Primitive = string | number | boolean | null | undefined;

/** A value an expression always has, and the variables that decide it. */
interface Known {
  readonly value: Primitive;
  readonly from: ReadonlySet<string>;
}

/** Why something never happens: the variables that decide it. */
type Reason = ReadonlySet<string>;

/** Values of parameters in one call. */
type Bound = ReadonlyMap<ts.ParameterDeclaration, Known | undefined>;

const nothing: Reason = new Set();
const noArguments: Bound = new Map();

const both = (...reasons: ReadonlyArray<Reason>): Reason =>
  new Set(reasons.flatMap((reason) => [...reason]));

const known = (value: Primitive, from: Reason = nothing): Known => ({ value, from });

const operate = (
  operator: ts.SyntaxKind,
  a: Primitive,
  b: Primitive,
): Primitive | undefined => {
  switch (operator) {
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
      return a === b;
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return a !== b;
    default:
  }
  if (typeof a !== "number" || typeof b !== "number") {
    return undefined;
  }
  switch (operator) {
    case ts.SyntaxKind.LessThanToken:
      return a < b;
    case ts.SyntaxKind.LessThanEqualsToken:
      return a <= b;
    case ts.SyntaxKind.GreaterThanToken:
      return a > b;
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return a >= b;
    case ts.SyntaxKind.PlusToken:
    case ts.SyntaxKind.PlusEqualsToken:
      return a + b;
    case ts.SyntaxKind.MinusToken:
    case ts.SyntaxKind.MinusEqualsToken:
      return a - b;
    case ts.SyntaxKind.AsteriskToken:
    case ts.SyntaxKind.AsteriskEqualsToken:
      return a * b;
    default:
      return undefined;
  }
};

const conversions = new Map<string, (value: Primitive) => Primitive>([
  ["Boolean", Boolean],
  ["Number", Number],
  ["String", String],
]);

/** The values in a collection written out in the source, and how a key finds them. */
const contents = (node: ts.Expression) => {
  const inner = Source.bare(node);
  if (ts.isObjectLiteralExpression(inner)) {
    const values = new Map<string, ts.Expression>();
    for (const property of inner.properties) {
      if (
        !ts.isPropertyAssignment(property) ||
        ts.isComputedPropertyName(property.name)
      ) {
        return undefined;
      }
      values.set(property.name.text, property.initializer);
    }
    return {
      kind: "object" as const,
      size: values.size,
      values: [...values.values()],
      named: values,
    };
  }
  if (ts.isArrayLiteralExpression(inner)) {
    return inner.elements.some(ts.isSpreadElement)
      ? undefined
      : {
          kind: "list" as const,
          size: inner.elements.length,
          values: [...inner.elements],
        };
  }
  if (!ts.isNewExpression(inner) || !ts.isIdentifier(inner.expression)) {
    return undefined;
  }
  const name = inner.expression.text;
  const [argument] = inner.arguments ?? [];
  if (name !== "Map" && name !== "Set") {
    return undefined;
  }
  if (argument === undefined) {
    return {
      kind: name === "Map" ? ("map" as const) : ("list" as const),
      size: 0,
      values: [],
    };
  }
  const list = Source.bare(argument);
  if (!ts.isArrayLiteralExpression(list) || list.elements.some(ts.isSpreadElement)) {
    return undefined;
  }
  if (name === "Set") {
    return {
      kind: "list" as const,
      size: list.elements.length,
      values: [...list.elements],
    };
  }
  const values = list.elements.flatMap((entry) => {
    const pair = Source.bare(entry);
    const value = ts.isArrayLiteralExpression(pair) ? pair.elements[1] : undefined;
    return value === undefined ? [] : [value];
  });
  return values.length === list.elements.length
    ? { kind: "map" as const, size: values.length, values }
    : undefined;
};

const removing = new Set(["clear", "delete", "pop", "shift", "sort", "reverse"]);
const thinning = new Set(["filter", "slice", "toSorted", "toReversed"]);

/** What an identifier stands for where it is written. */
const resolve = (parsed: Source.Parsed, node: ts.Identifier) => {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if (ts.isFunctionLike(at)) {
      for (const parameter of at.parameters) {
        if (ts.isIdentifier(parameter.name)) {
          if (parameter.name.text === node.text) {
            return { kind: "parameter" as const, parameter, owner: at };
          }
        } else if (
          Source.names(parameter.name).some(({ text }) => text === node.text)
        ) {
          return undefined;
        }
      }
    }
    const list = ts.isVariableStatement(at) ? undefined : declarationsIn(at);
    for (const declaration of list ?? []) {
      if (!ts.isIdentifier(declaration.name)) {
        if (Source.names(declaration.name).some(({ text }) => text === node.text)) {
          return undefined;
        }
      } else if (declaration.name.text === node.text) {
        const isConst = (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
        const isLoop = ts.isForOfStatement(at) || ts.isForInStatement(at);
        return isConst && !isLoop && declaration.initializer !== undefined
          ? { kind: "constant" as const, initializer: declaration.initializer }
          : undefined;
      }
    }
  }
  if (parsed.state.has(node.text)) {
    return { kind: "state" as const, name: node.text };
  }
  return undefined;
};

/** The variables a block, loop or case declares itself. */
const declarationsIn = (node: ts.Node): ReadonlyArray<ts.VariableDeclaration> => {
  if (
    (ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node)) &&
    node.initializer !== undefined &&
    ts.isVariableDeclarationList(node.initializer)
  ) {
    return node.initializer.declarations;
  }
  return ts.isBlock(node) || ts.isCaseOrDefaultClause(node)
    ? node.statements.flatMap((statement) =>
        ts.isVariableStatement(statement) ? statement.declarationList.declarations : [],
      )
    : [];
};

/** What a spec as written never does. */
export interface Frozen {
  /** The way from `variant` to a variable that only a variant changes, both included. */
  readonly chain: (names: Iterable<string>) => ReadonlyArray<string> | undefined;
  /** Whether a variable keeps its first value. */
  readonly has: (name: string) => boolean;
  /** The one value an expression has, if it always has the same. */
  readonly evaluate: (node: ts.Expression) => Known | undefined;
  /** Why nothing gets to `node`, if nothing does. */
  readonly dead: (node: ts.Node) => Reason | undefined;
}

/** Finds the variables that no reachable write of the spec as written changes. */
export const find = (
  parsed: Source.Parsed,
  writes: ReadonlyMap<string, ReadonlyArray<Source.Write>>,
): Frozen => {
  const frozen = new Set(
    [...parsed.state].flatMap(([name, initial]) =>
      initial === undefined ? [] : [name],
    ),
  );
  const owners = new Map(
    [...parsed.functions].map(([name, body]) => [body, name] as const),
  );
  const references = new Map<string, Array<ts.Identifier>>();
  for (const body of parsed.functions.values()) {
    for (const name of Source.names(body)) {
      if (parsed.functions.has(name.text)) {
        const list = references.get(name.text) ?? [];
        list.push(name);
        references.set(name.text, list);
      }
    }
  }
  // Questions under way. One that comes back to itself has no answer here.
  const asked = new Set<ts.Node>();
  let answers = new Map<ts.Node, Reason | undefined>();

  const asking = <A>(node: ts.Node, answer: () => A | undefined): A | undefined => {
    if (asked.has(node)) {
      return undefined;
    }
    asked.add(node);
    try {
      return answer();
    } finally {
      asked.delete(node);
    }
  };

  /** The first contents of a collection that never changes. */
  const collection = (node: ts.Expression) => {
    const inner = Source.bare(node);
    const meaning = ts.isIdentifier(inner) ? resolve(parsed, inner) : undefined;
    if (meaning?.kind !== "state" || !frozen.has(meaning.name)) {
      return undefined;
    }
    const initial = parsed.state.get(meaning.name);
    const found = initial === undefined ? undefined : contents(initial);
    return found === undefined
      ? undefined
      : { ...found, from: new Set([meaning.name]) };
  };

  /** The value all the expressions have, if it is the same one. */
  const same = (
    nodes: ReadonlyArray<ts.Expression>,
    bound: Bound,
    from: Reason,
  ): Known | undefined => {
    const values = nodes.map((node) => evaluate(node, bound));
    const [first] = values;
    return first !== undefined &&
      values.every(
        (value) => value !== undefined && Object.is(value.value, first.value),
      )
      ? known(first.value, both(from, ...values.map((value) => value?.from ?? nothing)))
      : undefined;
  };

  const parameter = (
    node: ts.ParameterDeclaration,
    owner: ts.SignatureDeclaration,
  ): Known | undefined => {
    const name = owners.get(owner);
    if (
      name === undefined ||
      parsed.exported.has(name) ||
      node.initializer !== undefined ||
      node.dotDotDotToken !== undefined
    ) {
      return undefined;
    }
    const at = owner.parameters.indexOf(node);
    return asking(node, () => {
      const passed: Array<Known> = [];
      const skipped: Array<Reason> = [];
      for (const reference of references.get(name) ?? []) {
        const reason = dead(reference);
        if (reason !== undefined) {
          skipped.push(reason);
          continue;
        }
        const { parent } = reference;
        if (
          !ts.isCallExpression(parent) ||
          parent.expression !== reference ||
          parent.arguments.some(ts.isSpreadElement)
        ) {
          return undefined;
        }
        const argument = parent.arguments[at];
        const value = argument === undefined ? known(undefined) : evaluate(argument);
        if (value === undefined) {
          return undefined;
        }
        passed.push(value);
      }
      const [first] = passed;
      return first !== undefined &&
        passed.every(({ value }) => Object.is(value, first.value))
        ? known(first.value, both(...skipped, ...passed.map(({ from }) => from)))
        : undefined;
    });
  };

  const returned = (
    body: ts.Node,
    call: ts.CallExpression,
    bound: Bound,
  ): Known | undefined => {
    if (
      (!ts.isArrowFunction(body) &&
        !ts.isFunctionExpression(body) &&
        !ts.isFunctionDeclaration(body)) ||
      body.body === undefined ||
      call.arguments.some(ts.isSpreadElement)
    ) {
      return undefined;
    }
    const passed: Bound = new Map(
      body.parameters.map((each, index) => {
        const argument = call.arguments[index];
        const isPlain =
          each.initializer === undefined && each.dotDotDotToken === undefined;
        return [
          each,
          argument === undefined || !isPlain ? undefined : evaluate(argument, bound),
        ] as const;
      }),
    );
    const block = body.body;
    if (!ts.isBlock(block)) {
      return asking(body, () => evaluate(block, passed));
    }
    const last = block.statements.at(-1);
    if (last === undefined || !ts.isReturnStatement(last)) {
      return undefined;
    }
    return asking(body, () => {
      const results: Array<ts.Expression> = [];
      const skipped: Array<Reason> = [];
      let isPlain = true;
      const visit = (node: ts.Node) => {
        if (ts.isFunctionLike(node)) {
          return;
        }
        if (ts.isReturnStatement(node)) {
          const reason = dead(node, block);
          if (reason !== undefined) {
            skipped.push(reason);
          } else if (node.expression === undefined) {
            isPlain = false;
          } else {
            results.push(node.expression);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(block);
      return isPlain ? same(results, passed, both(...skipped)) : undefined;
    });
  };

  const access = (inner: ts.Expression, bound: Bound): Known | undefined => {
    if (ts.isPropertyAccessExpression(inner)) {
      const held = collection(inner.expression);
      if (held === undefined) {
        return undefined;
      }
      if (held.kind === "object") {
        const value = held.named.get(inner.name.text);
        return value === undefined ? undefined : same([value], bound, held.from);
      }
      return inner.name.text === "length" || inner.name.text === "size"
        ? known(held.size, held.from)
        : undefined;
    }
    if (ts.isElementAccessExpression(inner)) {
      const held = collection(inner.expression);
      return held?.kind === "object" ? same(held.values, bound, held.from) : undefined;
    }
    return undefined;
  };

  const call = (inner: ts.CallExpression, bound: Bound): Known | undefined => {
    const { expression } = inner;
    const [argument] = inner.arguments;
    if (ts.isIdentifier(expression)) {
      const convert = conversions.get(expression.text);
      if (convert !== undefined && argument !== undefined) {
        const value = evaluate(argument, bound);
        return value === undefined
          ? undefined
          : known(convert(value.value), value.from);
      }
      const body = parsed.functions.get(expression.text);
      return body === undefined || resolve(parsed, expression) !== undefined
        ? undefined
        : returned(body, inner, bound);
    }
    if (!ts.isPropertyAccessExpression(expression)) {
      return undefined;
    }
    const method = expression.name.text;
    const list = Source.bare(expression.expression);
    if (
      method === "includes" &&
      argument !== undefined &&
      ts.isArrayLiteralExpression(list)
    ) {
      const sought = evaluate(argument, bound);
      const values = list.elements.map((element) => evaluate(element, bound));
      return sought === undefined || values.includes(undefined)
        ? undefined
        : known(
            values.some((value) => value?.value === sought.value),
            both(sought.from, ...values.map((value) => value?.from ?? nothing)),
          );
    }
    const held = collection(expression.expression);
    if (held === undefined) {
      return undefined;
    }
    if (method === "get" && held.kind === "map") {
      return held.size === 0
        ? known(undefined, held.from)
        : same(held.values, bound, held.from);
    }
    if (held.size > 0 || held.kind === "object") {
      return undefined;
    }
    return method === "has" || method === "includes" || method === "some"
      ? known(false, held.from)
      : method === "every"
        ? known(true, held.from)
        : undefined;
  };

  const evaluate = (
    node: ts.Expression,
    bound: Bound = noArguments,
  ): Known | undefined => {
    const inner = Source.bare(node);
    if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) {
      return known(inner.text);
    }
    if (ts.isNumericLiteral(inner)) {
      return known(Number(inner.text));
    }
    switch (inner.kind) {
      case ts.SyntaxKind.TrueKeyword:
        return known(true);
      case ts.SyntaxKind.FalseKeyword:
        return known(false);
      case ts.SyntaxKind.NullKeyword:
        return known(null);
      default:
    }
    if (ts.isIdentifier(inner)) {
      if (inner.text === "undefined") {
        return known(undefined);
      }
      const meaning = resolve(parsed, inner);
      if (meaning === undefined) {
        return inner.text === "variant"
          ? known("none", new Set(["variant"]))
          : undefined;
      }
      if (meaning.kind === "parameter") {
        return bound.has(meaning.parameter)
          ? bound.get(meaning.parameter)
          : parameter(meaning.parameter, meaning.owner);
      }
      if (meaning.kind === "constant") {
        return Source.isFunction(meaning.initializer)
          ? undefined
          : asking(meaning.initializer, () => evaluate(meaning.initializer, bound));
      }
      const initial = parsed.state.get(meaning.name);
      const value =
        initial !== undefined && frozen.has(meaning.name)
          ? evaluate(initial)
          : undefined;
      return value === undefined
        ? undefined
        : known(value.value, both(value.from, new Set([meaning.name])));
    }
    if (ts.isPrefixUnaryExpression(inner)) {
      const value = evaluate(inner.operand, bound);
      if (value === undefined) {
        return undefined;
      }
      if (inner.operator === ts.SyntaxKind.ExclamationToken) {
        return known(!value.value, value.from);
      }
      return inner.operator === ts.SyntaxKind.MinusToken &&
        typeof value.value === "number"
        ? known(-value.value, value.from)
        : undefined;
    }
    if (ts.isConditionalExpression(inner)) {
      const condition = evaluate(inner.condition, bound);
      if (condition === undefined) {
        return same([inner.whenTrue, inner.whenFalse], bound, nothing);
      }
      const value = evaluate(condition.value ? inner.whenTrue : inner.whenFalse, bound);
      return value === undefined
        ? undefined
        : known(value.value, both(condition.from, value.from));
    }
    if (ts.isBinaryExpression(inner)) {
      return binary(inner, bound);
    }
    return ts.isCallExpression(inner) ? call(inner, bound) : access(inner, bound);
  };

  const binary = (inner: ts.BinaryExpression, bound: Bound): Known | undefined => {
    const left = evaluate(inner.left, bound);
    const right = evaluate(inner.right, bound);
    const operator = inner.operatorToken.kind;
    if (
      operator === ts.SyntaxKind.AmpersandAmpersandToken ||
      operator === ts.SyntaxKind.BarBarToken
    ) {
      const stops = operator === ts.SyntaxKind.BarBarToken;
      if (left !== undefined && Boolean(left.value) === stops) {
        return left;
      }
      // An unknown left side still ends in a condition the right side decides.
      if (left === undefined) {
        return right !== undefined && right.value === stops ? right : undefined;
      }
      return right === undefined
        ? undefined
        : known(right.value, both(left.from, right.from));
    }
    if (operator === ts.SyntaxKind.QuestionQuestionToken) {
      if (left === undefined) {
        return undefined;
      }
      if (left.value !== null && left.value !== undefined) {
        return left;
      }
      return right === undefined
        ? undefined
        : known(right.value, both(left.from, right.from));
    }
    if (left === undefined || right === undefined) {
      return undefined;
    }
    const value = operate(operator, left.value, right.value);
    return value === undefined ? undefined : known(value, both(left.from, right.from));
  };

  /** Whether control falls from the clause before into this one, or it matches itself. */
  const skipsClause = (clause: ts.CaseOrDefaultClause): Reason | undefined => {
    const { clauses, parent } = clause.parent;
    const value = evaluate(parent.expression);
    if (value === undefined) {
      return undefined;
    }
    const tests = clauses.map((each) =>
      ts.isCaseClause(each) ? evaluate(each.expression) : undefined,
    );
    const match = clauses.findIndex(
      (each, index) =>
        ts.isCaseClause(each) &&
        (tests[index] === undefined || Object.is(tests[index].value, value.value)),
    );
    const from = match >= 0 ? match : clauses.findIndex(ts.isDefaultClause);
    const at = clauses.indexOf(clause);
    if (from >= 0 && tests.slice(0, from).includes(undefined)) {
      return undefined;
    }
    const isReached =
      from >= 0 &&
      from <= at &&
      clauses
        .slice(from, at)
        .every(
          ({ statements }) =>
            !statements.some(
              (statement) => ts.isBreakStatement(statement) || Source.leaves(statement),
            ),
        );
    return isReached ? undefined : value.from;
  };

  /** Why a condition is never `wanted`, if that is so. */
  const unless = (condition: ts.Expression, wanted: boolean) => {
    const value = evaluate(condition);
    return value !== undefined && Boolean(value.value) !== wanted
      ? value.from
      : undefined;
  };

  /** Why `child` never runs, as far as `at`, right around it, decides that. */
  const skips = (child: ts.Node, at: ts.Node): Reason | undefined => {
    if (ts.isIfStatement(at) && child !== at.expression) {
      return unless(at.expression, child === at.thenStatement);
    }
    if (ts.isConditionalExpression(at) && child !== at.condition) {
      return unless(at.condition, child === at.whenTrue);
    }
    if (ts.isWhileStatement(at) && child === at.statement) {
      return unless(at.expression, true);
    }
    if (ts.isForOfStatement(at) && child === at.statement) {
      const held = collection(at.expression);
      return held?.size === 0 ? held.from : undefined;
    }
    if (ts.isBinaryExpression(at) && child === at.right) {
      return at.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        ? unless(at.left, true)
        : at.operatorToken.kind === ts.SyntaxKind.BarBarToken
          ? unless(at.left, false)
          : undefined;
    }
    if (ts.isCaseOrDefaultClause(at)) {
      return skipsClause(at);
    }
    if (ts.isBlock(at)) {
      for (const statement of at.statements) {
        if (statement.pos >= child.pos) {
          break;
        }
        if (ts.isIfStatement(statement) && Source.leaves(statement.thenStatement)) {
          const reason = unless(statement.expression, false);
          if (reason !== undefined) {
            return reason;
          }
        }
      }
    }
    return undefined;
  };

  const dead = (node: ts.Node, within?: ts.Node): Reason | undefined => {
    for (
      let child = node, at = node.parent;
      at !== undefined;
      child = at, at = at.parent
    ) {
      const reason = skips(child, at);
      if (reason !== undefined) {
        return reason;
      }
      if (at === within) {
        return undefined;
      }
      const owner = owners.get(at);
      if (owner !== undefined) {
        return parsed.exported.has(owner) ? undefined : uncalled(at, owner);
      }
    }
    return undefined;
  };

  /** Why a function never runs, if all its calls are dead. */
  const uncalled = (body: ts.Node, name: string) => {
    if (answers.has(body)) {
      return answers.get(body);
    }
    const reason = asking(body, () => {
      const calls = references.get(name) ?? [];
      const reasons = calls.flatMap((reference) => dead(reference) ?? []);
      return calls.length > 0 && reasons.length === calls.length
        ? both(...reasons)
        : undefined;
    });
    if (asked.size === 0) {
      answers.set(body, reason);
    }
    return reason;
  };

  /** Why a reachable write leaves the variable with its first value, if it does. */
  const keeps = (name: string, { node }: Source.Write): Reason | undefined => {
    const initial = parsed.state.get(name);
    if (initial === undefined) {
      return undefined;
    }
    const first = evaluate(initial);
    const held = contents(initial);
    if (ts.isBinaryExpression(node)) {
      const left = Source.bare(node.left);
      const operator = node.operatorToken.kind;
      if (!ts.isIdentifier(left)) {
        // One place in an object that holds the same value everywhere, or there.
        const value = evaluate(node.right);
        const isPlace =
          operator === ts.SyntaxKind.EqualsToken &&
          (ts.isElementAccessExpression(left) || ts.isPropertyAccessExpression(left)) &&
          ts.isIdentifier(Source.bare(left.expression));
        const before =
          isPlace && frozen.has(name) ? access(left, noArguments) : undefined;
        return value !== undefined &&
          before !== undefined &&
          Object.is(value.value, before.value)
          ? value.from
          : undefined;
      }
      if (operator === ts.SyntaxKind.EqualsToken) {
        const value = evaluate(node.right);
        if (value !== undefined) {
          return first !== undefined && Object.is(value.value, first.value)
            ? value.from
            : undefined;
        }
        const right = Source.bare(node.right);
        const next = contents(right);
        if (held?.size === 0 && next?.size === 0 && held.kind === next.kind) {
          return nothing;
        }
        const isThinned =
          ts.isCallExpression(right) &&
          ts.isPropertyAccessExpression(right.expression) &&
          thinning.has(right.expression.name.text) &&
          collection(right.expression.expression)?.size === 0;
        return held?.size === 0 && isThinned ? nothing : undefined;
      }
      const right = evaluate(node.right);
      if (first === undefined || !frozen.has(name)) {
        return undefined;
      }
      const isTaken =
        operator === ts.SyntaxKind.BarBarEqualsToken
          ? !first.value
          : operator === ts.SyntaxKind.AmpersandAmpersandEqualsToken
            ? Boolean(first.value)
            : operator === ts.SyntaxKind.QuestionQuestionEqualsToken
              ? first.value === null || first.value === undefined
              : undefined;
      if (isTaken === false) {
        return nothing;
      }
      if (right === undefined) {
        return undefined;
      }
      const next =
        isTaken === true ? right.value : operate(operator, first.value, right.value);
      return Object.is(next, first.value) ? right.from : undefined;
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(Source.bare(node.expression.expression)) &&
      held !== undefined &&
      frozen.has(name)
    ) {
      const method = node.expression.name.text;
      if (removing.has(method)) {
        return held.size === 0 ? nothing : undefined;
      }
      const [, argument] = node.arguments;
      if (method === "set" && held.kind === "map" && argument !== undefined) {
        const value = evaluate(argument);
        const before = same(held.values, noArguments, nothing);
        return value !== undefined &&
          before !== undefined &&
          Object.is(value.value, before.value)
          ? value.from
          : undefined;
      }
    }
    return undefined;
  };

  const why = (name: string, write: Source.Write) =>
    dead(write.node) ?? (write.isHandedOn === true ? undefined : keeps(name, write));

  for (let isStable = false; !isStable;) {
    isStable = true;
    for (const name of frozen) {
      answers = new Map();
      if ((writes.get(name) ?? []).some((write) => why(name, write) === undefined)) {
        frozen.delete(name);
        isStable = false;
      }
    }
  }
  answers = new Map();

  const chain = (names: Iterable<string>) => {
    const ways = [...names].map((name) => [name]);
    const seen = new Set<string>();
    for (const way of ways) {
      const [name] = way;
      if (name === "variant") {
        return way;
      }
      if (name === undefined || seen.has(name) || !frozen.has(name)) {
        continue;
      }
      seen.add(name);
      for (const write of writes.get(name) ?? []) {
        for (const next of why(name, write) ?? nothing) {
          ways.push([next, ...way]);
        }
      }
    }
    return undefined;
  };

  return { chain, has: (name) => frozen.has(name), evaluate, dead };
};
