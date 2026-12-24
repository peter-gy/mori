/**
 * Reads what a spec's source declares, and where its functions change its state.
 *
 * @module
 */
import ts from "@typescript/typescript6";

/** A place that changes a state variable. */
export interface Write {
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

/** Whether a variable that starts with `node` is a function. */
export const isFunction = (node: ts.Node | undefined) =>
  node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

/** `node` without parentheses and type assertions. */
export const bare = (node: ts.Expression): ts.Expression =>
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
export const names = (node: ts.Node): ReadonlyArray<ts.Identifier> => {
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

/** Visits `node` and everything in it. */
export const walk = (node: ts.Node, visit: (node: ts.Node) => void) => {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
};

/** Whether nothing after `statement` in its block runs. */
export const leaves = (statement: ts.Statement): boolean =>
  ts.isReturnStatement(statement) ||
  ts.isThrowStatement(statement) ||
  (ts.isBlock(statement) && statement.statements.some(leaves));

/** What a spec's source declares, and what its functions do with it. */
export const parse = (source: string) => {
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

/** A parsed spec. */
export type Parsed = ReturnType<typeof parse>;

/** Every place in the spec's functions that changes `variable`. */
export const writesOf = ({ functions, state }: Parsed, variable: string) => {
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

/** The operands of nested uses of one logical operator. */
export const operands = (
  node: ts.Expression,
  operator: ts.SyntaxKind,
): ReadonlyArray<ts.Expression> => {
  const inner = bare(node);
  return ts.isBinaryExpression(inner) && inner.operatorToken.kind === operator
    ? [...operands(inner.left, operator), ...operands(inner.right, operator)]
    : [node];
};
