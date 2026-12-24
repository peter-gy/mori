/**
 * Reads a spec's code for the ways its check could pass without proving anything.
 *
 * A rule has to notice any path that breaks it. One that reads `variant`, or a variable
 * that only a variant changes, fails when its mutation says so and at no other time. That
 * is about the rule's own text: a function it calls may model a decision of the code,
 * whose guard a variant drops, unless that decides the rule in the spec as written.
 *
 * @module
 */
import ts from "@typescript/typescript6";
import * as Frozen from "./frozen.ts";
import * as Source from "./source.ts";

const exits = (body: ts.Node) => {
  let found = false;
  Source.walk(body, (node) => {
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
  const parsed = Source.parse(source);
  return new Set(
    [...parsed.functions.keys()].filter((name) => parsed.closure(name).some(exits)),
  );
};

const { AmpersandAmpersandToken: and, BarBarToken: or } = ts.SyntaxKind;

/** A chain of variables as a message tells it, from the one a rule reads. */
const told = (way: ReadonlyArray<string>) =>
  `(${way
    .toReversed()
    .map((name) => `\`${name}\``)
    .join(" from ")})`;

/** The `return` statements of a function, or the expression it is. */
const results = (body: ts.Node) => {
  const block = ts.isFunctionLike(body) && "body" in body ? body.body : undefined;
  if (block === undefined || !ts.isBlock(block)) {
    return { whole: block, returns: [] };
  }
  const returns: Array<ts.ReturnStatement> = [];
  const visit = (node: ts.Node) => {
    if (ts.isReturnStatement(node)) {
      returns.push(node);
    } else if (!ts.isFunctionLike(node)) {
      ts.forEachChild(node, visit);
    }
  };
  visit(block);
  return { whole: undefined, returns };
};

const hasTag = (body: ts.Node, tag: string) =>
  ts
    .getJSDocTags(ts.isFunctionDeclaration(body) ? body : body.parent)
    .some(({ tagName }) => tagName.text === tag);

/** Why the check of a spec with these rules could pass and prove less than it says. */
export const problems = (
  source: string,
  rules: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const parsed = Source.parse(source);
  const writes = new Map(
    [...parsed.state.keys()].map(
      (name) => [name, Source.writesOf(parsed, name)] as const,
    ),
  );
  const frozen = Frozen.find(parsed, writes);
  const refers = (name: string) =>
    new Set(
      parsed
        .closure(name)
        .flatMap((body) => Source.names(body).map(({ text }) => text)),
    );
  /** The strings an expression can be, or undefined when it can be anything. */
  const strings = (node: ts.Expression): ReadonlyArray<string> | undefined => {
    const value = frozen.evaluate(node);
    if (value !== undefined) {
      return typeof value.value === "string" ? [value.value] : [];
    }
    const inner = Source.bare(node);
    if (!ts.isConditionalExpression(inner)) {
      return undefined;
    }
    const condition = frozen.evaluate(inner.condition);
    if (condition !== undefined) {
      return strings(condition.value ? inner.whenTrue : inner.whenFalse);
    }
    const [yes, no] = [strings(inner.whenTrue), strings(inner.whenFalse)];
    return yes === undefined || no === undefined ? undefined : [...yes, ...no];
  };

  /** Why only a variant gives the variable this value, if that is so. */
  const decided = (name: string, value: string) => {
    const initial = parsed.state.get(name);
    if (initial === undefined || strings(initial)?.includes(value) !== false) {
      return undefined;
    }
    const reasons = new Set<string>();
    for (const write of writes.get(name) ?? []) {
      let isSet = false;
      Source.walk(write.node, (part) => {
        isSet ||= ts.isStringLiteral(part) && part.text === value;
      });
      const reason = frozen.dead(write.node);
      if (reason !== undefined) {
        // A write of another value says nothing about this one.
        for (const from of isSet ? reason : []) {
          reasons.add(from);
        }
        continue;
      }
      const usual = write.value === undefined ? undefined : strings(write.value);
      if (usual === undefined || usual.includes(value)) {
        return undefined;
      }
      if (isSet && write.value !== undefined) {
        Source.walk(write.value, (part) => {
          if (ts.isConditionalExpression(part)) {
            for (const from of frozen.evaluate(part.condition)?.from ?? []) {
              reasons.add(from);
            }
          }
        });
      }
    }
    return frozen.chain(reasons);
  };

  /** What a comparison is that waits for a value only a variant sets. */
  const waits = (node: ts.Expression) => {
    if (
      !ts.isBinaryExpression(node) ||
      (node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
        node.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken)
    ) {
      return undefined;
    }
    const variable = Source.bare(node.left);
    const value = Source.bare(node.right);
    const way =
      ts.isIdentifier(variable) && ts.isStringLiteral(value)
        ? decided(variable.text, value.text)
        : undefined;
    return way === undefined || !ts.isIdentifier(variable) || !ts.isStringLiteral(value)
      ? undefined
      : {
          value: node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken,
          way,
          reason: `looks for \`${variable.text}\` to be "${value.text}", which only a variant sets ${told([...way, variable.text])}`,
        };
  };

  /** The state that changes in the spec as written and that `node` reads anywhere. */
  const readsLive = (node: ts.Node) =>
    Source.names(node)
      .flatMap(({ text }) => [
        text,
        ...(parsed.functions.has(text) ? refers(text) : []),
      ])
      .some((name) => (writes.get(name)?.length ?? 0) > 0 && !frozen.has(name));

  /** The way from `variant` to what `node` reads, and the variable it reads there. */
  const readsFrozen = (node: ts.Node) => {
    for (const { text } of Source.names(node)) {
      const way = frozen.has(text) ? frozen.chain([text]) : undefined;
      if (way !== undefined) {
        return `reads \`${text}\`, which only a variant changes ${told(way)}`;
      }
    }
    const called = Source.names(node).flatMap(({ text }) =>
      parsed.functions.has(text) ? [...refers(text)] : [],
    );
    const way = frozen.chain(called);
    return way === undefined
      ? undefined
      : `asks for \`${node.getText()}\`, which is always the same without a variant ${told(way)}`;
  };

  /**
   * What decides a condition in the spec as written, if that is `variant`: whether it
   * holds, and why. A condition with a part that other state decides has no answer.
   */
  const verdict = (
    node: ts.Expression,
  ): { readonly holds: boolean; readonly reason: string | undefined } | undefined => {
    const inner = Source.bare(node);
    if (
      ts.isPrefixUnaryExpression(inner) &&
      inner.operator === ts.SyntaxKind.ExclamationToken
    ) {
      const value = verdict(inner.operand);
      return value === undefined ? undefined : { ...value, holds: !value.holds };
    }
    if (
      ts.isBinaryExpression(inner) &&
      (inner.operatorToken.kind === and || inner.operatorToken.kind === or)
    ) {
      const stops = inner.operatorToken.kind === or;
      const found = Source.operands(inner, inner.operatorToken.kind).map(verdict);
      const decisive = found.find((each) => each?.holds === stops);
      return (
        decisive ??
        (found.includes(undefined)
          ? undefined
          : {
              holds: !stops,
              reason: found.find((each) => each?.reason !== undefined)?.reason,
            })
      );
    }
    const wait = waits(inner);
    if (wait !== undefined) {
      return { holds: wait.value, reason: wait.reason };
    }
    const value = frozen.evaluate(inner);
    return value === undefined
      ? undefined
      : {
          holds: Boolean(value.value),
          reason:
            frozen.chain(value.from) === undefined ? undefined : readsFrozen(inner),
        };
  };

  const decreed = rules.flatMap((rule) => {
    const body = parsed.functions.get(rule);
    if (body === undefined) {
      return [];
    }
    if (Source.names(body).some(({ text }) => text === "variant")) {
      return [
        `${rule} reads \`variant\`, so it asks for something else under a variant. Put what models the code into a function the rule calls`,
      ];
    }
    const { whole, returns } = results(body);
    const reasons = new Set<string>();
    // A rule holds in every state, and a `@leadsTo` only asks something once it holds.
    const trivial = !hasTag(body, "leadsTo");
    const judge = (part: ts.Expression) => {
      const found = verdict(part);
      const reason =
        found === undefined
          ? // It passes, so what never changes about it is that it holds.
            readsLive(part)
            ? undefined
            : readsFrozen(part)
          : found.holds === trivial
            ? found.reason
            : undefined;
      if (reason !== undefined) {
        reasons.add(reason);
      }
    };
    if (whole !== undefined) {
      (trivial ? Source.operands(whole, and) : [whole]).forEach(judge);
    }
    for (const statement of returns) {
      const { expression } = statement;
      const why = frozen.dead(statement);
      if (expression === undefined) {
        continue;
      }
      if (why === undefined) {
        (trivial ? Source.operands(expression, and) : [expression]).forEach(judge);
      } else if (
        frozen.chain(why) !== undefined &&
        frozen.evaluate(expression)?.value !== trivial
      ) {
        const condition = ts.findAncestor(statement, ts.isIfStatement)?.expression;
        const reason = condition === undefined ? undefined : readsFrozen(condition);
        if (reason !== undefined) {
          reasons.add(reason);
        }
      }
    }
    return [...reasons].map(
      (reason) =>
        `${rule} ${reason}, so no other fault can break that part of it. Compute what the rule reads from the state, outside the variant's branch`,
    );
  });

  const mixed = [...ends(source)].flatMap((name) => {
    if (!parsed.exported.has(name)) {
      return [];
    }
    const bodies = parsed.closure(name);
    const isInside = ({ node }: Source.Write) =>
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
    if (!hasTag(node, "view")) {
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
