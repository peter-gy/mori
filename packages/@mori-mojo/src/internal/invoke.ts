/**
 * Invokes `mojo build --emit object -O3 --diagnostic-format json` under a fixed host-wide
 * concurrency limit, with abort and compile-timeout termination (`SIGTERM` -> `SIGKILL`).
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFsPromises from "node:fs/promises";
import * as NodePath from "node:path";
import type * as Codegen from "../Codegen.ts";
import * as Toolchain from "../Toolchain.ts";
import type * as Worker from "./worker.ts";

/** Fixed maximum concurrent `mojo` compiler processes across all open documents in one host. */
const hostCompileConcurrency = 2;

class Semaphore {
  private active = 0;
  private readonly limit: number;
  private readonly waiters: Array<() => void> = [];

  constructor(limit: number) {
    this.limit = Math.max(1, limit);
  }

  acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;

      return Promise.resolve();
    }

    return new Promise((resolve) => {
      this.waiters.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();

    if (next !== undefined) {
      next();
    }
  }
}

const hostLimiter = new Semaphore(hostCompileConcurrency);

export interface CompileOutcome {
  readonly code: number;
  readonly stderr: string;
  readonly srcPath: string;
  readonly objPath: string;
  readonly compileMs: number;
  readonly aborted: boolean;
  readonly timedOut: boolean;
}

/** Runs `mojo build --emit object -O3` for `unit` inside `tempDir`. */
export async function compileUnit(options: {
  readonly toolchain: Toolchain.Toolchain;
  readonly artifacts: Worker.Artifacts;
  readonly workspace: string | null;
  readonly tempDir: string;
  readonly unit: Codegen.GeneratedUnit;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
}): Promise<CompileOutcome> {
  const { toolchain, artifacts, workspace, tempDir, unit, timeoutMs, signal } = options;

  await hostLimiter.acquire();
  try {
    if (signal?.aborted) {
      return {
        code: 1,
        stderr: "",
        srcPath: "",
        objPath: "",
        compileMs: 0,
        aborted: true,
        timedOut: false,
      };
    }
    const srcPath = NodePath.join(tempDir, `__mori_u_${unit.unitKey}.mojo`);
    const objPath = NodePath.join(tempDir, `__mori_u_${unit.unitKey}.o`);

    await NodeFsPromises.writeFile(srcPath, unit.source, "utf8");
    const includeArgs = ["-I", artifacts.dir];

    if (workspace !== null) {
      includeArgs.push("-I", workspace);
    }
    const args = [
      "build",
      "--emit",
      "object",
      "-O3",
      // Mojo leaves out `assert` and `debug_assert` otherwise, so a false one would pass.
      "-D",
      "ASSERT=all",
      "--diagnostic-format",
      "json",
      ...includeArgs,
      "-o",
      objPath,
      srcPath,
    ];
    const t0 = performance.now();

    return await new Promise<CompileOutcome>((resolve) => {
      const proc = NodeChildProcess.spawn(toolchain.mojo, args, {
        env: Toolchain.buildEnv(toolchain),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      let aborted = false;
      let timedOut = false;
      let killEscalation: ReturnType<typeof setTimeout> | null = null;

      const stopProc = () => {
        try {
          proc.kill("SIGTERM");
        } catch {
          // Process already exited.
        }
        killEscalation = setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch {
            // Process already exited.
          }
        }, 100);
      };

      const onAbort = () => {
        aborted = true;
        stopProc();
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        timedOut = true;
        stopProc();
      }, timeoutMs);

      const finish = (code: number, extraErr?: string) => {
        clearTimeout(timer);
        if (killEscalation !== null) {
          clearTimeout(killEscalation);
        }
        signal?.removeEventListener("abort", onAbort);
        resolve({
          code,
          stderr: extraErr ?? stderr,
          srcPath,
          objPath,
          compileMs: performance.now() - t0,
          aborted,
          timedOut,
        });
      };

      proc.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      proc.on("error", (error) => finish(1, error.message));
      proc.on("close", (code) => finish(code ?? 1));
    });
  } finally {
    hostLimiter.release();
  }
}
