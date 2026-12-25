/**
 * Owns the persistent `Rscript` child process of one R runtime and the executions
 * sent to it over file descriptor 3.
 *
 * Descriptor 3 is a socket, which Linux will not open by its `/dev/fd` path, so the
 * worker reads commands and writes events through two `cat` processes that inherit
 * it. The worker's stdin is empty, so cell code that reads stdin never sees a command.
 *
 * What a cell prints arrives over the process's stdout and stderr while it runs. The
 * engine joins it into console entries, reads on once the execution spent its
 * `Console.Budget` but drops the text, and settles an execution only after both streams
 * carried the mark that `prelude.R` writes behind the execution's output.
 *
 * The worker leads a process group, which the commands its cells start join, apart from
 * those of `pipe()`, which lead groups of their own. An interrupt or cancellation sends
 * them all `SIGINT`, which ends the commands and unwinds the cell while the process and
 * its namespace stay alive. The worker holds
 * signals off outside cell code, and `turn.ts` keeps one from reaching the next request.
 * R ignores `SIGINT` while `system()` waits for a command, so the engine also leaves a file
 * that `prelude.R` looks for as the command returns. It repeats the signal until the worker
 * reports that it unwinds, for a cell that catches one and goes on. If the execution has not ended {@link grace}
 * milliseconds after the interrupt, as when it waits in native code or under
 * `suspendInterrupts()`, the engine ends the worker and calls {@link Handlers.reset}.
 *
 * Closing descriptor 3 ends a worker. The relay in `prelude.R` then kills it with its
 * commands, also when this process was killed and the system closed the descriptor.
 *
 * The engine owns the directory R puts its temporary files in and removes it once the
 * process ended, since R only does so itself when it quits on its own.
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import type * as NodeNet from "node:net";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import * as NodeUrl from "node:url";
import * as Chart from "@mori/design/Chart";
import * as Console from "@mori/core/Console";
import * as Table from "@mori/core/Table";
import type { ReadResult } from "@mori/core/Value";
import type * as Rows from "@mori/relations";
import { Predicate, Result, Schema } from "effect";
import * as R from "../R.ts";
import * as Media from "./media.ts";
import * as Messages from "./messages.ts";
import * as Turn from "./turn.ts";

/** How long the output of a worker that exited has to arrive, in milliseconds. */
const drainage = 200;

/** How long an interrupted R execution has to finish before SIGKILL and runtime reset. */
const grace = 1500;

/** How often `SIGINT` is repeated while R does not react to it, in milliseconds. */
const repeat = 25;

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
  readonly console: Console.Report;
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
const encodeCommand = Schema.encodeSync(Schema.fromJsonString(Messages.Command));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const decodeRows = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Record(Schema.String, Schema.Json))),
);

/** The value R sent, whose `numeric` columns spell the numbers that are not finite. */
const valueOf = (text: string, numeric: ReadonlyArray<string> | null | undefined) => {
  if (numeric === undefined || numeric === null || numeric.length === 0) {
    return decodeJson(text);
  }
  const numbers = new Set(numeric);

  return decodeRows(text).map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([name, field]) => [
        name,
        numbers.has(name) && Predicate.isString(field) ? Number(field) : field,
      ]),
    ),
  );
};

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

/**
 * Splits what a process prints at the marks `prelude.R` writes, each `mark`, a request's
 * id, and a line break, and passes on the text between them.
 */
export function splitter(
  mark: string,
  text: (text: string) => void,
  marked: (id: number) => void,
) {
  let held = "";

  const pass = (length: number) => {
    if (length > 0) {
      text(held.slice(0, length));
    }
    held = held.slice(length);
  };

  return {
    write: (chunk: string) => {
      held += chunk;

      for (let at = held.indexOf(mark); at !== -1; at = held.indexOf(mark)) {
        pass(at);
        const end = held.indexOf("\n");

        if (end === -1) {
          return;
        }
        marked(Number(held.slice(mark.length, end)));
        held = held.slice(end + 1);
      }
      // The text may end inside a mark, whose rest comes with the next chunk.
      let partial = Math.min(held.length, mark.length - 1);

      while (partial > 0 && !mark.startsWith(held.slice(-partial))) {
        partial--;
      }
      pass(held.length - partial);
    },
    /** Passes on text that turned out not to begin a mark, once the stream ended. */
    end: () => pass(held.startsWith(mark) ? 0 : held.length),
  };
}

/** The groups led by commands that `pipe()` started in process `worker`. */
const commands = (worker: number | undefined) =>
  new Promise<ReadonlyArray<number>>((resolve) => {
    NodeChildProcess.execFile(
      "ps",
      ["-axo", "pid=,ppid=,pgid="],
      { timeout: grace },
      (_error, stdout) => {
        const rows = stdout
          .split("\n")
          .map((line) => line.trim().split(/\s+/).map(Number));

        resolve(
          rows.flatMap(([pid, parent, group]) =>
            pid !== undefined && pid === group && parent === worker ? [pid] : [],
          ),
        );
      },
    );
  });

type QueuedTask =
  | {
      readonly id: number;
      readonly kind: "exec";
      /** Counts what the execution prints. */
      readonly budget: Console.Budget;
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
 * Aborting `signal` ends the process, and rejects when it was not ready.
 */
export function spawn(
  handlers: Handlers,
  packages: ReadonlyArray<string>,
  signal?: AbortSignal,
): Promise<Engine> {
  const executable = R.find();

  if (executable === undefined) {
    return Promise.reject(new Error(`Rscript not found. ${R.installHint}`));
  }

  return new Promise<Engine>((resolveReady, rejectReady) => {
    const mark = `mori-end-${NodeCrypto.randomUUID()}:`;
    const temporary = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "mori-r-"));
    const child = NodeChildProcess.spawn(
      executable,
      ["--vanilla", "--no-echo", preludePath],
      {
        // Its own process group, which the commands of its cells belong to.
        detached: true,
        stdio: ["ignore", "pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          TMPDIR: temporary,
          MORI_R_TEMPORARY: temporary,
          MORI_CHART_THEME: JSON.stringify(Chart.light),
          MORI_R_ATTACH: packages.join("\n"),
          MORI_R_MARK: mark,
          // A clock time without a zone reads as the same moment on every server.
          TZ: "UTC",
          // R translates its messages, and documents show them, so they read the same
          // on every machine.
          LANGUAGE: "en",
          R_DEFAULT_PACKAGES: "datasets,utils,grDevices,graphics,stats,methods",
        },
      },
    );

    /** Signals a process group, by default the worker's. */
    const kill = (name: NodeJS.Signals, group = child.pid) => {
      if (group === undefined) {
        return;
      }
      try {
        process.kill(-group, name);
      } catch {
        // Every process of the group ended.
      }
    };
    /** Resolves once the process ended and nothing it left behind remains. */
    const gone = new Promise<void>((resolve) => {
      const clean = () => {
        kill("SIGKILL");
        NodeFs.rm(temporary, { recursive: true, force: true, maxRetries: 3 }, () =>
          resolve(),
        );
      };

      child.once("exit", clean);
      child.once("error", () => {
        if (child.pid === undefined) {
          clean();
        }
      });
    });
    /** Exists while the request in flight is interrupted. */
    const told = NodePath.join(temporary, "interrupted");
    const ctrl = child.stdio[3];
    const { stdout, stderr } = child;

    if (!isSocket(ctrl) || stdout === null || stderr === null) {
      kill("SIGKILL");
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
    let turn = Turn.idle;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let repeating: ReturnType<typeof setInterval> | undefined;
    let stderrTail = "";
    /** The latest request whose output each stream carried whole. */
    const marks = { stdout: 0, stderr: 0 };
    /** An answer that waits for its request's output. */
    let answer: Extract<Messages.WireEvent, { kind: "done" }> | null = null;
    const entries = Console.merge(handlers.console);
    /** The chunks of a line whose end has not arrived. */
    let partial: Array<string> = [];

    const clearTimer = () => {
      clearInterval(repeating);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    /** Ends the worker and its commands through the relay, or by itself when that is stuck. */
    const end = () => {
      ctrl.end();
      const fallback = setTimeout(() => kill("SIGKILL"), 500);

      void gone.then(() => clearTimeout(fallback));
    };

    const sendLine = (command: Messages.Command) => {
      if (!alive || ctrl.destroyed) {
        return;
      }
      ctrl.write(encodeCommand(command) + "\n");
    };

    const halted = (task: Extract<QueuedTask, { kind: "exec" }>) =>
      task.epoch !== epoch || cancelledRuns.has(task.run);

    const failAll = (asReset: boolean, reason: string) => {
      clearTimer();
      alive = false;
      entries.flush();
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
      if (!alive || !Turn.free(turn)) {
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
        turn = Turn.begin(next.id);
        if (next.kind === "read") {
          sendLine({ kind: "read", id: next.id, name: next.name });
        } else if (next.request.kind === "run") {
          sendLine({
            kind: "run",
            id: next.id,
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
      const { id } = inflight;
      const signal = () => {
        if (Turn.holds(turn, id)) {
          turn = Turn.signal(turn);
          kill("SIGINT");
        }
      };

      const expire = () => {
        // The worker answered, and a large answer takes its time to arrive.
        if (answer !== null || partial.length > 0) {
          timer = setTimeout(expire, grace);
          return;
        }
        clearTimer();
        if (alive && inflight !== null) {
          alive = false;
          end();
          failAll(true, "R worker did not respond to SIGINT within grace period");
        }
      };

      // Written before the signal, whose command may return at once. It fails when a cell
      // removed the directory, and the signals remain.
      Result.try(() => NodeFs.writeFileSync(told, ""));
      signal();
      void commands(child.pid).then((groups) => {
        if (Turn.holds(turn, id)) {
          for (const group of groups) {
            kill("SIGINT", group);
          }
        }
      });
      repeating = setInterval(signal, repeat);
      timer = setTimeout(expire, grace);
    };

    const handleDone = (event: Extract<Messages.WireEvent, { kind: "done" }>) => {
      const task = inflight;

      if (task === null || task.id !== event.id) {
        return;
      }
      clearTimer();
      entries.flush();
      inflight = null;
      const interrupted = Turn.signalled(turn);

      turn = Turn.answer(turn);

      if (!Turn.free(turn)) {
        NodeFs.rmSync(told, { force: true });
        sendLine({ kind: "sync" });
      }

      // Only data frames are tables. A list of named lists can encode to the same rows.
      const format =
        event.status === "succeeded" && event.isDataFrame === true ? "auto" : "json";
      if (task.kind === "read") {
        if (event.status !== "succeeded") {
          task.reject(
            new Error(
              event.status === "failed" ? event.message : "The read was interrupted",
            ),
          );
        } else if (event.json === null || event.json === undefined) {
          task.reject(new Error("The read produced no data"));
        } else {
          try {
            task.resolve(
              Table.sample(valueOf(event.json, event.numeric), task.accept, format),
            );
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

      // An interrupt that R ignored still ended the command the cell waited for, so what
      // the cell made of that is no result.
      if (event.status === "cancelled" || interrupted) {
        if (event.status === "succeeded" && event.table) {
          NodeFs.rmSync(event.table.path, { force: true });
        }
        if (task.request.kind === "run") {
          sendLine({ kind: "forget", names: task.request.outputs });
        } else if (task.request.kind === "load") {
          sendLine({ kind: "forget", names: [task.request.name] });
        }
        task.resolve({ result: { status: "cancelled" }, updated });
        pump();
        return;
      }

      if (event.status === "failed") {
        task.resolve({
          result: {
            status: "failed",
            name: event.name,
            message: event.message,
            traceback: event.traceback,
            line: event.line,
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
          const encoded = Table.encode(
            valueOf(rawJson, event.numeric),
            task.request.limit,
            format,
          );

          task.resolve({
            result: Result.isSuccess(encoded)
              ? { status: "succeeded", output: null, variables: [], ...encoded.success }
              : refused(encoded.failure),
            updated,
          });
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
        const { table } = event;
        const built = Result.try(() =>
          Media.relation(table, NodeFs.readFileSync(table.path)),
        );

        NodeFs.rmSync(table.path, { force: true });
        if (Result.isFailure(built)) {
          task.resolve({
            result: refused(`R's table did not reach mori: ${String(built.failure)}`),
            updated,
          });
          pump();
          return;
        }
        ({ output, rows } = built.success);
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

    /** Settles the answered request once both streams carried its whole output. */
    const settle = () => {
      if (answer !== null && marks.stdout >= answer.id && marks.stderr >= answer.id) {
        const settled = answer;

        answer = null;
        handleDone(settled);
      }
    };

    const handleLine = (line: string) => {
      // A worker that was killed or stopped has nothing to say to a later runtime.
      if (!alive || line.trim() === "") {
        return;
      }
      let event: Messages.WireEvent;

      try {
        event = decodeEvent(line);
      } catch (error) {
        end();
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
                  budget: new Console.Budget(),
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
              if (!alive) {
                return gone;
              }
              failAll(false, "The runtime stopped");
              end();

              return gone;
            },
          });
          break;
        case "interrupted":
          // The cell unwinds, and another signal would cut short what it does on exit.
          clearInterval(repeating);
          break;
        case "synced":
          turn = Turn.synced(turn);
          pump();
          break;
        case "done":
          answer = event;
          settle();
          break;
      }
    };

    /** Puts the lines of descriptor 3 together. */
    const receive = (chunk: string) => {
      const [first = "", ...lines] = chunk.split("\n");

      partial.push(first);
      for (const next of lines) {
        const line = partial.join("");

        partial = next === "" ? [] : [next];
        handleLine(line);
      }
    };

    signal?.addEventListener("abort", () => {
      // The caller also drops a worker that became ready as it gave up.
      if (alive) {
        stopping = true;
        kill("SIGKILL");
        failAll(false, "The runtime stopped");
      }
    });
    // A write to a worker that just died fails, and its exit reports the reason.
    ctrl.on("error", () => undefined);
    ctrl.setEncoding("utf8");
    ctrl.on("data", receive);

    const listen = (stream: Console.Stream, source: NodeStream.Readable) => {
      const output = splitter(
        mark,
        (text) => {
          if (stream === "stderr") {
            stderrTail = (stderrTail + text).slice(-2000);
          }
          if (inflight?.kind === "exec" && inflight.request.kind === "run") {
            entries.write(
              { executionId: inflight.request.executionId, budget: inflight.budget },
              stream,
              text,
            );
          }
        },
        (id) => {
          marks[stream] = id;
          settle();
        },
      );

      source.setEncoding("utf8");
      source.on("data", output.write);
      source.on("end", () => {
        output.end();
        marks[stream] = Number.POSITIVE_INFINITY;
        settle();
      });
    };

    listen("stdout", stdout);
    listen("stderr", stderr);

    child.on("error", (error) => {
      failAll(false, `Failed to start Rscript: ${error.message}`);
    });

    child.on("exit", (code, signal) => {
      // The `cat` processes that relay descriptor 3 end once its other side closes.
      ctrl.destroy();
      if (!alive) {
        return;
      }
      const ended = () => {
        clearTimeout(waiting);

        if (alive) {
          const said = stderrTail.trim();

          failAll(
            false,
            said === ""
              ? `R worker exited (${signal ?? `code ${String(code)}`})`
              : said,
          );
        }
      };
      // The streams close once their last text arrived, unless a process the cell
      // started keeps them open.
      const waiting = setTimeout(ended, drainage);

      child.once("close", ended);
    });
  });
}
