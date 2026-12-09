/**
 * Owns the persistent `Rscript` child process of one R runtime and the executions
 * sent to it over file descriptor 3.
 *
 * Descriptor 3 is a socket, which Linux will not open by its `/dev/fd` path, so the
 * worker reads commands and writes events through two `cat` processes that inherit
 * it. The worker's stdin is empty, so cell code that reads stdin never sees a command.
 *
 * An interrupt or cancellation sends `SIGINT` to the R process once the worker
 * reports that the execution started, so the signal lands inside the execution and
 * R's `tryCatch(..., interrupt = ...)` unwinds it while the process and its namespace
 * stay alive. If the execution has not ended {@link grace} milliseconds after the
 * interrupt, as when it waits in native code or under `suspendInterrupts()`, the
 * engine kills the process with `SIGKILL` and calls {@link Handlers.reset}.
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import type * as NodeNet from "node:net";
import * as NodeUrl from "node:url";
import * as Chart from "@mori/design/Chart";
import * as Table from "@mori/core/Table";
import * as Transfer from "@mori/core/Transfer";
import * as Value from "@mori/core/Value";
import type { ReadResult } from "@mori/core/Value";
import type * as Rows from "@mori/relations";
import { Predicate, Result, Schema } from "effect";
import * as R from "../R.ts";
import * as Media from "./media.ts";
import * as Messages from "./messages.ts";

/** How long an interrupted R execution has to finish before SIGKILL and runtime reset. */
const grace = 1500;

/** What an execution resolves to: its result and any tracked variables it modified. */
export interface Done {
  readonly result: Messages.Result;
  readonly updated: ReadonlyArray<Messages.Variable>;
}

/** Run request submitted by the runtime. */
type RunRequest =
  | {
      readonly kind: "run";
      readonly executionId: string;
      readonly run: number;
      readonly source: string;
      readonly inputs: ReadonlyArray<string>;
      readonly outputs: ReadonlyArray<string>;
      readonly track: ReadonlyArray<string>;
    }
  | {
      readonly kind: "load";
      readonly executionId: string;
      readonly run: number;
      readonly name: string;
      readonly text: string;
    }
  | {
      readonly kind: "export";
      readonly executionId: string;
      readonly run: number;
      readonly name: string;
      readonly limit: number;
    };

/** Events the engine reports to its runtime. */
export interface Handlers {
  readonly console: (
    executionId: string,
    stream: "stdout" | "stderr",
    text: string,
  ) => void;
  readonly reset: () => void;
  readonly exit: (reason: string) => void;
}

/** A live R worker process. */
export interface Engine {
  readonly version: string;
  readonly run: (request: RunRequest) => Promise<Done>;
  readonly assign: (name: string, text: string) => void;
  readonly forget: (names: ReadonlyArray<string>) => void;
  readonly interrupt: () => void;
  readonly cancel: (run: number) => void;
  readonly read: (
    name: string,
    executionId: string,
    update: number,
    accept?: string,
  ) => Promise<ReadResult | null>;
  readonly stop: () => Promise<void>;
}

const preludePath = NodeUrl.fileURLToPath(new URL("prelude.R", import.meta.url));
const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(Messages.WireEvent));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const refused = (message: string): Messages.Result => ({
  status: "failed",
  name: "TransferError",
  message,
  traceback: "TransferError: " + message,
  line: null,
});

const cancelled: Done = { result: { status: "cancelled" }, updated: [] };

/** Whether a child's extra stdio stream is the socket Node makes for a `pipe`. */
const isSocket = (stream: unknown): stream is NodeNet.Socket =>
  Predicate.hasProperty(stream, "write") &&
  Predicate.hasProperty(stream, "setEncoding");

type QueuedTask =
  | {
      readonly id: number;
      readonly kind: "exec";
      readonly run: number;
      readonly epoch: number;
      readonly request: RunRequest;
      readonly resolve: (value: Done) => void;
    }
  | {
      readonly id: number;
      readonly kind: "read";
      readonly name: string;
      readonly accept: string | undefined;
      readonly resolve: (value: ReadResult | null) => void;
      readonly reject: (error: Error) => void;
    };

/**
 * Spawns a persistent `Rscript` worker and waits until it announces its version.
 *
 * The worker attaches `packages` before it announces itself, so a cell that runs alone
 * after a restart finds the functions the document's `library()` calls provide.
 */
export function spawn(
  handlers: Handlers,
  binary: string | undefined,
  packages: ReadonlyArray<string>,
): Promise<Engine> {
  const executable = R.find(binary);

  if (executable === undefined) {
    return Promise.reject(new Error(`Rscript not found. ${R.installHint}`));
  }

  return new Promise<Engine>((resolveReady, rejectReady) => {
    const child = NodeChildProcess.spawn(
      executable,
      ["--vanilla", "--no-echo", preludePath],
      {
        stdio: ["ignore", "pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          MORI_CHART_THEME: JSON.stringify(Chart.light),
          MORI_R_ATTACH: packages.join("\n"),
          // R translates its messages, and documents show them, so they read the same
          // on every machine.
          LANGUAGE: "en",
          R_DEFAULT_PACKAGES: "datasets,utils,grDevices,graphics,stats,methods",
        },
      },
    );

    const ctrl = child.stdio[3];
    const { stdout, stderr } = child;

    if (!isSocket(ctrl) || stdout === null || stderr === null) {
      child.kill("SIGKILL");
      rejectReady(
        new Error("The R worker started without its output and protocol streams"),
      );
      return;
    }

    let ready = false;
    let alive = true;
    let stopping = false;
    let nextId = 1;
    let epoch = 0;
    const cancelledRuns = new Set<number>();
    const revisions = new Map<string, { executionId: string; update: number }>();
    const queue: Array<QueuedTask> = [];
    let inflight: QueuedTask | null = null;
    // Whether the worker reported that the in-flight execution started.
    let started = false;
    // Whether an interrupt waits for the in-flight execution to start.
    let interrupting = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stderrTail = "";
    let lineBuf = "";

    const clearTimer = () => {
      interrupting = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    type WireCommand =
      | { readonly kind: "read"; readonly id: number; readonly name: string }
      | {
          readonly kind: "run";
          readonly id: number;
          readonly executionId: string;
          readonly source: string;
          readonly inputs: ReadonlyArray<string>;
          readonly outputs: ReadonlyArray<string>;
          readonly track: ReadonlyArray<string>;
        }
      | {
          readonly kind: "load";
          readonly id: number;
          readonly name: string;
          readonly text: string;
        }
      | { readonly kind: "export"; readonly id: number; readonly name: string }
      | { readonly kind: "assign"; readonly name: string; readonly text: string }
      | { readonly kind: "forget"; readonly names: ReadonlyArray<string> };

    const sendLine = (payload: WireCommand) => {
      if (!alive || ctrl.destroyed) {
        return;
      }
      ctrl.write(JSON.stringify(payload) + "\n");
    };

    const halted = (task: Extract<QueuedTask, { kind: "exec" }>) =>
      task.epoch !== epoch || cancelledRuns.has(task.run);

    const failAll = (asReset: boolean, reason: string) => {
      clearTimer();
      alive = false;
      const active = inflight;

      inflight = null;
      if (active !== null) {
        if (active.kind === "exec") {
          active.resolve(cancelled);
        } else {
          active.resolve(null);
        }
      }
      for (const task of queue.splice(0)) {
        if (task.kind === "exec") {
          task.resolve(cancelled);
        } else {
          task.resolve(null);
        }
      }
      if (!ready) {
        rejectReady(new Error(reason));
        return;
      }
      if (!stopping) {
        if (asReset) {
          handlers.reset();
        } else {
          handlers.exit(reason);
        }
      }
    };

    const pump = () => {
      if (!alive || inflight !== null) {
        return;
      }
      while (queue.length > 0) {
        const next = queue.shift();

        if (next === undefined) {
          return;
        }
        if (next.kind === "exec" && halted(next)) {
          next.resolve(cancelled);
          continue;
        }
        inflight = next;
        started = false;
        if (next.kind === "read") {
          sendLine({ kind: "read", id: next.id, name: next.name });
        } else if (next.request.kind === "run") {
          sendLine({
            kind: "run",
            id: next.id,
            executionId: next.request.executionId,
            source: next.request.source,
            inputs: next.request.inputs,
            outputs: next.request.outputs,
            track: next.request.track,
          });
        } else if (next.request.kind === "load") {
          sendLine({
            kind: "load",
            id: next.id,
            name: next.request.name,
            text: next.request.text,
          });
        } else if (next.request.kind === "export") {
          sendLine({
            kind: "export",
            id: next.id,
            name: next.request.name,
          });
        }
        return;
      }
    };

    const armGrace = () => {
      if (timer !== null || inflight === null || !alive) {
        return;
      }
      if (started) {
        child.kill("SIGINT");
      } else {
        interrupting = true;
      }
      timer = setTimeout(() => {
        clearTimer();
        if (alive && inflight !== null) {
          alive = false;
          child.kill("SIGKILL");
          failAll(true, "R worker did not respond to SIGINT within grace period");
        }
      }, grace);
    };

    const handleDone = (event: Extract<Messages.WireEvent, { kind: "done" }>) => {
      const task = inflight;

      if (task === null || task.id !== event.id) {
        return;
      }
      clearTimer();
      inflight = null;

      if (task.kind === "read") {
        if (
          event.status !== "succeeded" ||
          event.json === null ||
          event.json === undefined
        ) {
          task.reject(new Error(event.message ?? "Failed to read value"));
        } else {
          try {
            const parsed = decodeJson(event.json);
            const isTable = event.isDataFrame === true && Table.isRecords(parsed);
            const encoding = isTable ? "arrow" : "json";

            if (!Value.accepts(task.accept, encoding)) {
              task.resolve({ encoding, mode: "sample" });
            } else {
              const capture = isTable ? Table.records(parsed) : Value.json(parsed);

              task.resolve(capture);
            }
          } catch (error) {
            task.reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
        pump();
        return;
      }

      const updated = event.updated ?? [];

      for (const variable of updated) {
        const rev = revisions.get(variable.name);

        if (rev !== undefined) {
          rev.update += 1;
        }
      }

      if (event.status === "cancelled") {
        task.resolve({ result: { status: "cancelled" }, updated });
        pump();
        return;
      }

      if (event.status === "failed") {
        task.resolve({
          result: {
            status: "failed",
            name: event.name ?? "Error",
            message: event.message ?? "R execution failed",
            traceback: event.traceback ?? event.message ?? "R execution failed",
            line: event.line ?? null,
          },
          updated,
        });
        pump();
        return;
      }

      // Succeeded
      if (task.request.kind === "export") {
        const rawJson = event.json ?? null;

        if (rawJson === null) {
          task.resolve({ result: refused("Export produced no data"), updated });
          pump();
          return;
        }
        try {
          const parsed = decodeJson(rawJson);

          if (event.isDataFrame === true && Table.isRecords(parsed)) {
            task.resolve({
              result: {
                status: "succeeded",
                output: null,
                variables: [],
                arrow: Table.records(parsed).chunks,
              },
              updated,
            });
          } else {
            const encoded = Transfer.encode(parsed, task.request.limit);

            task.resolve({
              result: Result.isSuccess(encoded)
                ? {
                    status: "succeeded",
                    output: null,
                    variables: [],
                    json: encoded.success,
                  }
                : refused(encoded.failure),
              updated,
            });
          }
        } catch (error) {
          task.resolve({
            result: refused(error instanceof Error ? error.message : String(error)),
            updated,
          });
        }
        pump();
        return;
      }

      const variables = event.variables ?? [];

      if (task.request.kind === "run") {
        for (const name of task.request.outputs) {
          revisions.set(name, { executionId: task.request.executionId, update: 0 });
        }
      } else if (task.request.kind === "load") {
        revisions.set(task.request.name, {
          executionId: task.request.executionId,
          update: 0,
        });
      }

      let output: { readonly mimetype: string; readonly data: string } | null =
        event.output ?? null;
      let rows: Rows.Snapshot | undefined;

      if (event.svg !== null && event.svg !== undefined) {
        output = {
          mimetype: "image/svg+xml",
          data: Media.themeSvg(event.svg, event.alt ?? undefined),
        };
      } else if (event.table !== null && event.table !== undefined) {
        const built = Media.relation(event.table.columns, event.table.rows);

        output = built.output;
        rows = built.rows;
      }

      task.resolve({
        result: {
          status: "succeeded",
          output,
          rows,
          variables,
        },
        updated,
      });
      pump();
    };

    const handleLine = (line: string) => {
      if (line.trim() === "") {
        return;
      }
      let event: Messages.WireEvent;

      try {
        event = decodeEvent(line);
      } catch (error) {
        child.kill("SIGKILL");
        failAll(false, `Invalid R worker message: ${String(error)}`);
        return;
      }

      switch (event.kind) {
        case "ready":
          ready = true;
          resolveReady({
            version: event.version,
            run: (request) => {
              if (!alive) {
                return Promise.resolve(cancelled);
              }
              const currentEpoch = epoch;

              if (cancelledRuns.has(request.run)) {
                return Promise.resolve(cancelled);
              }

              return new Promise<Done>((resolve) => {
                queue.push({
                  id: nextId++,
                  kind: "exec",
                  run: request.run,
                  epoch: currentEpoch,
                  request,
                  resolve,
                });
                pump();
              });
            },
            assign: (name, text) => {
              const rev = revisions.get(name);

              if (rev !== undefined) {
                rev.update += 1;
              }
              sendLine({ kind: "assign", name, text });
            },
            forget: (names) => {
              for (const name of names) {
                revisions.delete(name);
              }
              sendLine({ kind: "forget", names });
            },
            interrupt: () => {
              epoch++;
              // Drop queued execution tasks immediately.
              for (let i = queue.length - 1; i >= 0; i--) {
                const task = queue[i];

                if (task !== undefined && task.kind === "exec") {
                  queue.splice(i, 1);
                  task.resolve(cancelled);
                }
              }
              if (inflight !== null && inflight.kind === "exec") {
                armGrace();
              }
            },
            cancel: (run) => {
              cancelledRuns.add(run);
              for (let i = queue.length - 1; i >= 0; i--) {
                const task = queue[i];

                if (task !== undefined && task.kind === "exec" && task.run === run) {
                  queue.splice(i, 1);
                  task.resolve(cancelled);
                }
              }
              if (
                inflight !== null &&
                inflight.kind === "exec" &&
                inflight.run === run
              ) {
                armGrace();
              }
            },
            read: (name, executionId, update, accept) => {
              if (!alive) {
                return Promise.resolve(null);
              }
              const rev = revisions.get(name);

              if (rev?.executionId !== executionId || rev.update !== update) {
                return Promise.resolve(null);
              }

              return new Promise<ReadResult | null>((resolve, reject) => {
                queue.push({
                  id: nextId++,
                  kind: "read",
                  name,
                  accept,
                  resolve,
                  reject,
                });
                pump();
              });
            },
            stop: () => {
              stopping = true;
              clearTimer();
              if (!alive) {
                return Promise.resolve();
              }
              alive = false;

              return new Promise<void>((resolve) => {
                const done = () => {
                  clearTimeout(killTimer);
                  resolve();
                };
                const killTimer = setTimeout(() => {
                  child.kill("SIGKILL");
                }, 500);

                child.once("exit", done);
                ctrl.end();
                child.kill("SIGTERM");
              });
            },
          });
          break;
        case "started":
          if (inflight?.id === event.id) {
            started = true;
            if (interrupting) {
              interrupting = false;
              child.kill("SIGINT");
            }
          }
          break;
        case "console":
          handlers.console(event.executionId, event.stream, event.text);
          break;
        case "done":
          handleDone(event);
          break;
      }
    };

    ctrl.setEncoding("utf8");
    ctrl.on("data", (chunk: string) => {
      lineBuf += chunk;
      let idx = lineBuf.indexOf("\n");

      while (idx !== -1) {
        const line = lineBuf.slice(0, idx);

        lineBuf = lineBuf.slice(idx + 1);
        handleLine(line);
        idx = lineBuf.indexOf("\n");
      }
    });

    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => {
      if (
        inflight !== null &&
        inflight.kind === "exec" &&
        inflight.request.kind === "run"
      ) {
        handlers.console(inflight.request.executionId, "stdout", chunk);
      }
    });

    stderr.setEncoding("utf8");
    stderr.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-2000);
      if (
        inflight !== null &&
        inflight.kind === "exec" &&
        inflight.request.kind === "run"
      ) {
        handlers.console(inflight.request.executionId, "stderr", chunk);
      }
    });

    child.on("error", (error) => {
      failAll(false, `Failed to start Rscript: ${error.message}`);
    });

    child.on("exit", (code, signal) => {
      // The `cat` processes that relay descriptor 3 end once its other side closes.
      ctrl.destroy();
      if (!alive) {
        return;
      }
      const detail =
        stderrTail.trim() !== ""
          ? stderrTail.trim()
          : `R worker exited (${signal ?? `code ${String(code)}`})`;

      failAll(false, detail);
    });
  });
}
