/**
 * Builds the C++ compiler that `@mori/cpp` runs, as one WebAssembly file in `vendor/cpp`.
 *
 * The compiler is a pinned release of FTLC with the patches in
 * `packages/@mori-cpp/compiler`. It compiles itself, so building needs no C++ toolchain:
 * the release's own binary for this machine builds the patched compiler, which then
 * builds itself for WebAssembly. Every download is checked against its SHA-256.
 *
 * The result is kept under a key of the source and the patches, so setup builds it once
 * per change. Run `bun scripts/cpp.ts --force` to build it again.
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";

const release = "0.4.23";
const commit = "7e83658721a3a8f8b9e15603f3093cfc84bf8e0a";
/** The SHA-256 of the source archive once it is unpacked from gzip. */
const source = "30b3ce35a56f4e15a59993af6fed3689d46489ee13818f6afa451dc623600986";
/** The SHA-256 of the compiler that the patches make, on every machine. */
const result = "a19c8c1c4cdb4403317220efb3b07bc43f2d800f6cf4ef24d2a6b391da4efe51";
/** The release's compiler for each machine that can build, by its SHA-256. */
const compilers = {
  "darwin-arm64": [
    "ftlc-a64-macos",
    "88cfb2dabbf52027c4efb241ab5e1bbd5c8d5e209f6cbd8a6661e43d4f5239d2",
  ],
  "linux-x64": [
    "ftlc-x64-linux",
    "d96ce0133e300e34057f94f55175a9a70082a6b1c10c94e02341930501706ed0",
  ],
  "linux-arm64": [
    "ftlc-a64-linux",
    "eaae4cc88da279d7fe7de334fa319db9f7894cb66ed5baff9ef3321a84620832",
  ],
} as const;

const root = NodePath.dirname(import.meta.dirname);
const patches = NodePath.join(root, "packages/@mori-cpp/compiler");
const vendor = NodePath.join(root, "vendor/cpp");
const target = "wasm32-wasi";
const defines = ["-DFTL_ARCH_WASM32", "-DFTL_OS_WASI"];

const digest = (bytes: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }

  return new Uint8Array(await response.arrayBuffer());
}

/** Fails unless `bytes` are the ones the script pins, and gives them back. */
function verified(name: string, bytes: Uint8Array, sha256: string): Uint8Array {
  const found = digest(bytes);

  if (found !== sha256) {
    throw new Error(`${name} has the SHA-256 ${found}, but ${sha256} is pinned`);
  }

  return bytes;
}

/** Builds the compiler in `folder`, which is empty, and gives its bytes. */
async function build(
  folder: string,
  names: ReadonlyArray<string>,
): Promise<Uint8Array> {
  const machine = `${process.platform}-${process.arch}`;
  const supported = Object.entries(compilers).find(([known]) => known === machine);

  if (supported === undefined) {
    throw new Error(
      `The C++ compiler cannot be built on ${machine}. Copy vendor/cpp from another machine.`,
    );
  }
  const [name, sha256] = supported[1];
  const repository = "https://github.com/rysana-os/ftlc";
  const [archive, compiler] = await Promise.all([
    download(`https://codeload.github.com/rysana-os/ftlc/tar.gz/${commit}`),
    download(`${repository}/releases/download/${release}/${name}`),
  ]);
  const run = (command: string, args: ReadonlyArray<string>, input?: Uint8Array) =>
    NodeChildProcess.execFileSync(command, args, {
      cwd: folder,
      // `git apply` inside this repository would skip every file as one of another folder.
      env: { ...process.env, GIT_CEILING_DIRECTORIES: NodePath.dirname(folder) },
      input,
      stdio: [input === undefined ? "ignore" : "pipe", "inherit", "inherit"],
    });

  // gzip's own bytes can differ between two downloads, the files in the archive cannot.
  const files = new Uint8Array(
    await new Response(
      new Blob([archive.slice()]).stream().pipeThrough(new DecompressionStream("gzip")),
    ).arrayBuffer(),
  );
  run("tar", ["-x", "--strip-components=1"], verified("The source", files, source));
  await NodeFs.writeFile(
    NodePath.join(folder, "bootstrap"),
    verified(name, compiler, sha256),
    { mode: 0o755 },
  );
  for (const patch of names) {
    run("git", ["apply", "--whitespace=nowarn", NodePath.join(patches, patch)]);
  }
  await NodeFs.mkdir(NodePath.join(folder, "build/gen"), { recursive: true });

  const flags = ["-std=c++23", "-O3", "-w", "-fsigned-char"];
  const includes = ["-Isrc", "-Ibuild/gen"];

  run("./bootstrap", [...flags, "src/tools/mkembed.cpp", "-o", "build/mkembed"]);
  run("build/mkembed", ["src", "build/gen", target]);
  run("./bootstrap", [
    ...flags,
    ...defines,
    ...includes,
    "src/tools/mkimage.cpp",
    "-o",
    "build/mkimage",
  ]);
  run("build/mkimage", ["build/gen/libimage.bin", "build/gen/libimage_embed.cpp"]);
  // The first compiler runs on this machine and writes WebAssembly.
  const unity = [...flags, ...defines, ...includes, "src/unity.cpp", "-o"];

  run("./bootstrap", [...unity, "build/cross"]);
  await NodeFs.writeFile(
    NodePath.join(folder, "build/cell.cpp"),
    '#include <bits/stdc++.h>\n#include <ftl/debug.h>\n#include <mori.h>\nusing namespace std;\n__mori_cell("a", "1");\nint answer = 42;\nanswer\n__mori_cell();\n',
  );
  run("build/cross", [
    "--notebook=,build/cell",
    "-o",
    "build/cell.wasm",
    "build/cell.cpp",
  ]);
  run("build/cross", [...unity, "build/compiler.wasm"]);

  return NodeFs.readFile(NodePath.join(folder, "build/compiler.wasm"));
}

/** Puts the compiler for the current patches into `vendor/cpp`, unless it is there. */
export async function prepare(force = false): Promise<void> {
  const names = (await NodeFs.readdir(patches)).filter((name) =>
    name.endsWith(".patch"),
  );

  names.sort();
  const texts = await Promise.all(
    names.map((name) => NodeFs.readFile(NodePath.join(patches, name))),
  );
  const key = digest([commit, ...texts.map(digest)].join("\n"));
  const kept = await NodeFs.readFile(NodePath.join(vendor, "key"), "utf8").catch(
    () => "",
  );

  if (!force && kept === key) {
    return;
  }
  const started = performance.now();
  const cache = NodePath.join(root, ".cache");

  await NodeFs.mkdir(cache, { recursive: true });
  const folder = await NodeFs.mkdtemp(NodePath.join(cache, "cpp-"));

  try {
    const wasm = verified("compiler.wasm", await build(folder, names), result);

    await NodeFs.mkdir(vendor, { recursive: true });
    // No key vouches for a compiler that is only partly there.
    await NodeFs.rm(NodePath.join(vendor, "key"), { force: true });
    await NodeFs.writeFile(NodePath.join(folder, "verified.wasm"), wasm);
    await NodeFs.rename(
      NodePath.join(folder, "verified.wasm"),
      NodePath.join(vendor, "compiler.wasm"),
    );
    await NodeFs.copyFile(
      NodePath.join(folder, "LICENSE"),
      NodePath.join(vendor, "LICENSE"),
    );
    // The key comes last, so a build that was interrupted starts over.
    await NodeFs.writeFile(NodePath.join(vendor, "key"), key);
    process.stdout.write(
      `Built the C++ compiler in ${((performance.now() - started) / 1000).toFixed(1)} s: ${wasm.length} bytes\n`,
    );
  } finally {
    await NodeFs.rm(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await prepare(process.argv.includes("--force"));
}
