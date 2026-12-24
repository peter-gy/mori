/**
 * Fingerprints the code a spec covers, one declaration at a time, and tells which of it
 * changed since someone last checked the spec against it.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import ts from "@typescript/typescript6";
import * as Spec from "./spec.ts";

/** The fingerprint of covered code, or why there is none. */
export type Fingerprint =
  | { readonly found: true; readonly value: string }
  | { readonly found: false; readonly reason: string };

const none = (reason: string): Fingerprint => ({ found: false, reason });

const digest = (text: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The tokens of `node` without comments, so reformatting them changes nothing. */
const tokens = (node: ts.Node, source: ts.SourceFile): ReadonlyArray<string> => {
  if (
    node.kind >= ts.SyntaxKind.FirstJSDocNode &&
    node.kind <= ts.SyntaxKind.LastJSDocNode
  ) {
    return [];
  }
  const children = node.getChildren(source);
  if (children.length > 0) {
    return children.flatMap((child) => tokens(child, source));
  }
  const text = node.getText(source);
  return text === "" ? [] : [text];
};

/** A declaration with the names that lead to it, such as `["make", "dispatch"]`. */
interface Declared {
  readonly path: ReadonlyArray<string>;
  readonly node: ts.Node;
  /** Whether it is a field or a type, which a name means only if nothing else has it. */
  readonly minor: boolean;
}

const nameOf = (node: ts.Node, source: ts.SourceFile) => {
  if (ts.isConstructorDeclaration(node)) {
    return "constructor";
  }
  const named =
    (ts.isVariableDeclaration(node) && node.initializer !== undefined) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isAccessor(node) ||
    ts.isClassDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isPropertyAssignment(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isModuleDeclaration(node)
      ? node.name
      : undefined;

  if (
    named === undefined ||
    ts.isObjectBindingPattern(named) ||
    ts.isArrayBindingPattern(named)
  ) {
    return undefined;
  }
  return ts.isStringLiteral(named) ? named.text : named.getText(source);
};

const declarations = (source: ts.SourceFile): ReadonlyArray<Declared> => {
  const found: Array<Declared> = [];
  const visit = (node: ts.Node, path: ReadonlyArray<string>) => {
    const name = nameOf(node, source);
    const here = name === undefined ? path : [...path, name];
    if (name !== undefined) {
      const minor =
        ts.isPropertyAssignment(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node);
      found.push({ path: here, node, minor });
    }
    ts.forEachChild(node, (child) => visit(child, here));
  };
  visit(source, []);
  return found;
};

/** Whether `path` ends in the symbol's last name and passes its others in order. */
const matches = (path: ReadonlyArray<string>, symbol: ReadonlyArray<string>) => {
  if (path.at(-1) !== symbol.at(-1)) {
    return false;
  }
  const outer = path.slice(0, -1);
  let from = 0;
  return symbol.slice(0, -1).every((name) => {
    const at = outer.indexOf(name, from);
    from = at + 1;
    return at >= 0;
  });
};

/** One declaration may have several nodes: a function's overloads, or a getter and setter. */
const isOneDeclaration = (found: ReadonlyArray<Declared>) =>
  found.every(({ node }) => node.parent === found[0]?.node.parent) &&
  (found.every(({ node }) => ts.isAccessor(node)) ||
    (found.every(({ node }) => ts.isFunctionLike(node) && !ts.isAccessor(node)) &&
      found.filter(
        ({ node }) =>
          ts.isFunctionLike(node) && "body" in node && node.body !== undefined,
      ).length === 1));

const line = (source: ts.SourceFile, node: ts.Node) =>
  source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

/**
 * The first 16 hex digits of the SHA-256 of the covered file, or of the tokens of the
 * covered declaration in it.
 */
export const fingerprint = (
  { file, symbol }: Pick<Spec.Cover, "file" | "symbol">,
  base: string,
): Fingerprint => {
  const path = NodePath.resolve(base, file);
  if (!NodeFs.existsSync(path)) {
    return none(`${file} is gone`);
  }
  if (symbol === undefined) {
    return { found: true, value: digest(NodeFs.readFileSync(path)) };
  }
  const source = ts.createSourceFile(
    path,
    NodeFs.readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const names = symbol.split(".");
  const all = declarations(source).filter((declared) => matches(declared.path, names));
  // A name that is the whole way to a declaration means that one, however many nested
  // declarations share it.
  const exact = all.filter((declared) => declared.path.length === names.length);
  const candidates = exact.length > 0 ? exact : all;
  const major = candidates.filter(({ minor }) => !minor);
  const found = major.length > 0 ? major : candidates;

  if (found.length === 0) {
    return none(`${file} has no declaration named ${symbol}`);
  }
  if (found.length > 1 && !isOneDeclaration(found)) {
    const places = found.map(
      (declared) => `${declared.path.join(".")} on line ${line(source, declared.node)}`,
    );
    return none(
      `${file} has ${found.length} declarations named ${symbol}: ${places.join(", ")}`,
    );
  }
  return {
    found: true,
    value: digest(found.flatMap(({ node }) => tokens(node, source)).join("\n")),
  };
};

/** One reason a spec may no longer describe its covered code. */
export interface Drift {
  /** `changed` code differs from the record, and `unresolved` code can't be found. */
  readonly kind: "changed" | "unresolved";
  readonly message: string;
}

/**
 * What changed in the code the spec at `file` covers since its fingerprints were
 * recorded. Paths resolve against `base`.
 */
export const drift = (file: string, base: string): ReadonlyArray<Drift> => {
  const { covers } = Spec.read(
    NodeFs.readFileSync(NodePath.resolve(base, file), "utf8"),
  );

  return covers.flatMap((cover): ReadonlyArray<Drift> => {
    const current = fingerprint(cover, base);
    if (!current.found) {
      return [{ kind: "unresolved", message: current.reason }];
    }
    if (current.value === cover.fingerprint) {
      return [];
    }
    const label =
      cover.symbol === undefined ? cover.file : `${cover.symbol} in ${cover.file}`;
    const what =
      cover.fingerprint === undefined
        ? "has no fingerprint yet"
        : "changed since the spec was checked against it";
    return [
      {
        kind: "changed",
        message: `${label} ${what}. Read it against the spec, update the spec, then run \`node scripts/verify.ts --sync ${file}\`.`,
      },
    ];
  });
};

/**
 * Records the current fingerprint of all the code the spec at `file` covers. If some of
 * that code can't be found, it writes nothing and returns why.
 */
export const sync = (file: string, base: string): ReadonlyArray<string> => {
  const path = NodePath.resolve(base, file);
  const source = NodeFs.readFileSync(path, "utf8");
  const reasons: Array<string> = [];
  let updated = source;

  for (const cover of Spec.read(source).covers) {
    const current = fingerprint(cover, base);
    if (!current.found) {
      reasons.push(current.reason);
      continue;
    }
    const target =
      cover.symbol === undefined ? cover.file : `${cover.file}#${cover.symbol}`;
    const literal = target.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    updated = updated.replace(
      new RegExp(`(@covers[ \\t]+${literal})(?:[ \\t]+[0-9a-f]{16})?(?=\\s)`),
      `$1 ${current.value}`,
    );
  }

  if (reasons.length === 0) {
    NodeFs.writeFileSync(path, updated);
  }
  return reasons;
};
