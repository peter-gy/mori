import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import * as Toolchain from "../src/Toolchain.ts";

const EXT = process.platform === "darwin" ? ".dylib" : ".so";

const withTempDir = <A, E>(fn: (dir: string) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "mori-mojo-tc-")),
    ),
    fn,
    (dir) => Effect.sync(() => NodeFs.rmSync(dir, { recursive: true, force: true })),
  );

const writeFile = (filePath: string, data: string, executable = false) => {
  NodeFs.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFs.writeFileSync(filePath, data);
  if (executable) {
    NodeFs.chmodSync(filePath, 0o755);
  }
};

const makeSdk = (
  root: string,
  options: {
    readonly versionScript?: string;
    readonly includeRtGlobals?: boolean;
    readonly includeStd?: boolean;
    readonly includeLlvm?: boolean;
    readonly includeCompilerRt?: boolean;
  } = {},
) => {
  writeFile(
    NodePath.join(root, "bin", "mojo"),
    options.versionScript ?? "#!/bin/sh\necho 'Mojo 1.3.0 (421b1046)'\n",
    true,
  );
  if (options.includeStd ?? true) {
    writeFile(NodePath.join(root, "lib", "mojo", "std.mojoc"), "stub");
  }
  if (options.includeLlvm ?? true) {
    writeFile(NodePath.join(root, "lib", `libLLVM${EXT}`), "stub");
  }
  if (options.includeCompilerRt ?? true) {
    writeFile(NodePath.join(root, "lib", `libKGENCompilerRTShared${EXT}`), "stub");
  }
  if (options.includeRtGlobals ?? true) {
    writeFile(NodePath.join(root, "lib", "libAsyncRTRuntimeGlobals.so"), "stub");
  }
};

describe("Mojo Toolchain", () => {
  it("builds compiler and worker environment variables", () => {
    const tc: Toolchain.Toolchain = {
      mojo: "/sdk/bin/mojo",
      modularRoot: "/sdk",
      llvmLib: `/sdk/lib/libLLVM${EXT}`,
      compilerRtLib: `/sdk/lib/libKGENCompilerRTShared${EXT}`,
      runtimeGlobalsLib: "/sdk/lib/libAsyncRTRuntimeGlobals.so",
      pythonBinDir: "/venv/bin",
      version: { raw: "1.3.0 (421b1046)" },
      cacheDir: "/cache/mojo",
    };
    const env = Toolchain.buildEnv(tc, ["/extra/imports"]);
    expect(env.MODULAR_MAX_PACKAGE_ROOT).toBe("/sdk");
    expect(env.MODULAR_MOJO_MAX_PACKAGE_ROOT).toBe("/sdk");
    expect(env.MODULAR_MOJO_MAX_DRIVER_PATH).toBe("/sdk/bin/mojo");
    expect(env.MODULAR_MOJO_MAX_IMPORT_PATH).toBe("/extra/imports,/sdk/lib/mojo");
    if (!process.env.MOJO_PYTHON && !process.env.MOJO_PYTHON_LIBRARY) {
      expect(env.PATH?.startsWith("/venv/bin")).toBe(true);
    }
  });

  it.effect("resolves native conda/pixi and PyPI wheel layouts from real files", () =>
    withTempDir((dir) =>
      Effect.gen(function* () {
        const sysBin = NodePath.join(dir, "sysbin");
        writeFile(NodePath.join(sysBin, "cc"), "#!/bin/sh\n", true);

        const sdk = NodePath.join(dir, "conda");
        makeSdk(sdk, { includeRtGlobals: true });
        writeFile(NodePath.join(sdk, "bin", "python3"), "#!/bin/sh\n", true);

        const env = {
          PATH: `${NodePath.join(sdk, "bin")}${NodePath.delimiter}${sysBin}`,
          XDG_CACHE_HOME: NodePath.join(dir, "xdg"),
        };
        expect(Toolchain.find(env)).toBe(NodePath.join(sdk, "bin", "mojo"));

        const resolved = yield* Toolchain.resolve(env);
        const realSdk = NodeFs.realpathSync(sdk);
        expect(resolved.mojo).toBe(NodePath.join(realSdk, "bin", "mojo"));
        expect(resolved.modularRoot).toBe(realSdk);
        expect(resolved.llvmLib).toBe(NodePath.join(realSdk, "lib", `libLLVM${EXT}`));
        expect(resolved.compilerRtLib).toBe(
          NodePath.join(realSdk, "lib", `libKGENCompilerRTShared${EXT}`),
        );
        expect(resolved.runtimeGlobalsLib).toBe(
          NodePath.join(realSdk, "lib", "libAsyncRTRuntimeGlobals.so"),
        );
        expect(resolved.pythonBinDir).toBe(NodePath.join(sdk, "bin"));
        expect(resolved.version.raw).toBe("1.3.0 (421b1046)");
        expect(resolved.cacheDir).toBe(
          NodePath.join(
            dir,
            "xdg",
            "mori",
            "mojo",
            `1.3.0-421b1046-${process.platform}-${process.arch}`,
          ),
        );

        const venv = NodePath.join(dir, "venv");
        writeFile(NodePath.join(venv, "bin", "mojo"), "#!/bin/sh\nexit 1\n", true);
        const wheelSdk = NodePath.join(
          venv,
          "lib",
          "python3.13",
          "site-packages",
          "modular",
        );
        makeSdk(wheelSdk, {
          versionScript: "#!/bin/sh\necho 'Mojo 1.4.0'\n",
          includeRtGlobals: false,
        });

        const wheelTc = yield* Toolchain.resolve({
          PATH: `${NodePath.join(venv, "bin")}${NodePath.delimiter}${sysBin}`,
        });
        expect(wheelTc.mojo).toBe(NodePath.join(wheelSdk, "bin", "mojo"));
        expect(wheelTc.modularRoot).toBe(wheelSdk);
        expect(wheelTc.pythonBinDir).toBe(NodePath.join(venv, "bin"));
        expect(wheelTc.runtimeGlobalsLib).toBeNull();
        expect(wheelTc.version.raw).toBe("1.4.0");
      }),
    ),
  );

  it.effect("names the program that is missing, Mojo or the C compiler", () =>
    withTempDir((dir) =>
      Effect.sync(() => {
        const sdk = NodePath.join(dir, "sdk");

        makeSdk(sdk);
        vi.stubEnv("MODULAR_MOJO_MAX_DRIVER_PATH", undefined);
        vi.stubEnv("MODULAR_MOJO_MAX_LINKER_DRIVER", undefined);
        vi.stubEnv("MOJO_BIN", undefined);
        vi.stubEnv("PATH", "");
        const { requirement } = Toolchain;

        expect(requirement.find()).toBeUndefined();
        expect(requirement.program).toBe("mojo");
        expect(requirement.hint).toContain("Install Mojo");

        vi.stubEnv("PATH", NodePath.join(sdk, "bin"));
        expect(requirement.find()).toBeUndefined();
        expect(requirement.program).toBe("cc");
        expect(requirement.hint).not.toContain("Mojo");
      }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs()))),
    ),
  );

  it.effect(
    "reports actionable errors for missing mojo, missing cc, missing libs, probe failure, and older versions",
    () =>
      withTempDir((dir) =>
        Effect.gen(function* () {
          expect(Toolchain.find({ PATH: "" })).toBeUndefined();
          const missingMojo = yield* Toolchain.resolve({ PATH: "" }).pipe(Effect.flip);
          expect(missingMojo.message).toContain("Mojo was not found");
          expect(missingMojo.message).toContain("1.3.0");

          const sdk = NodePath.join(dir, "sdk");
          makeSdk(sdk);
          const mojoOnlyEnv = { PATH: NodePath.join(sdk, "bin") };
          expect(Toolchain.find(mojoOnlyEnv)).toBeUndefined();

          const missingCc = yield* Toolchain.resolve(mojoOnlyEnv).pipe(Effect.flip);
          expect(missingCc.message).toContain("no C compiler");

          const sysBin = NodePath.join(dir, "sysbin");
          writeFile(NodePath.join(sysBin, "cc"), "#!/bin/sh\n", true);

          const broken = NodePath.join(dir, "broken");
          makeSdk(broken, { includeStd: false, includeLlvm: false });
          const incomplete = yield* Toolchain.resolve({
            PATH: `${NodePath.join(broken, "bin")}${NodePath.delimiter}${sysBin}`,
          }).pipe(Effect.flip);
          expect(incomplete.message).toContain("std.mojoc");
          expect(incomplete.message).toContain("libLLVM");

          const failing = NodePath.join(dir, "failing");
          makeSdk(failing, { versionScript: "#!/bin/sh\necho boom >&2\nexit 1\n" });
          const probeErr = yield* Toolchain.resolve({
            MOJO_BIN: NodePath.join(failing, "bin", "mojo"),
            MODULAR_MOJO_MAX_LINKER_DRIVER: NodePath.join(sysBin, "cc"),
            PATH: "",
          }).pipe(Effect.flip);
          expect(probeErr.message).toContain("boom");

          const badOut = NodePath.join(dir, "badout");
          makeSdk(badOut, { versionScript: "#!/bin/sh\necho garbage\n" });
          const unparseable = yield* Toolchain.resolve({
            MOJO_BIN: NodePath.join(badOut, "bin", "mojo"),
            MODULAR_MOJO_MAX_LINKER_DRIVER: NodePath.join(sysBin, "cc"),
            PATH: "",
          }).pipe(Effect.flip);
          expect(unparseable.message).toContain("Could not read a Mojo version");

          const old = NodePath.join(dir, "old");
          makeSdk(old, { versionScript: "#!/bin/sh\necho 'Mojo 1.2.9 (deadbeef)'\n" });
          const tooOld = yield* Toolchain.resolve({
            MOJO_BIN: NodePath.join(old, "bin", "mojo"),
            MODULAR_MOJO_MAX_LINKER_DRIVER: NodePath.join(sysBin, "cc"),
            PATH: "",
          }).pipe(Effect.flip);
          expect(tooOld.message).toContain("1.2.9 (deadbeef)");
          expect(tooOld.message).toContain("1.3.0");
        }),
      ),
  );
});
