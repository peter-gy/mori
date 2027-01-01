/**
 * Builds the `mori` package that other repositories install from Git, and commits it to
 * the local `package` branch.
 *
 * A Git dependency receives the files of a commit as they are. The workspace's own
 * packages are TypeScript, which Node refuses to run from `node_modules`, and they name
 * each other and marimo's prepared packages in ways that only resolve here. So this
 * compiles the modules in {@link modules} with everything they import into one package,
 * which is the whole tree of its commit. Installing it runs no script.
 *
 * ```sh
 * bun scripts/package.ts
 * ```
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import ts from "@typescript/typescript6";
import workspace from "../package.json" with { type: "json" };
import clients from "../packages/@mori-clients/package.json" with { type: "json" };
import core from "../packages/@mori-core/package.json" with { type: "json" };
import protocol from "../packages/@mori-protocol/package.json" with { type: "json" };
import marimo from "../vendor/host-protocol/package.json" with { type: "json" };

const root = NodePath.resolve(import.meta.dirname, "..");
const vendor = NodePath.join(root, "vendor/host-protocol");

/** The local branch that names the last package, and where consumers pin its commits. */
const branch = "refs/heads/package";
const published = "refs/remotes/origin/package";

/** The modules consumers import, by package. `./Host` of `core` is `mori/core/Host`. */
const modules = {
  clients: ["./Client", "./Edit", "./Freshness", "./Session"],
  core: [
    "./Backend",
    "./Document",
    "./Host",
    "./Http",
    "./Ids",
    "./Notebook",
    "./Protocol",
    "./Records",
    "./Runner",
    "./Steps",
  ],
  protocol: ["./Schemas"],
} as const;

interface Member {
  readonly directory: string;
  readonly exports: Readonly<Record<string, string>>;
}

/** The packages whose files the package holds, each with its directory there. */
const members: ReadonlyMap<string, Member> = new Map<string, Member>([
  ["@marimo-team/host-protocol", { directory: "marimo", exports: marimo.exports }],
  ["@mori/clients", { directory: "clients", exports: clients.exports }],
  ["@mori/core", { directory: "core", exports: core.exports }],
  ["@mori/protocol", { directory: "protocol", exports: protocol.exports }],
]);

/** What the package leaves to its consumer: its one peer, and Node's own modules. */
const provided = /^(effect(\/|$)|node:)/;

/** What the workspace's package `id` exports as `name`, such as `./src/Host.ts`. */
function exported(id: string, name: string): string {
  const path = members.get(id)?.exports[name];
  if (path === undefined) {
    throw new Error(`${id} has no export ${name}`);
  }
  return path;
}

/** The package's file for an export, such as `core/Host.js` for `./Host` of `@mori/core`. */
const compiled = (id: string, name: string) =>
  exported(id, name)
    .replace(/^\.\/(src|dist)/, members.get(id)?.directory ?? "")
    .replace(/\.ts$/, ".js");

/** The package's file that `specifier` names in `file`. */
function resolve(specifier: string, file: string): string {
  if (specifier.startsWith(".")) {
    return NodePath.posix
      .join(NodePath.posix.dirname(file), specifier)
      .replace(/\.ts$/, ".js");
  }
  const [scope, name, ...path] = specifier.split("/");
  const id = `${scope}/${name}`;
  if (!members.has(id)) {
    throw new Error(`${file} imports ${specifier}, which its consumers would lack.`);
  }
  return compiled(id, [".", ...path].join("/"));
}

const exports: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(modules).flatMap(([name, paths]) =>
    paths.map((path) => [
      `./${name}/${path.slice(2)}`,
      `./${compiled(`@mori/${name}`, path)}`,
    ]),
  ),
);

/** The literal that names a module in `node`, if `node` imports one. */
function specifierOf(node: ts.Node): ts.StringLiteral | undefined {
  let literal: ts.Node | undefined;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    literal = node.moduleSpecifier;
  } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    literal = node.argument.literal;
  } else if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword
  ) {
    literal = node.arguments[0];
  }
  return literal !== undefined && ts.isStringLiteral(literal) ? literal : undefined;
}

/**
 * Points every import in `text`, the content of the package's `file`, at a file of the
 * package, and writes the imports in its examples as a consumer does.
 */
function relink(text: string, file: string): string {
  let linked = "";
  let end = 0;
  const visit = (node: ts.Node): void => {
    const specifier = specifierOf(node);
    if (specifier !== undefined && !provided.test(specifier.text)) {
      const path = NodePath.posix.relative(
        NodePath.posix.dirname(file),
        resolve(specifier.text, file),
      );
      linked += text.slice(end, specifier.getStart());
      linked += JSON.stringify(path.startsWith(".") ? path : `./${path}`);
      end = specifier.end;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true));
  return `${linked}${text.slice(end)}`.replaceAll(
    /(?<=from ")@mori\/([\w/]+)(?=")/g,
    (name, path: string) => (`./${path}` in exports ? `mori/${path}` : name),
  );
}

/** The compiler options of the workspace, for output that its consumers read. */
function compilerOptions(): ts.CompilerOptions {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    NodePath.join(root, "tsconfig.json"),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: ({ messageText }) => {
        throw new Error(ts.flattenDiagnosticMessageText(messageText, "\n"));
      },
    },
  );
  return {
    ...parsed?.options,
    declaration: true,
    newLine: ts.NewLineKind.LineFeed,
    noEmit: false,
    outDir: root,
    // The compiler writes no output for a module it finds in `node_modules`, where the
    // workspace links its packages.
    paths: Object.fromEntries(
      [...members].flatMap(([id, { directory, exports }]) =>
        id.startsWith("@mori/")
          ? Object.entries(exports).map(([name, path]) => [
              `${id}${name.slice(1)}`,
              [NodePath.join(root, "packages", `@mori-${directory}`, path)],
            ])
          : [],
      ),
    ),
    rewriteRelativeImportExtensions: true,
    rootDir: NodePath.join(root, "packages"),
  };
}

const manifest = {
  name: "mori",
  version: "0.0.0",
  private: true,
  description: "Serve and follow reactive documents over the marimo host protocol",
  license: workspace.license,
  repository: "github:peter-gy/mori",
  type: "module",
  sideEffects: false,
  engines: workspace.engines,
  exports,
  peerDependencies: { effect: `^${core.dependencies.effect}` },
  marimo: workspace.marimo,
};

/**
 * Writes the package to `directory`, which has to be empty or not exist yet. Nothing that
 * is already there is changed or removed.
 */
export function build(directory: string): void {
  NodeFs.mkdirSync(directory, { recursive: true });
  if (NodeFs.readdirSync(directory).length > 0) {
    throw new Error(`${directory} is not empty.`);
  }
  const files = new Map([["package.json", `${JSON.stringify(manifest, null, 2)}\n`]]);
  const program = ts.createProgram(
    Object.entries(modules).flatMap(([name, paths]) =>
      paths.map((path) =>
        NodePath.join(
          root,
          "packages",
          `@mori-${name}`,
          exported(`@mori/${name}`, path),
        ),
      ),
    ),
    compilerOptions(),
  );
  const { diagnostics } = program.emit(undefined, (path, text) => {
    // The compiler writes `packages/@mori-core/src/Host.ts` as `@mori-core/src/Host.js`.
    const file = NodePath.relative(root, path)
      .split(NodePath.sep)
      .join("/")
      .replace(/^@mori-(\w+)\/src\//, "$1/");
    files.set(file, relink(text, file));
  });
  // `vp check` checks the sources, with a compiler that knows more of Node's library.
  const problems = [...program.getOptionsDiagnostics(), ...diagnostics];
  if (problems.length > 0) {
    throw new Error(
      ts.formatDiagnostics(problems, {
        getCanonicalFileName: (name) => name,
        getCurrentDirectory: () => root,
        getNewLine: () => "\n",
      }),
    );
  }
  const dist = NodePath.join(vendor, "dist");
  for (const entry of NodeFs.readdirSync(dist, { encoding: "utf8", recursive: true })) {
    if (/\.(d\.ts|js)$/.test(entry)) {
      const file = NodePath.posix.join("marimo", ...entry.split(NodePath.sep));
      files.set(
        file,
        relink(NodeFs.readFileSync(NodePath.join(dist, entry), "utf8"), file),
      );
    }
  }

  for (const [file, text] of files) {
    const path = NodePath.join(directory, file);
    NodeFs.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFs.writeFileSync(path, text, { flag: "wx" });
  }
  for (const [source, file] of [
    [NodePath.join(root, "LICENSE"), "LICENSE"],
    [NodePath.join(root, "docs/package.md"), "README.md"],
    [NodePath.join(vendor, "LICENSE"), "marimo/LICENSE"],
  ] as const) {
    NodeFs.copyFileSync(
      source,
      NodePath.join(directory, file),
      NodeFs.constants.COPYFILE_EXCL,
    );
  }
}

/** Runs Git in `repository` and answers what it prints. */
const git = (
  repository: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = {},
) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd: repository,
    encoding: "utf8",
    env: { ...process.env, ...env },
  }).trim();

/** The commit that `ref` names in `repository`, and the worktree that has it checked out. */
function lookup(repository: string, ref: string) {
  const format = "--format=%(refname)%00%(objectname)%00%(worktreepath)";
  // Git answers a pattern with the refs below it too, such as `package/draft`.
  for (const line of git(repository, ["for-each-ref", format, ref]).split("\n")) {
    const [name, tip = "", worktree = ""] = line.split("\0");
    if (name === ref) {
      return { tip, worktree };
    }
  }
  return { tip: "", worktree: "" };
}

/**
 * Moves the local `package` branch of `repository` forward to `target`.
 *
 * It refuses to drop a commit that the branch has and `target` lacks, which is also how
 * a branch of that name with other work in it is left alone, and to move a branch under
 * a worktree that has it checked out.
 */
function advance(repository: string, target: string): void {
  const { tip, worktree } = lookup(repository, branch);
  if (tip === target) {
    return;
  }
  if (worktree !== "") {
    throw new Error(`${worktree} has the package branch checked out. Switch it first.`);
  }
  if (
    tip !== "" &&
    git(repository, ["rev-list", "--max-count=1", tip, `^${target}`]) !== ""
  ) {
    throw new Error(
      `The local package branch at ${tip} has commits that origin lacks. Rename or delete it, then package again.`,
    );
  }
  // Git refuses this when the branch moved since, or was created in the meantime.
  git(repository, ["update-ref", "--no-deref", branch, target, tip]);
}

/**
 * Commits `directory`, the package of the `revision` of `repository`, moves the
 * local `package` branch forward to the commit, and answers it. The checkout and index
 * stay as they are, and so does a branch that would lose a commit.
 *
 * The commit follows the last one that was fetched from `origin`, so a package that was
 * never pushed leaves no trace in what gets published. When that one holds the same files
 * it is the answer. The same person who packages a revision again gets the same commit.
 */
export function commit(
  directory: string,
  repository: string,
  revision: string,
): string {
  const temporary = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "mori-index-"));
  try {
    const env = {
      GIT_DIR: git(repository, ["rev-parse", "--absolute-git-dir"]),
      GIT_INDEX_FILE: NodePath.join(temporary, "index"),
      GIT_WORK_TREE: directory,
    };
    git(directory, ["add", "--all", "--force", "."], env);
    const tree = git(directory, ["write-tree"], env);
    const { tip } = lookup(repository, published);
    const unchanged =
      tip !== "" && git(repository, ["rev-parse", `${tip}^{tree}`]) === tree;
    const date = git(repository, ["show", "--no-patch", "--format=%cI", revision]);
    const answer = unchanged
      ? tip
      : git(
          repository,
          [
            "commit-tree",
            tree,
            ...(tip === "" ? [] : ["-p", tip]),
            "-m",
            `Package mori at ${revision.slice(0, 12)}`,
            "-m",
            `Source: ${revision}`,
          ],
          { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
        );
    advance(repository, answer);
    return answer;
  } finally {
    NodeFs.rmSync(temporary, { recursive: true });
  }
}

function main(): void {
  // It takes no arguments, and refuses any before it writes something.
  NodeUtil.parseArgs();
  if (git(root, ["status", "--porcelain"]) !== "") {
    throw new Error(
      "Commit or remove every change first, so HEAD is what gets packaged.",
    );
  }
  if (!marimo.version.endsWith(workspace.marimo.revision)) {
    throw new Error(
      `Setup prepared marimo ${marimo.version}. Run it without MARIMO_CHECKOUT for ${workspace.marimo.revision}.`,
    );
  }
  const installed: unknown = JSON.parse(
    NodeFs.readFileSync(
      NodePath.join(root, "packages/@mori-core/node_modules/effect/package.json"),
      "utf8",
    ),
  );
  if (
    typeof installed !== "object" ||
    installed === null ||
    !("version" in installed) ||
    installed.version !== core.dependencies.effect
  ) {
    throw new Error(`Run setup, which installs effect ${core.dependencies.effect}.`);
  }
  const directory = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "mori-package-"));
  try {
    build(directory);
    const made = commit(directory, root, git(root, ["rev-parse", "HEAD"]));
    process.stdout.write(`"mori": "github:peter-gy/mori#${made}"\n`);
  } finally {
    NodeFs.rmSync(directory, { recursive: true });
  }
}

if (import.meta.main) {
  main();
}
