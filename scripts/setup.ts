/** Vendor marimo's host protocol and client from one pinned GitHub revision. @module */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Marimo from "./marimo.ts";

// CI reuses the committed lockfile instead of resolving dependencies again.
const checks = process.argv.includes("--checks");
if (!/^[a-f0-9]{40}$/.test(Marimo.revision)) {
  throw new Error("Set package.json marimo.revision to a full GitHub commit SHA.");
}
const env = { ...process.env };
// This subprocess selects a different workspace's package-manager pin.
delete env.VP_TOOL_RECURSION;
function run(command: string, args: Array<string>, cwd = Marimo.checkout): void {
  NodeChildProcess.execFileSync(command, args, { cwd, stdio: "inherit", env });
}
function git(...args: Array<string>): string {
  return NodeChildProcess.execFileSync("git", args, {
    cwd: Marimo.checkout,
    encoding: "utf8",
    env,
  }).trim();
}
if (!Marimo.local) {
  await NodeFs.mkdir(Marimo.checkout, { recursive: true });
  try {
    await NodeFs.access(NodePath.join(Marimo.checkout, ".git"));
  } catch {
    run("git", ["init", "--quiet"]);
    run("git", ["remote", "add", "origin", Marimo.repository]);
  }
  if (git("remote", "get-url", "origin") !== Marimo.repository) {
    throw new Error(
      `Unexpected repository at ${Marimo.checkout}. Remove that cache directory and retry.`,
    );
  }
  let current = "";
  try {
    current = git("rev-parse", "--verify", "HEAD");
  } catch {
    // A newly initialized checkout has no HEAD yet.
  }
  if (current !== Marimo.revision) {
    run("git", ["fetch", "--depth=1", "origin", Marimo.revision]);
    run("git", ["checkout", "--detach", "FETCH_HEAD"]);
  }
  if (
    git("rev-parse", "HEAD") !== Marimo.revision ||
    git("status", "--porcelain", "--untracked-files=no")
  ) {
    throw new Error(
      `Expected an unmodified checkout of ${Marimo.revision} at ${Marimo.checkout}.`,
    );
  }
}
const revision = git("rev-parse", "HEAD");
if (Marimo.local && revision !== Marimo.revision) {
  process.stderr.write(
    `MARIMO_CHECKOUT uses ${revision}. The workspace pins ${Marimo.revision}.\n`,
  );
}
process.stdout.write(
  `Preparing marimo from ${Marimo.local ? Marimo.checkout : `${Marimo.repository}@${revision}`}\n`,
);

// Use upstream's package manager and lockfile for its own workspace, limited to
// the packages mori vendors so the frontend's dependencies stay uninstalled.
const upstream: unknown = JSON.parse(
  await NodeFs.readFile(NodePath.join(Marimo.checkout, "package.json"), "utf8"),
);
if (
  typeof upstream !== "object" ||
  upstream === null ||
  !("packageManager" in upstream) ||
  typeof upstream.packageManager !== "string"
) {
  throw new Error("Expected a packageManager string in the upstream manifest");
}
if (!/^pnpm@\d+\.\d+\.\d+$/.test(upstream.packageManager)) {
  throw new Error(`Unsupported upstream package manager: ${upstream.packageManager}`);
}
const packages = ["host-protocol", "client"] as const;
run("bun", [
  "x",
  "--trust",
  "--package",
  upstream.packageManager,
  "pnpm",
  "install",
  "--frozen-lockfile",
  "--ignore-scripts",
  ...packages.flatMap((name) => ["--filter", `./packages/${name}`]),
]);
for (const name of packages) {
  run("bun", ["run", "build"], NodePath.join(Marimo.checkout, "packages", name));
}

for (const name of packages) {
  const source = NodePath.join(Marimo.checkout, "packages", name);
  const destination = NodePath.join(Marimo.root, "vendor", name);
  const manifest: unknown = JSON.parse(
    await NodeFs.readFile(NodePath.join(source, "package.json"), "utf8"),
  );
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("version" in manifest) ||
    typeof manifest.version !== "string"
  ) {
    throw new Error("Expected a version string in " + source + "/package.json");
  }
  if ("scripts" in manifest) {
    delete manifest.scripts;
  }
  if ("devDependencies" in manifest) {
    delete manifest.devDependencies;
  }
  manifest.version = `${manifest.version}-mori.${revision}`;
  await NodeFs.rm(destination, { recursive: true, force: true });
  await NodeFs.mkdir(destination, { recursive: true });
  await NodeFs.cp(NodePath.join(source, "dist"), NodePath.join(destination, "dist"), {
    recursive: true,
  });
  await NodeFs.writeFile(
    NodePath.join(destination, "package.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  for (const file of ["README.md", "LICENSE"]) {
    const path = NodePath.join(source, file);
    await NodeFs.copyFile(
      await NodeFs.access(path).then(
        () => path,
        () => NodePath.join(Marimo.checkout, file),
      ),
      NodePath.join(destination, file),
    );
  }
}
run(
  "bun",
  ["install", ...(checks ? ["--frozen-lockfile"] : Marimo.local ? ["--force"] : [])],
  Marimo.root,
);
process.stdout.write(`Prepared marimo ${revision}\n`);

// `bun install` runs the pinned @orangeopensource/hurl package's install script, which
// downloads Hurl and checks its checksum. The Hurl host and %%hurl cells need it.
const hurl = NodePath.join(
  Marimo.root,
  "packages/@mori-hurl/node_modules/@orangeopensource/hurl/dist/bin/hurl",
);
try {
  const version = NodeChildProcess.execFileSync(hurl, ["--version"], {
    encoding: "utf8",
  });
  process.stdout.write(`Prepared ${version.split(" (")[0] ?? "hurl"}\n`);
} catch {
  const message =
    "Hurl did not install, so the Hurl host and %%hurl cells are off. Allow the install script of @orangeopensource/hurl, or install Hurl 8.1 from https://hurl.dev/docs/installation.html.";
  if (checks) {
    throw new Error(message);
  }
  process.stderr.write(message + "\n");
}
