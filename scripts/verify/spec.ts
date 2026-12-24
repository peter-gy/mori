/**
 * Reads what a `*.tla.ts` spec says about itself: the tags of its module comment, and
 * the variants its `variant` constant can take.
 *
 * @module
 */
import ts from "@typescript/typescript6";

/** Code a spec describes, with the fingerprint it had when the spec was checked. */
export interface Cover {
  /** The file's path from the repository root. */
  readonly file: string;
  /** A declaration in the file, such as `make.dispatch`, or undefined for all of it. */
  readonly symbol: string | undefined;
  /** Undefined until someone records it with `--sync`. */
  readonly fingerprint: string | undefined;
}

/** A change to the model that has to break one rule. */
export interface Variant {
  /** A `mutation` drops a guard the code has. A `finding` shows a limit the code has. */
  readonly kind: "mutation" | "finding";
  /** The value of the spec's `variant` constant. */
  readonly name: string;
  /** The exported rule it breaks, or `deadlock`. */
  readonly rule: string;
  /** What the code would lose without the guard, or why the limit is accepted. */
  readonly why: string;
}

/** What a spec's module comment declares. */
export interface Header {
  readonly covers: ReadonlyArray<Cover>;
  readonly variants: ReadonlyArray<Variant>;
  /** Whether only `--full` runs check the spec. */
  readonly full: boolean;
  /** Tags that are missing, misspelled or incomplete, each as a sentence. */
  readonly problems: ReadonlyArray<string>;
}

const moduleComment = /^\s*\/\*\*([\s\S]*?)\*\//;

/** The tags of a module comment. A tag's text runs to the next tag or blank line. */
const tags = (source: string) => {
  const found: Array<{ name: string; text: string }> = [];
  let open = false;

  for (const raw of (moduleComment.exec(source)?.[1] ?? "").split("\n")) {
    const line = raw.replace(/^\s*\*? ?/, "").trim();
    const tag = /^@(\w+)(?:\s+(.*))?$/.exec(line);
    const last = found.at(-1);

    if (tag !== null) {
      found.push({ name: tag[1] ?? "", text: tag[2] ?? "" });
      open = true;
    } else if (line === "") {
      open = false;
    } else if (open && last !== undefined) {
      last.text = `${last.text} ${line}`.trim();
    }
  }

  return found;
};

/** Reads the module comment of a spec's source. */
export const read = (source: string): Header => {
  const covers: Array<Cover> = [];
  const variants: Array<Variant> = [];
  const problems: Array<string> = [];
  const present = new Set<string>();
  let full = false;

  for (const { name, text } of tags(source)) {
    if (text !== "") {
      present.add(name);
    }
    switch (name) {
      case "covers": {
        const cover = /^([^\s#]+)(?:#(\S+))?(?:\s+([0-9a-f]{16}))?$/.exec(text);
        if (cover?.[1] === undefined) {
          problems.push(`\`@covers ${text}\` is not \`<file>#<symbol> <fingerprint>\``);
        } else {
          covers.push({ file: cover[1], symbol: cover[2], fingerprint: cover[3] });
        }
        break;
      }
      case "mutation":
      case "finding": {
        const variant = /^(\w+)\s+(\w+)\s+(\S.*)$/.exec(text);
        const [, id, rule, why] = variant ?? [];
        if (id === undefined || rule === undefined || why === undefined) {
          problems.push(`\`@${name} ${text}\` is not \`<name> <rule> <why>\``);
        } else if (variants.some((other) => other.name === id)) {
          problems.push(`two variants are named ${id}`);
        } else {
          variants.push({ kind: name, name: id, rule, why });
        }
        break;
      }
      case "tier":
        full = text === "full";
        if (!full) {
          problems.push(`\`@tier ${text}\` is not \`@tier full\``);
        }
        break;
      case "bounds":
      case "omits":
      case "module":
        break;
      default:
        problems.push(`\`@${name}\` is no tag of a spec's module comment`);
    }
  }

  for (const [name, wanted] of [
    ["covers", "name the code the spec describes"],
    ["bounds", "say how far the check looks"],
    ["omits", "say what the model leaves out and why that is safe"],
  ] as const) {
    if (!present.has(name)) {
      problems.push(`the module comment has no @${name}: ${wanted}`);
    }
  }

  const declared = names(source, "variant");
  for (const { name } of variants) {
    if (!declared.includes(name)) {
      problems.push(
        `\`const variant = "none" as "none" | ...\` has no "${name}", which a tag names`,
      );
    }
  }
  for (const name of declared) {
    if (name !== "none" && !variants.some((variant) => variant.name === name)) {
      problems.push(`no @mutation or @finding says which rule "${name}" breaks`);
    }
  }

  return {
    covers,
    // One the spec doesn't implement can't be run.
    variants: variants.filter(({ name }) => declared.includes(name)),
    full,
    problems,
  };
};

const declaration = (constant: string) =>
  new RegExp(`^const ${constant} =\\s+"(\\w+)" as\\s+([^;]+);`, "m");

/** The values the constant's type lists, empty when the spec has no such constant. */
const names = (source: string, constant: string): ReadonlyArray<string> => {
  const type = declaration(constant).exec(source)?.[2] ?? "";
  const alias = /^\w+$/.test(type)
    ? new RegExp(`^type ${type} =([^;]+);`, "m").exec(source)?.[1]
    : undefined;

  return [...(alias ?? type).matchAll(/"(\w+)"/g)].flatMap((match) => match[1] ?? []);
};

/** Whether the spec has wider bounds for `--full`, behind its `tier` constant. */
export const hasFullBounds = (source: string) => names(source, "tier").includes("full");

/**
 * The spec's source with its `variant` or `tier` constant set to `value`.
 *
 * @throws If the constant's type doesn't list the value, since the check would then
 * pass or fail for the spec as written.
 */
export const swap = (source: string, constant: "variant" | "tier", value: string) => {
  if (!names(source, constant).includes(value)) {
    throw new Error(`the spec's ${constant} constant has no "${value}"`);
  }
  return source.replace(declaration(constant), `const ${constant} = "${value}" as $2;`);
};

/**
 * The spec's functions that can call `process.exit()`, themselves or through another
 * function of the spec. A state in which such an action runs is an end.
 */
export const ends = (source: string): ReadonlySet<string> => {
  const file = ts.createSourceFile("spec.ts", source, ts.ScriptTarget.Latest, true);
  const functions = new Map<string, ts.Node>();
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      functions.set(statement.name.text, statement);
    }
    if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(name) &&
          initializer !== undefined &&
          (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
        ) {
          functions.set(name.text, initializer);
        }
      }
    }
  }
  const exits = (node: ts.Node, visited: ReadonlySet<string>): boolean => {
    if (
      ts.isPropertyAccessExpression(node) &&
      node.expression.getText(file) === "process" &&
      node.name.text === "exit"
    ) {
      return true;
    }
    const called =
      ts.isIdentifier(node) && !visited.has(node.text)
        ? functions.get(node.text)
        : undefined;
    return (
      (called !== undefined &&
        exits(called, new Set([...visited, node.getText(file)]))) ||
      (ts.forEachChild(node, (child) => exits(child, visited)) ?? false)
    );
  };
  return new Set(
    [...functions].flatMap(([name, node]) =>
      exits(node, new Set([name])) ? [name] : [],
    ),
  );
};
