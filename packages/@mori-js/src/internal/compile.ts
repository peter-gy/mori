/**
 * Turns a parsed cell into the function source the runtime worker evaluates.
 *
 * The function receives the runtime handle, the execution's console, and the values
 * of the names the cell reads, and returns the values of the names it defines. Names
 * the cell assigns without declaring become locals of the function, starting from
 * the value the namespace passes in when it holds one. The value of a final
 * expression statement becomes the execution's output, and a cell that is only a
 * string keeps it as a directive and shows it too. Every loop iteration, function call,
 * and `catch` first checks for an interrupt, which lets the worker stop a synchronous
 * infinite loop and keep its namespace. So does the code after an `await`, which would
 * otherwise go on changing shared values once its execution was abandoned.
 *
 * The handle's parameter name does not occur in the cell's source, so it never
 * collides with the cell's own names. The prologue shares the cell's first line, and
 * inserted code has no line breaks, so line numbers in stack traces are the cell's own.
 *
 * @module
 */
import type * as Acorn from "acorn";
import * as Walk from "acorn-walk";
import type * as Analysis from "../Analysis.ts";

/** A name for the handle that occurs nowhere in `code`. */
function handleName(code: string): string {
  let name = "__mori";

  while (code.includes(name)) {
    name += "_";
  }

  return name;
}

/** Text inserted at an offset of the cell's source. */
interface Insertion {
  readonly at: number;
  readonly text: string;
  /** Closing text goes before opening text at the same offset. */
  readonly closes: boolean;
  /** How deeply nested the node is, so outer nodes open first and close last. */
  readonly depth: number;
}

/**
 * Where a body's statements start, after any directive prologue such as "use strict".
 *
 * A directive may end without a semicolon, so text inserted here starts with one.
 */
function prologueEnd(body: Acorn.BlockStatement | Acorn.Program): number {
  let at = body.type === "Program" ? 0 : body.start + 1;

  for (const statement of body.body) {
    if (statement.type !== "ExpressionStatement" || statement.directive === undefined) {
      break;
    }

    at = statement.end;
  }

  return at;
}

/** Checks for an interrupt at the start of `body`, wrapping a statement in a block. */
function guard(
  handle: string,
  body: Acorn.Statement | Acorn.Expression,
  depth: number,
  expression: boolean,
): Array<Insertion> {
  const check = handle + ".check();";

  if (body.type === "BlockStatement") {
    return [{ at: prologueEnd(body), text: ";" + check, closes: false, depth }];
  }

  return expression
    ? [
        { at: body.start, text: "(" + handle + ".check(), ", closes: false, depth },
        { at: body.end, text: ")", closes: true, depth },
      ]
    : [
        { at: body.start, text: "{" + check, closes: false, depth },
        { at: body.end, text: "}", closes: true, depth },
      ];
}

/**
 * Checks for an interrupt behind a `for await` loop, which awaited the end of its items.
 *
 * The loop and the labels in front of it become a block with the check, so a `continue`
 * still finds its label and the loop itself stays as the cell wrote it.
 */
function after(
  handle: string,
  loop: Acorn.ForOfStatement,
  ancestors: ReadonlyArray<Acorn.Node>,
): Array<Insertion> {
  let outer: Acorn.Node = loop;
  // Between the loop and the node around it, whose own insertions enclose these.
  let depth = ancestors.length - 0.5;

  for (const node of ancestors.slice(0, -1).toReversed()) {
    if (node.type !== "LabeledStatement") {
      break;
    }
    outer = node;
    depth--;
  }

  return [
    { at: outer.start, text: "{", closes: false, depth },
    { at: outer.end, text: ";" + handle + ".check();}", closes: true, depth },
  ];
}

/** The insertions that make loops, functions, and what follows an `await` interruptible. */
function interruptible(handle: string, program: Acorn.Program): Array<Insertion> {
  const insertions: Array<Insertion> = [];

  Walk.fullAncestor(program, (node, _state, ancestors) => {
    const depth = ancestors.length;

    if (
      node.type === "ForStatement" ||
      node.type === "ForInStatement" ||
      node.type === "ForOfStatement" ||
      node.type === "WhileStatement" ||
      node.type === "DoWhileStatement"
    ) {
      insertions.push(...guard(handle, node.body, depth, false));

      if (node.type === "ForOfStatement" && node.await) {
        insertions.push(...after(handle, node, ancestors));
      }
    } else if (node.type === "CatchClause") {
      insertions.push(...guard(handle, node.body, depth, false));
    } else if (node.type === "AwaitExpression") {
      insertions.push(
        { at: node.start, text: handle + ".resumed(", closes: false, depth },
        { at: node.end, text: ")", closes: true, depth },
      );
    } else if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      insertions.push(
        ...guard(handle, node.body, depth, node.body.type !== "BlockStatement"),
      );
    }
  });

  return insertions;
}

/**
 * Captures the value of a final expression statement, unless it only assigns.
 *
 * A final directive stays in place, and its string is captured after it.
 */
function output(
  handle: string,
  code: string,
  program: Acorn.Program,
): Array<Insertion> {
  const last = program.body.at(-1);

  if (
    last?.type !== "ExpressionStatement" ||
    last.expression.type === "AssignmentExpression"
  ) {
    return [];
  }

  if (last.directive !== undefined) {
    const literal = code.slice(last.expression.start, last.expression.end);

    return [
      {
        at: last.end,
        text: ";" + handle + ".value = " + literal + ";",
        closes: false,
        depth: 0,
      },
    ];
  }

  // The semicolon goes before the statement, outside any parentheses around it.
  return [
    { at: last.start, text: ";", closes: false, depth: 0 },
    { at: last.expression.start, text: handle + ".value = (", closes: false, depth: 1 },
    { at: last.expression.end, text: ")", closes: true, depth: 1 },
  ];
}

function apply(code: string, insertions: ReadonlyArray<Insertion>): string {
  const sorted = insertions.toSorted(
    (a, b) =>
      a.at - b.at ||
      Number(b.closes) - Number(a.closes) ||
      (a.closes ? b.depth - a.depth : a.depth - b.depth),
  );
  let result = "";
  let from = 0;

  for (const insertion of sorted) {
    result += code.slice(from, insertion.at) + insertion.text;
    from = insertion.at;
  }

  return result + code.slice(from);
}

/** What to compile and which names cross the function's boundary. */
export interface Unit {
  readonly code: string;
  readonly cell: Analysis.Cell;
  readonly program: Acorn.Program;
  /**
   * Names whose values the function receives, in parameter order.
   *
   * An assigned name among them starts from the value it receives.
   */
  readonly inputs: ReadonlyArray<string>;
  /** Names whose values the function returns, in order. */
  readonly outputs: ReadonlyArray<string>;
}

/** Names the worker gives every execution unless the cell declares its own. */
const provided = ["console", "print"] as const;

/** The source of an async function expression that evaluates `unit`. */
export function compile(unit: Unit) {
  const handle = handleName(unit.code);
  const declared = new Set([...unit.cell.declared, ...unit.inputs]);
  const provide = provided.filter((name) => !declared.has(name));
  const parameters = [handle, ...provide, ...unit.inputs];
  const hoisted = unit.cell.assigned.filter((name) => !unit.inputs.includes(name));
  const body = apply(unit.code, [
    ...(hoisted.length > 0
      ? [
          {
            at: prologueEnd(unit.program),
            text: ";let " + hoisted.join(", ") + ";",
            closes: false,
            depth: -1,
          },
        ]
      : []),
    ...interruptible(handle, unit.program),
    ...output(handle, unit.code, unit.program),
  ]);
  const source =
    "(async function (" +
    parameters.join(", ") +
    ") {" +
    body +
    "\n;return [" +
    unit.outputs.join(", ") +
    "];})";

  return { source, provide };
}
