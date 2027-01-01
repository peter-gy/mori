import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import * as Package from "./package.ts";

/** An application of its own, which this test installs outside the workspace. */
const fixture = NodePath.join(import.meta.dirname, "fixtures/consumer");

/** How long one command may take, which for the first install includes its downloads. */
const patience = 90_000;

/** A command that takes too long fails with what it printed before its case times out. */
const timeout = 2 * patience;

let base: string;
/** The installed application, the package it pins, and the environment of its machine. */
let app: string;
let packaged: string;
let pinned: string;
let env: NodeJS.ProcessEnv;

const running = new Set<NodeChildProcess.ChildProcess>();

/** Ends a command together with what it started. */
const end = ({ pid }: NodeChildProcess.ChildProcess) => {
  if (pid !== undefined) {
    process.kill(-pid, "SIGKILL");
  }
};

/** Runs a command of the application and answers its standard output. */
const run = (directory: string, command: string, ...args: ReadonlyArray<string>) =>
  new Promise<string>((resolve, reject) => {
    const child = NodeChildProcess.spawn(command, args, {
      cwd: directory,
      detached: true,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    running.add(child);
    const timer = setTimeout(() => end(child), patience);
    let output = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (output += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (errors += text));
    const settle = (failure: string | null) => {
      clearTimeout(timer);
      running.delete(child);
      if (failure === null) {
        resolve(output);
      } else {
        const said = `${command} ${args.join(" ")} ${failure}\n${output}${errors}`;
        reject(new Error(said));
      }
    };
    child.on("error", ({ message }) => settle(message));
    child.on("close", (code, signal) =>
      settle(code === 0 ? null : `ended with ${code ?? signal}`),
    );
  });

/** Runs a program that the application installed. */
const bin = (name: string, ...args: ReadonlyArray<string>) =>
  run(app, NodePath.join(app, "node_modules/.bin", name), ...args);

const read = (...path: ReadonlyArray<string>) =>
  NodeFs.readFileSync(NodePath.join(...path), "utf8");

/** Installs with the pnpm that the application names, from a store of its own. */
const install = (directory: string, ...args: ReadonlyArray<string>) => {
  const { packageManager }: { readonly packageManager: string } = JSON.parse(
    read(directory, "package.json"),
  );
  const store = `--store-dir=${NodePath.join(base, "store")}`;
  const pnpm = ["exec", "--yes", `--package=${packageManager}`, "--", "pnpm"];
  return run(directory, "npm", ...pnpm, "install", store, ...args);
};

/**
 * The environment of a machine that has Node, npm and Git, and nothing of this
 * workspace: neither its other tools nor what a package manager told its scripts.
 */
const machine = (): NodeJS.ProcessEnv => {
  const tools = NodePath.join(base, "tools");
  const home = NodePath.join(base, "home");
  NodeFs.mkdirSync(tools);
  NodeFs.mkdirSync(home);
  for (const tool of ["node", "npm", "git"]) {
    const path = NodeChildProcess.execFileSync("which", [tool], { encoding: "utf8" });
    NodeFs.writeFileSync(
      NodePath.join(tools, tool),
      `#!/bin/sh\nexec "${path.trim()}" "$@"\n`,
      { mode: 0o755 },
    );
  }
  const network = Object.entries(process.env).filter(([name]) =>
    /^(https?_proxy|no_proxy|node_extra_ca_certs|ssl_cert_file)$/i.test(name),
  );
  return {
    ...Object.fromEntries(network),
    HOME: home,
    PATH: [tools, "/usr/bin", "/bin"].join(NodePath.delimiter),
  };
};

/** The files below a directory. */
const files = (directory: string) =>
  new Set(NodeFs.readdirSync(directory, { encoding: "utf8", recursive: true }));

const git = (repository: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd: repository, encoding: "utf8" });

/** Makes a repository with one commit, one staged change and one unstaged change. */
const repository = (name: string) => {
  const directory = NodePath.join(base, name);
  NodeFs.mkdirSync(directory);
  git(directory, "init", "--quiet", "--initial-branch=main");
  git(directory, "config", "user.name", "Test");
  git(directory, "config", "user.email", "test@example.com");
  const write = (text: string) =>
    NodeFs.writeFileSync(NodePath.join(directory, "source.txt"), text);
  write("committed");
  git(directory, "add", ".");
  // A package made much later than its source still has to be the same commit.
  const date = "2026-01-02T03:04:05+00:00";
  NodeChildProcess.execFileSync(
    "git",
    ["commit", "--quiet", "--message=Start", `--date=${date}`],
    { cwd: directory, env: { ...process.env, GIT_COMMITTER_DATE: date } },
  );
  write("staged");
  git(directory, "add", ".");
  write("unstaged");
  // A person's own ignore rules say nothing about what a package holds.
  NodeFs.writeFileSync(NodePath.join(directory, ".git/info/exclude"), "*\n");
  return directory;
};

/** Everything about a repository that a person working in it sees. */
const workplace = (directory: string) => [
  git(directory, "symbolic-ref", "HEAD"),
  git(directory, "rev-parse", "main"),
  git(directory, "diff"),
  git(directory, "diff", "--cached"),
  git(directory, "status", "--porcelain"),
];

/** The commit that a repository's packages are made from. */
const revision = (directory: string) => git(directory, "rev-parse", "main").trim();

beforeAll(async () => {
  // A Git hook names its own repository here, which would win over the ones made below.
  for (const name of git(".", "rev-parse", "--local-env-vars").trim().split("\n")) {
    delete process.env[name];
  }
  base = NodeFs.realpathSync(
    NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "mori-package-")),
  );
  env = machine();
  packaged = NodePath.join(base, "package");
  Package.build(packaged);
  const source = repository("source");
  pinned = Package.commit(packaged, source, revision(source));

  app = NodePath.join(base, "app");
  NodeFs.cpSync(fixture, app, { recursive: true });
  const path = NodePath.join(app, "package.json");
  const named = NodeFs.readFileSync(path, "utf8");
  const placeholder = "github:peter-gy/mori#<commit>";
  expect(named).toContain(placeholder);
  NodeFs.writeFileSync(
    path,
    named.replace(placeholder, `git+file://${source}#${pinned}`),
  );
  await install(app);
}, timeout);

afterAll(() => {
  for (const child of running) {
    end(child);
  }
  NodeFs.rmSync(base, { recursive: true, force: true });
});

/** Records that `origin` holds `commit`, as a push and a fetch do. */
const publish = (directory: string, commit: string) =>
  git(directory, "update-ref", "refs/remotes/origin/package", commit);

/** The commit at the end of a repository's `package` branch. */
const tip = (directory: string) =>
  git(directory, "rev-parse", "refs/heads/package").trim();

/** A package that differs from the built one in its README. */
const variant = (name: string) => {
  const directory = NodePath.join(base, `${name}-package`);
  NodeFs.cpSync(packaged, directory, { recursive: true });
  NodeFs.appendFileSync(NodePath.join(directory, "README.md"), `\n${name}\n`);
  return directory;
};

describe("build", () => {
  it("leaves a directory alone that holds something", () => {
    const directory = NodePath.join(base, "occupied");
    NodeFs.mkdirSync(NodePath.join(directory, "core"), { recursive: true });
    const kept = ["LICENSE", "core/notes.txt"];
    for (const file of kept) {
      NodeFs.writeFileSync(NodePath.join(directory, file), "mine");
    }

    expect(() => Package.build(directory)).toThrow("is not empty");
    expect(files(directory)).toEqual(new Set(["core", ...kept]));
    expect(kept.map((file) => read(directory, file))).toEqual(["mine", "mine"]);
  });
});

describe("commit", () => {
  it("answers the same commit for the package of the same sources", () => {
    const target = repository("same");
    const again = NodePath.join(base, "again");
    Package.build(again);

    const first = Package.commit(packaged, target, revision(target));
    expect(Package.commit(again, target, revision(target))).toBe(first);
    expect(git(target, "log", "--format=%cI%n%B", "package").trim()).toBe(
      `${git(target, "log", "--format=%cI", "main").trim()}\nPackage mori at ${revision(target).slice(0, 12)}\n\nSource: ${revision(target)}`,
    );
  });

  it("adds a commit to the published ones and leaves the checkout alone", () => {
    const target = repository("changed");
    const before = workplace(target);
    const first = Package.commit(packaged, target, revision(target));
    publish(target, first);
    const changed = variant("changed");
    NodeFs.rmSync(NodePath.join(changed, "LICENSE"));

    const second = Package.commit(changed, target, revision(target));
    expect(git(target, "rev-parse", "package", "package^").split("\n")).toEqual([
      second,
      first,
      "",
    ]);
    expect(git(target, "diff", "--name-status", first, second)).toBe(
      "D\tLICENSE\nM\tREADME.md\n",
    );
    expect(workplace(target)).toEqual(before);
  });

  it("follows what was published, and leaves out what never was", () => {
    const target = repository("published");
    const first = Package.commit(packaged, target, revision(target));
    publish(target, first);
    const unpublished = Package.commit(
      variant("unpublished"),
      target,
      revision(target),
    );
    const next = variant("next");

    // Moving the branch would drop the unpublished commit.
    expect(() => Package.commit(next, target, revision(target))).toThrow(
      "origin lacks",
    );
    expect(tip(target)).toBe(unpublished);

    git(target, "branch", "--move", "package", "set-aside");
    const second = Package.commit(next, target, revision(target));
    expect(git(target, "rev-parse", `${second}^`).trim()).toBe(first);
    expect(tip(target)).toBe(second);
  });

  it("answers the published commit while the files stay the same", () => {
    const target = repository("unchanged");
    const first = Package.commit(packaged, target, revision(target));
    publish(target, first);
    git(target, "commit", "--quiet", "--message=Next");
    git(target, "branch", "--delete", "--force", "package");

    expect(Package.commit(packaged, target, revision(target))).toBe(first);
    expect(tip(target)).toBe(first);
  });

  it("leaves a branch alone that holds other work", () => {
    const target = repository("unrelated");
    git(target, "branch", "package");

    expect(() => Package.commit(packaged, target, revision(target))).toThrow(
      "origin lacks",
    );
    expect(tip(target)).toBe(revision(target));
  });

  it("leaves a branch alone that a worktree has checked out", () => {
    const target = repository("checked-out");
    const first = Package.commit(packaged, target, revision(target));
    publish(target, first);
    const worktree = NodePath.join(base, "package-worktree");
    git(target, "worktree", "add", "--quiet", worktree, "package");

    expect(() =>
      Package.commit(variant("checked-out"), target, revision(target)),
    ).toThrow("checked out");
    expect(tip(target)).toBe(first);
    expect(git(worktree, "status", "--porcelain")).toBe("");
  });
});

describe("an application that installs the package", () => {
  it("gets the pinned commit, its own effect, and nothing else", () => {
    const lock = read(app, "pnpm-lock.yaml");
    expect(lock).toMatch(new RegExp(`mori@.*\\n.*\\bcommit: ${pinned}\\b`));

    const installed = NodeFs.readdirSync(NodePath.join(app, "node_modules/.pnpm"))
      .flatMap((entry) => /^(.[^@]*)@/.exec(entry)?.[1] ?? [])
      .map((name) => name.replace("+", "/"));
    expect(installed.sort()).toEqual([
      `@esbuild/${process.platform}-${process.arch}`,
      "@types/node",
      "effect",
      "esbuild",
      "mori",
      "typescript",
      "undici-types",
    ]);
    const mori = NodeFs.realpathSync(NodePath.join(app, "node_modules/mori"));
    expect(NodeFs.realpathSync(NodePath.join(mori, "../effect"))).toBe(
      NodeFs.realpathSync(NodePath.join(app, "node_modules/effect")),
    );
  });

  it("offers the modules that other repositories may depend on", () => {
    const manifest: { readonly exports: Readonly<Record<string, string>> } = JSON.parse(
      read(app, "node_modules/mori/package.json"),
    );
    expect(Object.keys(manifest.exports)).toEqual([
      "./clients/Client",
      "./clients/Edit",
      "./clients/Freshness",
      "./clients/Session",
      "./core/Backend",
      "./core/Document",
      "./core/Host",
      "./core/Http",
      "./core/Ids",
      "./core/Notebook",
      "./core/Protocol",
      "./core/Records",
      "./core/Runner",
      "./core/Steps",
      "./protocol/Schemas",
    ]);
    expect(manifest).toMatchObject({
      name: "mori",
      private: true,
      type: "module",
      sideEffects: false,
      peerDependencies: { effect: "^4.2.1" },
    });
    expect(manifest).not.toHaveProperty("dependencies");
    // Examples name the modules that consumers can import as consumers do.
    const example = (file: string) => read(app, "node_modules/mori/core", file);
    expect(example("Host.d.ts")).toContain('from "mori/core/Host"');
    expect(example("Trace.d.ts")).toContain('from "@mori/core/Trace"');
  });

  it("installs again from its lockfile without a network", { timeout }, async () => {
    const checkout = NodePath.join(base, "checkout");
    NodeFs.cpSync(app, checkout, {
      recursive: true,
      filter: (path) => NodePath.basename(path) !== "node_modules",
    });
    await install(checkout, "--frozen-lockfile", "--offline");

    const mori = NodePath.join(checkout, "node_modules/mori");
    expect(files(mori)).toEqual(files(packaged));
  });

  it("compiles with strict settings", { timeout }, async () => {
    await bin("tsc", "--project", "tsconfig.json");
  });

  it("compiles its client without Node's types", { timeout }, async () => {
    await bin("tsc", "--project", "tsconfig.browser.json", "--skipLibCheck", "false");
  });

  it("finds a declaration and a module behind every export", { timeout }, async () => {
    const directory = NodePath.join(app, "exports");
    NodeFs.mkdirSync(directory);
    const { exports }: { readonly exports: Readonly<Record<string, string>> } =
      JSON.parse(read(app, "node_modules/mori/package.json"));
    const names = Object.keys(exports);
    expect(names).toContain("./core/Host");
    const code = names
      .map((name, at) => `export * as m${at} from "mori${name.slice(1)}";\n`)
      .join("");
    const write = (file: string, text: string) =>
      NodeFs.writeFileSync(NodePath.join(directory, file), text);
    write("declarations.ts", code);
    write("modules.mjs", code);
    // Without `skipLibCheck` the compiler also reports an import inside a declaration
    // that leads nowhere, which is `any` to the application otherwise.
    write(
      "tsconfig.json",
      JSON.stringify({
        extends: "../tsconfig.json",
        compilerOptions: { skipLibCheck: false },
        include: ["declarations.ts"],
      }),
    );

    await bin("tsc", "--project", "exports");
    await run(app, "node", "exports/modules.mjs");
  });
});

/** What esbuild says of its bundles, by the paths of the files. */
interface Metafile {
  readonly inputs: Readonly<Record<string, { readonly bytes: number }>>;
  readonly outputs: Readonly<
    Record<
      string,
      {
        readonly bytes: number;
        readonly imports: ReadonlyArray<{ readonly path: string }>;
      }
    >
  >;
}

const chart = (...rows: ReadonlyArray<readonly [label: string, value: number]>) =>
  `<svg xmlns="http://www.w3.org/2000/svg">${rows
    .map(
      ([label, value], row) =>
        `<rect y="${row}" width="${value}" height="1"><title>${label}</title></rect>`,
    )
    .join("")}</svg>`;

const shown = (status: string, value: number) => ({
  status,
  media: { mimetype: "image/svg+xml", data: chart(["a", value]) },
  error: null,
});

/** What the application sees of its host, with whichever build of its client. */
const expected = {
  first: {
    ...shown("current", 1),
    media: { mimetype: "image/svg+xml", data: chart(["a", 1], ["b", 2]) },
  },
  edited: {
    ...shown("outdated", 1),
    media: { mimetype: "image/svg+xml", data: chart(["a", 1], ["b", 2]) },
  },
  unknownMark: { status: "current", media: null, error: 'Unknown mark "pie"' },
  badRow: {
    status: "current",
    media: null,
    error: 'Expected a number in "a three"',
  },
  repaired: shown("current", 3),
  queryAlone: { drawn: 0, shown: shown("outdated", 3) },
  // The document held 9 by the time either run drew what it was accepted with.
  snapshots: { running: shown("outdated", 4), queued: shown("outdated", 5) },
  cancelled: "cancelled",
  // The client that was away got the last chart alone, and the host's process got each.
  reconnect: {
    seen: [chart(["a", 8])],
    drawn: [chart(["a", 6]), chart(["a", 7]), chart(["a", 8])],
    shown: shown("current", 8),
  },
  operations: {
    draft: ["notebook.edit", "runtime.run", "runtime.interrupt", "runtime.cancel"],
    published: [],
  },
  refused: {
    ...Object.fromEntries(
      ["create", "delete", "save", "emit", "execute", "stop"].map((request) => [
        request,
        "501 urn:marimo:problem:unsupported-operation",
      ]),
    ),
    addCell: "403 urn:marimo:problem:forbidden",
    runPublished: "403 urn:marimo:problem:forbidden",
    wrongToken: "401 urn:marimo:problem:unauthorized",
    wrongTokenStream: "401",
  },
};

describe("the application's host and client", () => {
  it("run, fail, recover, queue, refuse and reconnect", { timeout }, async () => {
    expect(JSON.parse(await run(app, "node", "src/main.ts"))).toEqual(expected);
  });

  it("work with the client bundled for browsers", { timeout }, async () => {
    await bin(
      "esbuild",
      "src/Client.ts",
      "--bundle",
      "--minify",
      "--format=esm",
      "--platform=browser",
      "--outfile=dist/Client.js",
      "--metafile=dist/meta.json",
    );
    const { inputs, outputs }: Metafile = JSON.parse(read(app, "dist/meta.json"));
    const bundle = outputs["dist/Client.js"];
    const bundled = Object.keys(inputs).flatMap(
      (path) => /node_modules\/mori\/(\w+)\//.exec(path)?.[1] ?? [],
    );
    expect(new Set(bundled)).toEqual(new Set(["clients", "marimo", "protocol"]));
    expect(bundle?.imports).toEqual([]);
    // Most of it is `effect`. A server module or a table library would exceed this.
    expect(bundle?.bytes).toBeLessThan(1_000_000);

    const played = await run(app, "node", "src/main.ts", "../dist/Client.js");
    expect(JSON.parse(played)).toEqual(expected);
  });
});
