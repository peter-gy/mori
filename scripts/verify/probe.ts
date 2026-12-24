/**
 * Changes a spec in small ways that none of its variants names, and finds the rules that
 * notice none of them.
 *
 * Each change drops one condition of an `if` in an action, so that the action goes on
 * where the code would not. A rule that no change breaks may still be right, since the
 * spec can guard it twice or keep it by how the state is built. It is a place to look.
 *
 * @module
 */
import ts from "@typescript/typescript6";
import * as Frozen from "./frozen.ts";
import type * as Model from "./model.ts";
import * as Shape from "./shape.ts";
import * as Source from "./source.ts";

/** A spec with one condition dropped. */
export interface Change {
  /** The condition and its line, such as `line 12: !recorded`. */
  readonly name: string;
  readonly source: string;
}

/**
 * Every way to drop one condition of the spec's actions. It leaves out what the rules
 * themselves call, and conditions on `variant`, which the variants drop.
 */
export const changes = (
  source: string,
  rules: ReadonlyArray<string>,
): ReadonlyArray<Change> => {
  const parsed = Source.parse(source);
  const frozen = Frozen.find(
    parsed,
    new Map(
      [...parsed.state.keys()].map(
        (name) => [name, Source.writesOf(parsed, name)] as const,
      ),
    ),
  );
  const ends = Shape.ends(source);
  const judging = new Set(rules.flatMap((rule) => parsed.closure(rule)));
  const acting = new Set(
    [...parsed.exported]
      .filter((name) => !rules.includes(name) && !ends.has(name))
      .flatMap((name) => parsed.closure(name)),
  );
  const found: Array<Change> = [];

  for (const body of acting) {
    if (judging.has(body)) {
      continue;
    }
    Source.walk(body, (node) => {
      if (!ts.isIfStatement(node)) {
        return;
      }
      const isLeaving = Source.leaves(node.thenStatement);
      const conditions = Source.operands(
        node.expression,
        isLeaving ? ts.SyntaxKind.BarBarToken : ts.SyntaxKind.AmpersandAmpersandToken,
      );
      for (const condition of conditions) {
        const isNamed = Source.names(condition).some(({ text }) => text === "variant");
        if (isNamed || frozen.evaluate(condition) !== undefined) {
          continue;
        }
        const start = condition.getStart();
        const line = parsed.file.getLineAndCharacterOfPosition(start).line + 1;
        found.push({
          name: `line ${line}: ${condition.getText().replaceAll(/\s+/g, " ")}`,
          source: `${source.slice(0, start)}${isLeaving ? "false" : "true"}${source.slice(condition.end)}`,
        });
      }
    });
  }
  return found;
};

/** What the changes of one spec showed. */
export interface Result {
  readonly file: string;
  readonly changes: number;
  /** Changes whose check did not end or ran into an error. */
  readonly open: number;
  /** The rules that no change broke. */
  readonly unbroken: ReadonlyArray<string>;
}

/** Checks every change of the specs, `jobs` at once, and tells of each spec as it ends. */
export const run = async (
  specs: ReadonlyArray<{
    readonly file: string;
    readonly source: string;
    readonly rules: ReadonlyArray<string>;
  }>,
  jobs: number,
  check: (
    file: string,
    source: string,
    rules: ReadonlyArray<string>,
  ) => Promise<Model.Run>,
  tell: (result: Result) => void,
): Promise<void> => {
  const queue = specs.flatMap(({ file, source, rules }) => {
    const all = changes(source, rules);
    const subject = {
      file,
      changes: all.length,
      unbroken: new Set(rules),
      open: 0,
      left: all.length,
    };
    if (all.length === 0) {
      tell({ file, changes: 0, open: 0, unbroken: rules });
    }
    return all.map((change) => ({ subject, change }));
  });
  const work = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { subject, change } = next;
      // A check stops at the first rule that breaks, so it goes on with the others.
      while (subject.unbroken.size > 0) {
        const outcome = await check(subject.file, change.source, [...subject.unbroken]);
        if (outcome.status !== "broke") {
          subject.open += outcome.status === "passed" ? 0 : 1;
          break;
        }
        outcome.broke.forEach((rule) => subject.unbroken.delete(rule));
      }
      subject.left -= 1;
      if (subject.left === 0) {
        tell({ ...subject, unbroken: [...subject.unbroken] });
      }
    }
  };

  await Promise.all(Array.from({ length: jobs }, work));
};
