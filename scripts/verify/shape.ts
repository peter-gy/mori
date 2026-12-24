/**
 * Reads a spec's code for the ways its check could pass without proving anything.
 *
 * A rule has to notice any path that breaks it. One that reads `variant`, or a variable
 * that only a variant changes, fails when its mutation says so and at no other time. That
 * is about the rule's own text: a function it calls may model a decision of the code,
 * whose guard a variant drops.
 *
 * Conditions on `variant` are read as they are in the spec as written. What this can't
 * follow, such as a variable changed through another name, it takes for sound.
 *
 * @module
 */
import ts from "@typescript/typescript6";

/** A place that changes a state variable. */
interface Write {
  readonly node: ts.Node;
  /** Whether the variable is only handed to something that may change it. */
  readonly isHandedOn?: boolean;
  /** What an assignment to the whole variable assigns, if this is one. */
  readonly value: ts.Expression | undefined;
}

const mutating = new Set([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

const isFunction = (node: ts.Node | undefined) =>
  node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

const bare = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node)
    ? bare(node.expression)
    : node;

/** The variable that `a`, `a.b[c]` or `a.get(b).c` starts from. */
const rootOf = (node: ts.Expression): string | undefined => {
  const inner = bare(node);
  if (ts.isIdentifier(inner)) {
    return inner.text;
  }
  return ts.isPropertyAccessExpression(inner) ||
    ts.isElementAccessExpression(inner) ||
    ts.isCallExpression(inner)
    ? rootOf(inner.expression)
    : undefined;
};

/** The names `node` refers to, without those of properties. */
const names = (node: ts.Node): ReadonlyArray<ts.Identifier> => {
  if (ts.isIdentifier(node)) {
    const { parent } = node;
    const isLabel =
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.name === node);
    return isLabel ? [] : [node];
  }
  if (ts.isTypeNode(node)) {
    return [];
  }
  const found: Array<ts.Identifier> = [];
  ts.forEachChild(node, (child) => {
    found.push(...names(child));
  });
  return found;
};

const walk = (node: ts.Node, visit: (node: ts.Node) => void) => {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
};

const literal = (node: ts.Expression) => {
  const inner = bare(node);
  return ts.isStringLiteral(inner) ? inner.text : undefined;
};

const leaves = (statement: ts.Statement): boolean =>
  ts.isReturnStatement(statement) ||
  ts.isThrowStatement(statement) ||
  (ts.isBlock(statement) && statement.statements.some(leaves));

/** What a spec's source declares, and what its functions do with it. */
const parse = (source: string) => {
  const file = ts.createSourceFile("spec.ts", source, ts.ScriptTarget.Latest, true);
  const functions = new Map<string, ts.Node>();
  const state = new Map<string, ts.Expression | undefined>();
  const exported = new Set<string>();

  for (const statement of file.statements) {
    const isExported =
      ts.canHaveModifiers(statement) &&
      ts
        .getModifiers(statement)
        ?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) === true;
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      functions.set(statement.name.text, statement);
      if (isExported) {
        exported.add(statement.name.text);
      }
    }
    if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const { name, propertyName } of statement.exportClause.elements) {
        exported.add((propertyName ?? name).text);
      }
    }
    if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (!ts.isIdentifier(name)) {
          continue;
        }
        if (initializer !== undefined && isFunction(initializer)) {
          functions.set(name.text, initializer);
          if (isExported) {
            exported.add(name.text);
          }
        } else if (name.text !== "variant" && name.text !== "tier") {
          state.set(name.text, initializer);
        }
      }
    }
  }

  /** The function and the functions of the spec it calls, however deep. */
  const closure = (name: string) => {
    const reached = new Map<string, ts.Node>();
    const visit = (at: string) => {
      const node = functions.get(at);
      if (node === undefined || reached.has(at)) {
        return;
      }
      reached.set(at, node);
      names(node).forEach(({ text }) => visit(text));
    };
    visit(name);
    return [...reached.values()];
  };

  return { file, functions, state, exported, closure };
};

type Parsed = ReturnType<typeof parse>;

/** The initializer of the constant `name` refers to at `node`. */
const constant = (node: ts.Identifier) => {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if (!ts.isBlock(at) && !ts.isSourceFile(at)) {
      continue;
    }
    for (const statement of at.statements) {
      if (
        ts.isVariableStatement(statement) &&
        (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
      ) {
        for (const { name, initializer } of statement.declarationList.declarations) {
          if (ts.isIdentifier(name) && name.text === node.text) {
            return initializer;
          }
        }
      }
    }
  }
  return undefined;
};

const isVariant = (node: ts.Expression) => {
  const inner = bare(node);
  return ts.isIdentifier(inner) && inner.text === "variant";
};

/** What a condition is in the spec as written, if only `variant` decides that. */
const fold = (node: ts.Expression): boolean | undefined => {
  const inner = bare(node);
  if (inner.kind === ts.SyntaxKind.TrueKeyword) {
    return true;
  }
  if (inner.kind === ts.SyntaxKind.FalseKeyword) {
    return false;
  }
  if (
    ts.isPrefixUnaryExpression(inner) &&
    inner.operator === ts.SyntaxKind.ExclamationToken
  ) {
    const value = fold(inner.operand);
    return value === undefined ? undefined : !value;
  }
  if (ts.isIdentifier(inner) && inner.text !== "undefined") {
    const initializer = constant(inner);
    return initializer === undefined || isFunction(initializer)
      ? undefined
      : fold(initializer);
  }
  if (
    ts.isCallExpression(inner) &&
    ts.isPropertyAccessExpression(inner.expression) &&
    inner.expression.name.text === "includes" &&
    inner.arguments[0] !== undefined &&
    isVariant(inner.arguments[0])
  ) {
    const list = bare(inner.expression.expression);
    return ts.isArrayLiteralExpression(list)
      ? list.elements.some((element) => literal(element) === "none")
      : undefined;
  }
  if (!ts.isBinaryExpression(inner)) {
    return undefined;
  }
  const { left, right, operatorToken } = inner;
  switch (operatorToken.kind) {
    case ts.SyntaxKind.AmpersandAmpersandToken:
    case ts.SyntaxKind.BarBarToken: {
      const decisive = operatorToken.kind === ts.SyntaxKind.BarBarToken;
      const [first, second] = [fold(left), fold(right)];
      if (first === decisive || second === decisive) {
        return decisive;
      }
      return first === undefined || second === undefined ? undefined : !decisive;
    }
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsEqualsToken: {
      const other = isVariant(left) ? right : isVariant(right) ? left : undefined;
      const value = other === undefined ? undefined : literal(other);
      return value === undefined
        ? undefined
        : (value === "none") ===
            (operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken);
    }
    default:
      return undefined;
  }
};

/** The part of an expression that decides its value in the spec as written. */
const settle = (node: ts.Expression): ts.Expression | boolean => {
  const known = fold(node);
  if (known !== undefined) {
    return known;
  }
  const inner = bare(node);
  if (ts.isConditionalExpression(inner)) {
    const condition = fold(inner.condition);
    return condition === undefined
      ? inner
      : settle(condition ? inner.whenTrue : inner.whenFalse);
  }
  if (ts.isBinaryExpression(inner)) {
    const { left, right, operatorToken } = inner;
    const neutral =
      operatorToken.kind === ts.SyntaxKind.BarBarToken
        ? false
        : operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
          ? true
          : undefined;
    if (neutral !== undefined && fold(right) === neutral) {
      return settle(left);
    }
    if (neutral !== undefined && fold(left) === neutral) {
      return settle(right);
    }
  }
  return inner;
};

/** Whether the spec as written never gets to `node`. */
const isDead = (
  parsed: Parsed,
  node: ts.Node,
  visited: ReadonlySet<ts.Node> = new Set(),
): boolean => {
  for (
    let child = node, at = node.parent;
    at !== undefined;
    child = at, at = at.parent
  ) {
    if (ts.isIfStatement(at) && child !== at.expression) {
      if (fold(at.expression) === (child !== at.thenStatement)) {
        return true;
      }
    } else if (ts.isConditionalExpression(at) && child !== at.condition) {
      if (fold(at.condition) === (child !== at.whenTrue)) {
        return true;
      }
    } else if (ts.isBinaryExpression(at) && child === at.right) {
      const stops =
        at.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
          ? false
          : at.operatorToken.kind === ts.SyntaxKind.BarBarToken
            ? true
            : undefined;
      if (stops !== undefined && fold(at.left) === stops) {
        return true;
      }
    } else if (ts.isBlock(at)) {
      const before = at.statements.slice(
        0,
        at.statements.findIndex(({ pos }) => pos === child.pos),
      );
      if (
        before.some(
          (statement) =>
            ts.isIfStatement(statement) &&
            fold(statement.expression) === true &&
            leaves(statement.thenStatement),
        )
      ) {
        return true;
      }
    } else if (
      ts.isCaseClause(at) &&
      isVariant(at.parent.parent.expression) &&
      literal(at.expression) !== "none"
    ) {
      return true;
    }
    const owner = [...parsed.functions].find(([, body]) => body === at)?.[0];
    if (owner !== undefined) {
      if (parsed.exported.has(owner) || visited.has(at)) {
        return false;
      }
      const seen = new Set([...visited, at]);
      const calls = [...parsed.functions.values()]
        .flatMap(names)
        .filter(({ text }) => text === owner);
      return calls.length > 0 && calls.every((call) => isDead(parsed, call, seen));
    }
  }
  return false;
};

/** Every place in the spec's functions that changes `variable`. */
const writesOf = ({ functions, state }: Parsed, variable: string) => {
  const found: Array<Write> = [];
  const initial = state.get(variable);
  const isObject =
    initial !== undefined &&
    (ts.isNewExpression(bare(initial)) ||
      ts.isArrayLiteralExpression(bare(initial)) ||
      ts.isObjectLiteralExpression(bare(initial)));
  const isIt = (node: ts.Expression) => {
    const inner = bare(node);
    return ts.isIdentifier(inner) && inner.text === variable;
  };

  for (const body of functions.values()) {
    walk(body, (node) => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ) {
        const { left, right, operatorToken } = node;
        const isPattern =
          ts.isArrayLiteralExpression(left) || ts.isObjectLiteralExpression(left);
        if (isPattern && names(left).some(({ text }) => text === variable)) {
          found.push({ node, value: undefined });
        } else if (rootOf(left) === variable) {
          const isWhole =
            isIt(left) &&
            (operatorToken.kind === ts.SyntaxKind.EqualsToken ||
              operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken);
          found.push({ node, value: isWhole ? right : undefined });
        }
      } else if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken) &&
        rootOf(node.operand) === variable
      ) {
        found.push({ node, value: undefined });
      } else if (ts.isDeleteExpression(node) && rootOf(node.expression) === variable) {
        found.push({ node, value: undefined });
      } else if (ts.isCallExpression(node)) {
        const { expression } = node;
        const isMutation =
          ts.isPropertyAccessExpression(expression) &&
          mutating.has(expression.name.text) &&
          rootOf(expression.expression) === variable;
        if (isMutation) {
          found.push({ node, value: undefined });
        } else if (isObject && node.arguments.some(isIt)) {
          found.push({ node, value: undefined, isHandedOn: true });
        }
      } else if (
        isObject &&
        ts.isVariableDeclaration(node) &&
        node.initializer !== undefined &&
        isIt(node.initializer)
      ) {
        found.push({ node, value: undefined, isHandedOn: true });
      }
    });
  }
  return found;
};

/** Whether a write can give the variable a value it did not start with. */
const isLive = (parsed: Parsed, variable: string, { node, value }: Write) => {
  if (isDead(parsed, node)) {
    return false;
  }
  if (value === undefined) {
    return true;
  }
  const settled = settle(value);
  const initial = parsed.state.get(variable);
  const next = typeof settled === "boolean" ? String(settled) : settled.getText();
  const isConstant =
    typeof settled === "boolean" ||
    ts.isLiteralExpression(settled) ||
    settled.kind === ts.SyntaxKind.NullKeyword;
  return (
    next !== variable &&
    !(isConstant && initial !== undefined && next === bare(initial).getText())
  );
};

/** The strings an expression can be, or undefined when it can be anything. */
const strings = (node: ts.Expression): ReadonlyArray<string> | undefined => {
  const settled = settle(node);
  if (typeof settled === "boolean") {
    return [];
  }
  if (ts.isConditionalExpression(settled)) {
    const [yes, no] = [strings(settled.whenTrue), strings(settled.whenFalse)];
    return yes === undefined || no === undefined ? undefined : [...yes, ...no];
  }
  const text = literal(settled);
  return text === undefined ? undefined : [text];
};

const exits = (body: ts.Node) => {
  let found = false;
  walk(body, (node) => {
    found ||=
      ts.isPropertyAccessExpression(node) &&
      node.expression.getText() === "process" &&
      node.name.text === "exit";
  });
  return found;
};

/**
 * The spec's functions that can call `process.exit()`, themselves or through another
 * function of the spec. A state in which such an action runs is an end.
 */
export const ends = (source: string): ReadonlySet<string> => {
  const parsed = parse(source);
  return new Set(
    [...parsed.functions.keys()].filter((name) => parsed.closure(name).some(exits)),
  );
};

/** Why the check of a spec with these rules could pass and prove less than it says. */
export const problems = (
  source: string,
  rules: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const parsed = parse(source);
  const writes = new Map(
    [...parsed.state.keys()].map((name) => [name, writesOf(parsed, name)] as const),
  );
  const live = new Map(
    [...writes].map(
      ([name, all]) =>
        [name, all.filter((write) => isLive(parsed, name, write))] as const,
    ),
  );
  const refers = (name: string) =>
    new Set(
      parsed.closure(name).flatMap((body) => names(body).map(({ text }) => text)),
    );

  const decreed = rules.flatMap((rule) => {
    const body = parsed.functions.get(rule);
    const reasons: Array<string> = [];
    if (body === undefined) {
      return reasons;
    }
    const read = new Set(names(body).map(({ text }) => text));
    if (read.has("variant")) {
      reasons.push(`${rule} reads \`variant\``);
    }
    for (const name of read) {
      if ((writes.get(name)?.length ?? 0) > 0 && live.get(name)?.length === 0) {
        reasons.push(`${rule} reads \`${name}\`, which only a variant changes`);
      }
    }
    // A rule can also wait for a value that only a variant gives the variable.
    walk(body, (node) => {
      if (
        !ts.isBinaryExpression(node) ||
        (node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
          node.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken)
      ) {
        return;
      }
      const variable = bare(node.left);
      const value = literal(node.right);
      if (!ts.isIdentifier(variable) || value === undefined) {
        return;
      }
      const name = variable.text;
      const initial = parsed.state.get(name);
      const usual = (live.get(name) ?? []).map((write) =>
        write.value === undefined ? undefined : strings(write.value),
      );
      const isSetSomewhere = (writes.get(name) ?? []).some((write) => {
        let found = false;
        walk(write.node, (part) => {
          found ||= ts.isStringLiteral(part) && part.text === value;
        });
        return found;
      });
      if (
        isSetSomewhere &&
        usual.length > 0 &&
        usual.every((values) => values !== undefined && !values.includes(value)) &&
        (initial === undefined || literal(initial) !== value)
      ) {
        reasons.push(
          `${rule} looks for \`${name}\` to be "${value}", which only a variant sets`,
        );
      }
    });
    return [...new Set(reasons)].map(
      (reason) =>
        `${reason}, so no other fault can break it. Compute what the rule reads from the state, outside the variant's branch, and put what models the code into a function the rule calls`,
    );
  });

  const mixed = [...ends(source)].flatMap((name) => {
    if (!parsed.exported.has(name)) {
      return [];
    }
    const bodies = parsed.closure(name);
    const isInside = ({ node }: Write) =>
      bodies.some((body) => {
        for (let at: ts.Node | undefined = node; at !== undefined; at = at.parent) {
          if (at === body) {
            return true;
          }
        }
        return false;
      });
    return [...writes.values()].some((all) =>
      all.some((write) => write.isHandedOn !== true && isInside(write)),
    )
      ? [
          `${name} can call \`process.exit()\` and also changes state, which hides deadlocks. Exit in an action that does nothing else`,
        ]
      : [];
  });

  const hidden = [...parsed.functions].flatMap(([view, node]) => {
    const tags = ts.getJSDocTags(ts.isFunctionDeclaration(node) ? node : node.parent);
    if (!tags.some(({ tagName }) => tagName.text === "view")) {
      return [];
    }
    const shown = refers(view);
    return rules.flatMap((rule) =>
      [...refers(rule)].flatMap((name) =>
        (writes.get(name)?.length ?? 0) === 0 || shown.has(name)
          ? []
          : [
              `${rule} reads \`${name}\`, which the @view ${view} leaves out, so states that break the rule can count as one that keeps it`,
            ],
      ),
    );
  });

  return [...decreed, ...mixed, ...hidden];
};
