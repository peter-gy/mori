/**
 * Tracks local workspace Mojo modules and packages imported by a document's cells,
 * following transitive absolute and relative imports so `unitKey` and slot layout
 * hashes invalidate whenever an imported workspace file changes.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as Reader from "../Reader.ts";

interface ImportTarget {
  /** Number of leading dots for relative imports (0 for absolute imports). */
  readonly dots: number;
  /** Dotted module path segments (may be empty for `from . import foo`). */
  readonly moduleParts: ReadonlyArray<string>;
  /** Imported member names from `from ... import a, b` (empty for `import ...`). */
  readonly names: ReadonlyArray<string>;
}

/** Parses one top-level Mojo `import` or `from ... import ...` statement into targets. */
function parseImportTargets(stmtCode: string): Array<ImportTarget> {
  const cleaned = stmtCode
    .replaceAll(/#[^\n]*/g, "")
    .replaceAll(/[()\\\n]/g, " ")
    .trim();

  if (cleaned.startsWith("from ")) {
    const match = /^from\s+(\.*)(\S*)\s+import\s+(.+)$/.exec(cleaned);

    if (match === null) {
      return [];
    }
    const dots = match[1].length;
    const modPath = match[2];
    const rhs = match[3].trim();
    const moduleParts = modPath === "" ? [] : modPath.split(".").filter(Boolean);
    const names =
      rhs === "*"
        ? []
        : rhs
            .split(",")
            .map((entry) =>
              entry
                .trim()
                .split(/\s+as\s+/)[0]
                .trim(),
            )
            .filter((name) => /^[A-Za-z_]\w*$/.test(name));

    return [{ dots, moduleParts, names }];
  }

  if (cleaned.startsWith("import ")) {
    const rhs = cleaned.slice("import ".length).trim();

    return rhs
      .split(",")
      .map((entry) =>
        entry
          .trim()
          .split(/\s+as\s+/)[0]
          .trim(),
      )
      .filter((mod) => mod.length > 0)
      .map((mod) => ({
        dots: 0,
        moduleParts: mod.split(".").filter(Boolean),
        names: [],
      }));
  }

  return [];
}

function isFile(filePath: string): boolean {
  try {
    return NodeFs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Resolves candidate `.mojo`, `__init__.mojo`, and `.mojoc` files for one import target. */
function resolveTargetFiles(
  workspaceRoot: string,
  fromDir: string,
  target: ImportTarget,
): Array<string> {
  let baseDir = workspaceRoot;

  if (target.dots > 0) {
    baseDir = fromDir;
    for (let up = 1; up < target.dots; up++) {
      baseDir = NodePath.dirname(baseDir);
    }
  }

  // Never escape the workspace root.
  const relBase = NodePath.relative(workspaceRoot, baseDir);

  if (relBase.startsWith("..") || NodePath.isAbsolute(relBase)) {
    return [];
  }

  const found: Array<string> = [];
  const addCandidate = (stemPath: string) => {
    for (const candidate of [
      `${stemPath}.mojo`,
      NodePath.join(stemPath, "__init__.mojo"),
      `${stemPath}.mojoc`,
    ]) {
      if (isFile(candidate)) {
        found.push(candidate);
      }
    }
  };

  // Include package `__init__.mojo` for every intermediate package segment.
  let prefix = baseDir;

  if (target.dots > 0) {
    const pkgInit = NodePath.join(baseDir, "__init__.mojo");

    if (isFile(pkgInit)) {
      found.push(pkgInit);
    }
  }
  for (let i = 0; i < target.moduleParts.length; i++) {
    prefix = NodePath.join(prefix, target.moduleParts[i]);
    if (i < target.moduleParts.length - 1) {
      const initPath = NodePath.join(prefix, "__init__.mojo");

      if (isFile(initPath)) {
        found.push(initPath);
      }
    } else {
      addCandidate(prefix);
    }
  }

  // `from pkg import submod` may import a submodule file `pkg/submod.mojo` or package `pkg/submod/__init__.mojo`.
  for (const name of target.names) {
    addCandidate(NodePath.join(prefix, name));
  }

  return found;
}

/** Collects all workspace files transitively imported by `importStatements`. */
function collectTransitiveFiles(
  workspaceRoot: string,
  importStatements: ReadonlyArray<string>,
): Array<string> {
  const visited = new Set<string>();
  const queue: Array<string> = [];

  const enqueue = (filePath: string) => {
    let real = filePath;

    try {
      real = NodeFs.realpathSync(filePath);
    } catch {
      // Keep original path when realpath fails.
    }
    if (visited.has(real)) {
      return;
    }
    visited.add(real);
    queue.push(real);
  };

  for (const stmt of importStatements) {
    for (const target of parseImportTargets(stmt)) {
      for (const file of resolveTargetFiles(workspaceRoot, workspaceRoot, target)) {
        enqueue(file);
      }
    }
  }

  for (let idx = 0; idx < queue.length; idx++) {
    const file = queue[idx];

    if (!file.endsWith(".mojo")) {
      continue;
    }
    let content: string;

    try {
      content = NodeFs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const parsed = Reader.read(content);
    const fileDir = NodePath.dirname(file);

    for (const stmt of parsed.statements) {
      if (stmt.kind !== "import") {
        continue;
      }
      for (const target of parseImportTargets(stmt.code)) {
        for (const resolved of resolveTargetFiles(workspaceRoot, fileDir, target)) {
          enqueue(resolved);
        }
      }
    }
  }

  return [...visited].sort();
}

function hashFiles(workspaceRoot: string, files: ReadonlyArray<string>): string {
  if (files.length === 0) {
    return "";
  }
  const hash = NodeCrypto.createHash("sha256");

  for (const file of files) {
    hash.update(NodePath.relative(workspaceRoot, file));
    hash.update("\0");
    try {
      hash.update(NodeFs.readFileSync(file));
    } catch {
      hash.update("<unreadable>");
    }
    hash.update("\0");
  }

  return hash.digest("hex").slice(0, 16);
}

/** Workspace dependency fingerprint for a set of document cells. */
export interface WorkspaceSnapshot {
  /** Per-cell hash of transitively imported workspace files, keyed by cell id. */
  readonly byCell: ReadonlyMap<string, string>;
  /** Combined hash of all workspace files imported by any cell in the document. */
  readonly overall: string;
}

/**
 * Computes content hashes for every workspace module transitively imported by `parts`.
 *
 * Returns empty hashes when `workspace` is null or does not exist.
 */
export function fingerprintWorkspace(
  workspace: string | null,
  parts: ReadonlyArray<{ readonly id: string; readonly cell: Reader.Cell }>,
): WorkspaceSnapshot {
  if (workspace === null) {
    return { byCell: new Map(), overall: "" };
  }
  let root: string;

  try {
    root = NodeFs.realpathSync(workspace);
  } catch {
    return { byCell: new Map(), overall: "" };
  }

  const byCell = new Map<string, string>();
  const allFiles = new Set<string>();

  for (const part of parts) {
    const importStmts = part.cell.statements
      .filter((stmt) => stmt.kind === "import")
      .map((stmt) => stmt.code);

    if (importStmts.length === 0) {
      continue;
    }
    const files = collectTransitiveFiles(root, importStmts);

    if (files.length > 0) {
      byCell.set(part.id, hashFiles(root, files));
      for (const file of files) {
        allFiles.add(file);
      }
    }
  }

  return {
    byCell,
    overall: hashFiles(root, [...allFiles].sort()),
  };
}
