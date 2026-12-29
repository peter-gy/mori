/**
 * Locates a Mojo toolchain, verifies its version and runtime libraries, and
 * ensures the C compiler that `mojo build` needs to link the worker is present.
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Engine from "@mori/core/Engine";
import { Effect, Schema } from "effect";

/** Lowest Mojo release supported by `@mori/mojo`. */
export const minimumVersion = "1.3.0";

/** Shown when Mojo is missing. */
export const installHint =
  "Install Mojo 1.3.0 or newer (for example with `uv pip install mojo`) and ensure `mojo` and a system C compiler (`cc`) are on PATH.";

const ccHint =
  process.platform === "darwin"
    ? "Install Xcode Command Line Tools (`xcode-select --install`) so `cc` is on PATH."
    : "Install `gcc` or `clang` so `cc` is on PATH.";

/** Resolved paths, version, and cache directory of one installed Mojo toolchain. */
export interface Toolchain {
  /** Native `mojo` compiler binary invoked directly without Python wrapper overhead. */
  readonly mojo: string;
  /** Root directory containing `bin/mojo` and `lib/`. */
  readonly modularRoot: string;
  /** Full path to `libLLVM.dylib` or `libLLVM.so`. */
  readonly llvmLib: string;
  /** Full path to `libKGENCompilerRTShared.dylib` or `libKGENCompilerRTShared.so`. */
  readonly compilerRtLib: string;
  /** Full path to `libAsyncRTRuntimeGlobals.so`, or null when absent. */
  readonly runtimeGlobalsLib: string | null;
  /** Directory of the Python environment adjacent to `mojo`, or null. */
  readonly pythonBinDir: string | null;
  /** Raw version string reported by `mojo --version` (for example `1.3.0 (421b1046)`). */
  readonly version: { readonly raw: string };
  /** Version-keyed cache directory for compiled worker and runtime artifacts. */
  readonly cacheDir: string;
}

/** Raised when Mojo, its runtime libraries, or `cc` cannot be resolved. */
export class ToolchainError extends Schema.TaggedError<ToolchainError>()(
  "@mori/mojo/ToolchainError",
  { message: Schema.String },
) {}

const isFile = (filePath: string, executable = false): boolean => {
  try {
    if (executable) {
      NodeFs.accessSync(filePath, NodeFs.constants.X_OK);
    }
    return NodeFs.statSync(filePath).isFile();
  } catch {
    return false;
  }
};

const findOnPath = (program: string, env: NodeJS.ProcessEnv): string | undefined =>
  program.includes(NodePath.sep)
    ? isFile(program, true)
      ? program
      : undefined
    : (env.PATH ?? "")
        .split(NodePath.delimiter)
        .filter(Boolean)
        .map((dir) => NodePath.join(dir, program))
        .find((p) => isFile(p, true));

const findLauncher = (env: NodeJS.ProcessEnv): string | undefined =>
  [env.MODULAR_MOJO_MAX_DRIVER_PATH, env.MOJO_BIN].find(
    (p): p is string => Boolean(p) && isFile(p ?? "", true),
  ) ?? findOnPath("mojo", env);

const findCc = (env: NodeJS.ProcessEnv): string | undefined =>
  findOnPath(env.MODULAR_MOJO_MAX_LINKER_DRIVER || "cc", env);

/** Finds `mojo` when both Mojo and the C compiler `mojo build` needs are available. */
export function find(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const mojo = findLauncher(env);
  return mojo && findCc(env) ? mojo : undefined;
}

/** Whether only the C compiler is missing. */
const lacksCc = () => findLauncher(process.env) !== undefined && !findCc(process.env);

/** Requirement declaration for `Cells.Spec.requires`, which names the program that is missing. */
export const requirement: Engine.Requirement = {
  get program() {
    return lacksCc() ? "cc" : "mojo";
  },
  find: () => find(),
  get hint() {
    return lacksCc() ? ccHint : installHint;
  },
};

/** Builds the environment for invoking `mojo` and running the Mojo worker. */
export function buildEnv(
  toolchain: Toolchain,
  extraImports: ReadonlyArray<string> = [],
): NodeJS.ProcessEnv {
  const importPath = NodePath.join(toolchain.modularRoot, "lib", "mojo");
  const out: NodeJS.ProcessEnv = {
    ...process.env,
    MODULAR_MAX_PACKAGE_ROOT: toolchain.modularRoot,
    MODULAR_MOJO_MAX_PACKAGE_ROOT: toolchain.modularRoot,
    MODULAR_MOJO_MAX_DRIVER_PATH: toolchain.mojo,
    MODULAR_MOJO_MAX_IMPORT_PATH: [...extraImports, importPath]
      .filter(Boolean)
      .join(","),
  };
  if (toolchain.pythonBinDir && !out.MOJO_PYTHON && !out.MOJO_PYTHON_LIBRARY) {
    out.PATH = out.PATH
      ? `${toolchain.pythonBinDir}${NodePath.delimiter}${out.PATH}`
      : toolchain.pythonBinDir;
  }
  return out;
}

const findWheelRoot = (launcher: string): string | undefined => {
  const libRoot = NodePath.join(NodePath.dirname(NodePath.dirname(launcher)), "lib");
  try {
    return NodeFs.readdirSync(libRoot)
      .filter((e) => e.startsWith("python"))
      .map((e) => NodePath.join(libRoot, e, "site-packages", "modular"))
      .find((root) => isFile(NodePath.join(root, "bin", "mojo"), true));
  } catch {
    return undefined;
  }
};

const probeVersion = (mojo: string, env: NodeJS.ProcessEnv) =>
  Effect.tryPromise({
    try: () =>
      new Promise<string>((ok, fail) => {
        NodeChildProcess.execFile(mojo, ["--version"], { env }, (err, stdout, stderr) =>
          err ? fail(new Error(stderr.trim() || err.message)) : ok(stdout),
        );
      }),
    catch: (cause) =>
      new ToolchainError({
        message: `Failed to run \`${mojo} --version\`: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });

/** Resolves and validates the installed Mojo toolchain and system C compiler. */
export const resolve = Effect.fn("MojoToolchain.resolve")(function* (
  env: NodeJS.ProcessEnv = process.env,
): Effect.fn.Return<Toolchain, ToolchainError> {
  const launcher = findLauncher(env);
  if (!launcher) {
    return yield* new ToolchainError({
      message: `Mojo was not found on PATH. ${installHint}`,
    });
  }
  if (!findCc(env)) {
    return yield* new ToolchainError({
      message: `Found Mojo at ${launcher}, but no C compiler (\`cc\`) was found on PATH for linking. ${ccHint}`,
    });
  }

  let resolved = launcher;
  try {
    resolved = NodeFs.realpathSync(launcher);
  } catch {
    // Keep launcher path when realpath fails.
  }

  const binDir = NodePath.dirname(launcher);
  const realRoot = NodePath.dirname(NodePath.dirname(resolved));
  const linkRoot = NodePath.dirname(binDir);
  const hasStd = (root: string) =>
    isFile(NodePath.join(root, "lib", "mojo", "std.mojoc"));
  const wheelRoot =
    !hasStd(realRoot) && !hasStd(linkRoot) ? findWheelRoot(launcher) : undefined;
  const modularRoot = hasStd(realRoot)
    ? realRoot
    : hasStd(linkRoot)
      ? linkRoot
      : (wheelRoot ?? realRoot);
  const mojo = wheelRoot ? NodePath.join(wheelRoot, "bin", "mojo") : resolved;
  const pythonBinDir =
    wheelRoot || isFile(NodePath.join(binDir, "python3"), true) ? binDir : null;

  const ext = process.platform === "darwin" ? ".dylib" : ".so";
  const libDir = NodePath.join(modularRoot, "lib");
  const llvmLib = NodePath.join(libDir, `libLLVM${ext}`);
  const compilerRtLib = NodePath.join(libDir, `libKGENCompilerRTShared${ext}`);
  const rtGlobals = NodePath.join(libDir, "libAsyncRTRuntimeGlobals.so");
  const missing = [
    ...(!hasStd(modularRoot) ? ["lib/mojo/std.mojoc"] : []),
    ...(!isFile(llvmLib) ? [`lib/libLLVM${ext}`] : []),
    ...(!isFile(compilerRtLib) ? [`lib/libKGENCompilerRTShared${ext}`] : []),
  ];
  if (missing.length > 0) {
    return yield* new ToolchainError({
      message: `Found Mojo at ${mojo}, but required runtime files (${missing.join(", ")}) are missing. Reinstall the mojo package.`,
    });
  }

  const out = yield* probeVersion(mojo, {
    ...env,
    MODULAR_MAX_PACKAGE_ROOT: modularRoot,
    MODULAR_MOJO_MAX_PACKAGE_ROOT: modularRoot,
    MODULAR_MOJO_MAX_DRIVER_PATH: mojo,
    MODULAR_MOJO_MAX_IMPORT_PATH: NodePath.join(libDir, "mojo"),
  });
  const match = /\bMojo\s+(\d+)\.(\d+)\.(\d+)(?:\s*\(([^)]+)\))?/i.exec(out);
  if (!match) {
    return yield* new ToolchainError({
      message: `Could not read a Mojo version from \`${mojo} --version\` output: ${out.trim()}`,
    });
  }
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const raw = match[4]?.trim()
    ? `${major}.${minor}.${patch} (${match[4].trim()})`
    : `${major}.${minor}.${patch}`;
  if (major < 1 || (major === 1 && minor < 3)) {
    return yield* new ToolchainError({
      message: `Found Mojo ${raw}, but mori requires Mojo ${minimumVersion} or newer. Upgrade Mojo and restart mori.`,
    });
  }

  const cacheBase =
    env.XDG_CACHE_HOME ||
    NodePath.join(
      NodeOs.homedir(),
      ...(process.platform === "darwin" ? ["Library", "Caches"] : [".cache"]),
    );
  const tag = raw.replaceAll(/[^A-Za-z0-9._-]+/g, "-").replaceAll(/^-|-$/g, "");
  return {
    mojo,
    modularRoot,
    llvmLib,
    compilerRtLib,
    runtimeGlobalsLib: isFile(rtGlobals) ? rtGlobals : null,
    pythonBinDir,
    version: { raw },
    cacheDir: NodePath.join(
      cacheBase,
      "mori",
      "mojo",
      `${tag}-${process.platform}-${process.arch}`,
    ),
  };
});
