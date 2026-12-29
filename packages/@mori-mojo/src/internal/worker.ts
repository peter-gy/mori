/**
 * Builds and supervises the persistent Mojo ORC JIT worker process.
 *
 * Each runtime spawns one worker in its own process group (`detached: true`) with
 * descriptors 0/1/2 reserved for user Mojo I/O and descriptors 3/4 reserved for framed
 * binary control messages. Loaded object files stay resident for the lifetime of the
 * worker, so reverted edits hit already-loaded symbols and copied static strings or
 * function pointers never dangle.
 *
 * When this process is killed, the system closes descriptor 4. A thread of the worker
 * waits for that and kills the process group, also while a cell runs, so nothing may be
 * written to that descriptor here.
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeFsPromises from "node:fs/promises";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import * as NodeUrl from "node:url";
import * as Console from "@mori/core/Console";
import { Predicate } from "effect";
import * as Toolchain from "../Toolchain.ts";
import * as Protocol from "./protocol.ts";

/** Grace period after `SIGINT` before `SIGKILL` and runtime reset, in milliseconds. */
const defaultGraceMs = 300;

/**
 * What a program that ended wrote last: the message of `abort` or of a failed assertion,
 * which Mojo prints after a place in the generated code, or else its last line.
 */
function lastWords(written: string): string {
  const [message] = written
    .split(/^(?:ABORT|At): .*?:\d+:\d+: /m)
    .slice(1)
    .slice(-1);

  return (message ?? written.trimEnd().split("\n").at(-1) ?? "").trim();
}

/** How long trailing stderr has to drain after an unexpected exit, in milliseconds. */
const drainageMs = 150;

const mojoDir = NodeUrl.fileURLToPath(new URL("../../mojo", import.meta.url));
const runtimePkgDir = NodePath.join(mojoDir, "mori_rt");
const workerSourcePath = NodePath.join(mojoDir, "worker.mojo");

/** Cached precompiled runtime package and worker executable for one Mojo version. */
export interface Artifacts {
  readonly dir: string;
  readonly runtimeMojoc: string;
  readonly workerBin: string;
}

/** Callbacks reported by a live worker to its session. */
export interface Handlers {
  readonly console: Console.Report;
  readonly reset: (reason: string) => void;
  readonly exit: (reason: string) => void;
  readonly retireOutput?: ((stream: Console.Stream, text: string) => void) | undefined;
}

/** Outcome of one cell execution inside the worker. */
type RunOutcome =
  | {
      readonly status: "succeeded";
      readonly runMs: number;
      readonly slots: ReadonlyArray<Protocol.SlotMeta>;
      readonly resultKind: number;
      readonly resultBytes: Uint8Array;
    }
  | {
      readonly status: "failed";
      readonly runMs: number;
      readonly message: string;
    }
  | { readonly status: "cancelled" };

/** Handle to one live Mojo worker process. */
export interface Worker {
  readonly pid: number;
  readonly initMs: number;
  readonly artifacts: Artifacts;
  readonly isAlive: () => boolean;
  readonly loadObject: (
    unitKey: string,
    objPath: string,
  ) => Promise<{ readonly loadMs: number }>;
  readonly runCell: (request: {
    readonly executionId: string;
    readonly symbol: string;
    readonly retireSlots: ReadonlyArray<number>;
  }) => Promise<RunOutcome>;
  readonly forgetSlots: (slots: ReadonlyArray<number>) => Promise<void>;
  readonly setInput: (slot: number, data: Uint8Array) => Promise<void>;
  readonly stats: () => Promise<{
    readonly pid: number;
    readonly loadedUnits: number;
    readonly liveSlots: number;
  }>;
  readonly interrupt: (graceMs?: number) => void;
  readonly stop: () => Promise<void>;
}

const isWritable = (s: unknown): s is NodeStream.Writable =>
  Predicate.hasProperty(s, "write") && Predicate.hasProperty(s, "end");

const isReadable = (s: unknown): s is NodeStream.Readable =>
  Predicate.hasProperty(s, "on") && Predicate.hasProperty(s, "destroy");

function sourceFingerprint(): string {
  const hash = NodeCrypto.createHash("sha256");

  hash.update(NodeFs.readFileSync(NodePath.join(runtimePkgDir, "__init__.mojo")));
  hash.update(NodeFs.readFileSync(workerSourcePath));

  return hash.digest("hex").slice(0, 16);
}

function runSubprocess(
  bin: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly code: number; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(bin, [...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

const pendingBuilds = new Map<string, Promise<Artifacts>>();

/**
 * Compiles `mori_rt.mojoc` and `mori-mojo-worker` once per `(toolchain.cacheDir, sourceHash)`.
 *
 * Uses temporary sibling paths plus atomic rename so concurrent processes never observe a
 * partially written artifact.
 */
export function prepareArtifacts(toolchain: Toolchain.Toolchain): Promise<Artifacts> {
  const fp = sourceFingerprint();
  const dir = NodePath.join(toolchain.cacheDir, fp);
  const runtimeMojoc = NodePath.join(dir, "mori_rt.mojoc");
  const workerBin = NodePath.join(dir, "mori-mojo-worker");

  if (NodeFs.existsSync(runtimeMojoc) && NodeFs.existsSync(workerBin)) {
    return Promise.resolve({ dir, runtimeMojoc, workerBin });
  }
  const existing = pendingBuilds.get(dir);

  if (existing !== undefined) {
    return existing;
  }

  const env = Toolchain.buildEnv(toolchain);
  const build = (async (): Promise<Artifacts> => {
    try {
      await NodeFsPromises.mkdir(dir, { recursive: true });
      const nonce = NodeCrypto.randomUUID().slice(0, 8);

      if (!NodeFs.existsSync(runtimeMojoc)) {
        // `mojo precompile` derives the package's import name from the output filename stem,
        // so stage inside a temp directory under the final name `mori_rt.mojoc`.
        const stageDir = NodePath.join(dir, `.stage-${nonce}`);
        const tmpMojoc = NodePath.join(stageDir, "mori_rt.mojoc");

        await NodeFsPromises.mkdir(stageDir, { recursive: true });
        try {
          const pre = await runSubprocess(
            toolchain.mojo,
            ["precompile", runtimePkgDir, "-o", tmpMojoc],
            env,
          );

          if (pre.code !== 0) {
            throw new Error(
              `Failed to precompile Mojo runtime package with Mojo ${toolchain.version.raw} (mori is tested with Mojo ${Toolchain.minimumVersion}): ${pre.stderr.trim()}`,
            );
          }
          await NodeFsPromises.rename(tmpMojoc, runtimeMojoc);
        } finally {
          await NodeFsPromises.rm(stageDir, { recursive: true, force: true });
        }
      }

      if (!NodeFs.existsSync(workerBin)) {
        const tmpBin = NodePath.join(dir, `mori-mojo-worker.${nonce}`);
        const built = await runSubprocess(
          toolchain.mojo,
          ["build", "-O2", "-I", dir, "-o", tmpBin, workerSourcePath],
          env,
        );

        if (built.code !== 0) {
          await NodeFsPromises.rm(tmpBin, { force: true });
          throw new Error(
            `Failed to build Mojo worker with Mojo ${toolchain.version.raw} (mori is tested with Mojo ${Toolchain.minimumVersion}): ${built.stderr.trim()}`,
          );
        }
        await NodeFsPromises.rename(tmpBin, workerBin);
      }

      return { dir, runtimeMojoc, workerBin };
    } finally {
      pendingBuilds.delete(dir);
    }
  })();

  pendingBuilds.set(dir, build);

  return build;
}

type PendingOp =
  | {
      readonly kind: "load";
      readonly resolve: (value: { readonly loadMs: number }) => void;
      readonly reject: (error: Error) => void;
    }
  | {
      readonly kind: "run";
      readonly reqId: number;
      readonly executionId: string;
      readonly budget: Console.Budget;
      readonly resolve: (value: RunOutcome) => void;
      readonly reject: (error: Error) => void;
    }
  | {
      readonly kind: "forget" | "setInput" | "quit";
      readonly resolve: () => void;
      readonly reject: (error: Error) => void;
    }
  | {
      readonly kind: "stats";
      readonly resolve: (value: {
        readonly pid: number;
        readonly loadedUnits: number;
        readonly liveSlots: number;
      }) => void;
      readonly reject: (error: Error) => void;
    };

/** Spawns a persistent Mojo ORC JIT worker and resolves once it reports ready. */
export async function spawn(
  toolchain: Toolchain.Toolchain,
  handlers: Handlers,
  signal?: AbortSignal,
): Promise<Worker> {
  const artifacts = await prepareArtifacts(toolchain);

  if (signal?.aborted) {
    throw new Error("Worker launch aborted");
  }

  const workerEnv = Toolchain.buildEnv(toolchain);

  return new Promise<Worker>((resolveReady, rejectReady) => {
    const mark = `mori-end-${NodeCrypto.randomUUID()}:`;
    const child = NodeChildProcess.spawn(
      artifacts.workerBin,
      [
        toolchain.compilerRtLib,
        toolchain.runtimeGlobalsLib ?? "",
        toolchain.llvmLib,
        mark,
      ],
      {
        detached: true,
        // Stdin is `/dev/null` so calls like `input()` receive EOF immediately instead of blocking.
        stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"],
        env: {
          ...workerEnv,
          // Keep Python print() unbuffered on pipe stdout so streaming works without flush=True.
          PYTHONUNBUFFERED: "1",
        },
      },
    );

    const cmdIn = child.stdio[3];
    const replyOut = child.stdio[4];
    const { stdout, stderr } = child;

    const killGroup = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) {
        return;
      }
      try {
        process.kill(-child.pid, sig);
      } catch {
        // Process group already exited.
      }
    };

    const gone = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.once("error", () => {
        if (child.pid === undefined) {
          resolve();
        }
      });
    });

    if (
      !isWritable(cmdIn) ||
      !isReadable(replyOut) ||
      stdout === null ||
      stderr === null
    ) {
      killGroup("SIGKILL");
      rejectReady(
        new Error("The Mojo worker started without its output and control streams"),
      );
      return;
    }

    let ready = false;
    let alive = true;
    let stopping = false;
    let nextReqId = 1;
    let interrupted = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    /** The end of what the current cell wrote, or the worker before its first cell. */
    let written = "";

    const decoder = new Protocol.FrameDecoder();
    const entries = Console.merge(handlers.console);
    const pending: Array<PendingOp> = [];
    let currentRun: Extract<PendingOp, { kind: "run" }> | null = null;
    let pendingRunReply: Extract<Protocol.WorkerReply, { kind: "run" }> | null = null;
    const streamStarted = { stdout: 0, stderr: 0 };
    const streamEnded = { stdout: 0, stderr: 0 };

    const clearGrace = () => {
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
    };

    const settlePending = (asReset: boolean, reason: string) => {
      clearGrace();
      if (!alive) {
        return;
      }
      alive = false;
      entries.flush();
      const activeRun = currentRun;

      currentRun = null;
      pendingRunReply = null;
      const ops = pending.splice(0);

      for (const op of ops) {
        if (op.kind === "run") {
          op.resolve(
            interrupted || stopping
              ? { status: "cancelled" }
              : { status: "failed", runMs: 0, message: reason },
          );
        } else if (op.kind === "quit") {
          op.resolve();
        } else {
          op.reject(new Error(reason));
        }
      }
      if (activeRun !== null && !ops.includes(activeRun)) {
        activeRun.resolve(
          interrupted || stopping
            ? { status: "cancelled" }
            : { status: "failed", runMs: 0, message: reason },
        );
      }

      if (!ready) {
        rejectReady(new Error(reason));
        return;
      }
      if (!stopping) {
        if (asReset) {
          handlers.reset(reason);
        } else {
          handlers.exit(reason);
        }
      }
    };

    const tryFinishRun = () => {
      if (
        currentRun === null ||
        pendingRunReply === null ||
        streamEnded.stdout < currentRun.reqId ||
        streamEnded.stderr < currentRun.reqId
      ) {
        return;
      }
      clearGrace();
      entries.flush();
      const op = currentRun;
      const reply = pendingRunReply;
      const wasInterrupted = interrupted;

      currentRun = null;
      pendingRunReply = null;
      interrupted = false;

      if (wasInterrupted) {
        op.resolve({ status: "cancelled" });
      } else if (reply.status === "succeeded") {
        op.resolve({
          status: "succeeded",
          runMs: reply.runMs,
          slots: reply.slots,
          resultKind: reply.resultKind,
          resultBytes: reply.resultBytes,
        });
      } else {
        op.resolve({
          status: "failed",
          runMs: reply.runMs,
          message: reply.error || "Mojo cell raised an error",
        });
      }
    };

    const attachStream = (stream: Console.Stream, source: NodeStream.Readable) => {
      const split = Protocol.splitter(
        mark,
        (text) => {
          written = (written + text).slice(-2000);
          if (
            currentRun !== null &&
            streamStarted[stream] >= currentRun.reqId &&
            streamEnded[stream] < currentRun.reqId
          ) {
            entries.write(
              { executionId: currentRun.executionId, budget: currentRun.budget },
              stream,
              text,
            );
          } else {
            handlers.retireOutput?.(stream, text);
          }
        },
        (phase, id) => {
          if (phase === "start") {
            streamStarted[stream] = id;
          } else {
            streamEnded[stream] = id;
            tryFinishRun();
          }
        },
      );

      source.setEncoding("utf8");
      source.on("data", split.write);
      source.on("end", () => {
        split.end();
        streamEnded[stream] = Number.POSITIVE_INFINITY;
        tryFinishRun();
      });
    };

    attachStream("stdout", stdout);
    attachStream("stderr", stderr);

    const sendFrame = (frame: Buffer): void => {
      if (!alive || cmdIn.destroyed) {
        throw new Error("Mojo worker is not running");
      }
      cmdIn.write(frame);
    };

    const handleReply = (reply: Protocol.WorkerReply) => {
      if (!alive) {
        return;
      }
      if (reply.kind === "ready") {
        ready = true;
        resolveReady({
          pid: reply.pid,
          initMs: reply.initMs,
          artifacts,
          isAlive: () => alive,
          loadObject: (unitKey, objPath) =>
            new Promise((resolve, reject) => {
              if (!alive) {
                reject(new Error("Mojo worker is not running"));
                return;
              }
              pending.push({ kind: "load", resolve, reject });
              sendFrame(Protocol.encodeLoadObj(unitKey, objPath));
            }),
          runCell: ({ executionId, symbol, retireSlots }) =>
            new Promise((resolve, reject) => {
              if (!alive) {
                resolve({ status: "cancelled" });
                return;
              }
              const reqId = nextReqId++;
              const op: Extract<PendingOp, { kind: "run" }> = {
                kind: "run",
                reqId,
                executionId,
                budget: new Console.Budget(),
                resolve,
                reject,
              };

              interrupted = false;
              written = "";
              currentRun = op;
              pendingRunReply = null;
              pending.push(op);
              sendFrame(Protocol.encodeRunCell(reqId, symbol, retireSlots));
            }),
          forgetSlots: (slots) =>
            new Promise((resolve, reject) => {
              if (!alive || slots.length === 0) {
                resolve();
                return;
              }
              pending.push({ kind: "forget", resolve, reject });
              sendFrame(Protocol.encodeForgetSlots(slots));
            }),
          setInput: (slot, data) =>
            new Promise((resolve, reject) => {
              if (!alive) {
                reject(new Error("Mojo worker is not running"));
                return;
              }
              pending.push({ kind: "setInput", resolve, reject });
              sendFrame(Protocol.encodeSetInput(slot, data));
            }),
          stats: () =>
            new Promise((resolve, reject) => {
              if (!alive) {
                reject(new Error("Mojo worker is not running"));
                return;
              }
              pending.push({ kind: "stats", resolve, reject });
              sendFrame(Protocol.encodeStats());
            }),
          interrupt: (graceMs = defaultGraceMs) => {
            if (!alive || currentRun === null || interrupted) {
              return;
            }
            interrupted = true;
            killGroup("SIGINT");
            graceTimer = setTimeout(() => {
              graceTimer = null;
              if (!alive || currentRun === null) {
                return;
              }
              killGroup("SIGKILL");
              settlePending(
                true,
                "The cell did not stop after being interrupted, so its Mojo worker was terminated and all live values are gone",
              );
            }, graceMs);
          },
          stop: async () => {
            stopping = true;
            if (!alive) {
              await gone;
              return;
            }
            try {
              await Promise.race([
                new Promise<void>((resolve, reject) => {
                  pending.push({ kind: "quit", resolve, reject });
                  sendFrame(Protocol.encodeQuit());
                }),
                new Promise<void>((resolve) => {
                  setTimeout(resolve, 400);
                }),
              ]);
            } catch {
              // Fall through to process termination.
            }
            cmdIn.end();
            const killer = setTimeout(() => killGroup("SIGKILL"), 400);

            await gone;
            clearTimeout(killer);
            settlePending(false, "Mojo worker stopped");
          },
        });
        return;
      }

      const op = pending.shift();

      if (op === undefined) {
        killGroup("SIGKILL");
        settlePending(false, `Unexpected Mojo worker reply: ${reply.kind}`);
        return;
      }

      if (op.kind === "load" && reply.kind === "load") {
        if (reply.ok) {
          op.resolve({ loadMs: reply.loadMs });
        } else {
          op.reject(new Error(reply.error || "Failed to load Mojo object"));
        }
      } else if (op.kind === "run" && reply.kind === "run") {
        pendingRunReply = reply;
        tryFinishRun();
      } else if (
        (op.kind === "forget" || op.kind === "setInput" || op.kind === "quit") &&
        reply.kind === op.kind
      ) {
        if (reply.ok) {
          op.resolve();
        } else {
          op.reject(new Error(`Mojo worker rejected ${op.kind}`));
        }
      } else if (op.kind === "stats" && reply.kind === "stats") {
        op.resolve({
          pid: reply.pid,
          loadedUnits: reply.loadedUnits,
          liveSlots: reply.liveSlots,
        });
      } else {
        killGroup("SIGKILL");
        settlePending(
          false,
          `Mismatched Mojo worker reply: expected ${op.kind}, got ${reply.kind}`,
        );
      }
    };

    replyOut.on("data", (chunk: Buffer) => {
      if (!alive) {
        return;
      }
      try {
        for (const reply of decoder.push(chunk)) {
          handleReply(reply);
        }
      } catch (error) {
        killGroup("SIGKILL");
        settlePending(false, `Invalid Mojo worker message: ${String(error)}`);
      }
    });

    cmdIn.on("error", () => undefined);

    signal?.addEventListener("abort", () => {
      if (alive) {
        stopping = true;
        killGroup("SIGKILL");
        settlePending(false, "Mojo worker aborted");
      }
    });

    child.on("error", (error) => {
      settlePending(false, `Failed to start Mojo worker: ${error.message}`);
    });

    child.on("exit", (code, sig) => {
      cmdIn.destroy();
      replyOut.destroy();
      if (!alive) {
        return;
      }
      const finalize = () => {
        clearTimeout(drainTimer);
        if (!alive) {
          return;
        }
        const cause = sig ?? `exit code ${String(code ?? 1)}`;
        const last = lastWords(written);
        const reason = interrupted
          ? "The Mojo worker stopped after an interrupt, so all live values are gone"
          : `The Mojo worker ended (${cause})${last === "" ? "" : ` after writing: ${last}`}\nAll live values are gone`;

        settlePending(ready && !stopping, reason);
      };
      const drainTimer = setTimeout(finalize, drainageMs);

      child.once("close", finalize);
    });
  });
}
