/**
 * Runs model checks on a bounded number of threads, the heaviest waiting one first.
 *
 * @module
 */
import * as NodeOs from "node:os";
import * as NodeWorker from "node:worker_threads";
import * as Model from "./model.ts";

/** One check. */
export interface Job {
  readonly source: string;
  readonly path: string;
  /** Jobs that weigh more start first. */
  readonly weight: number;
  /** Checks these rules only, and no deadlocks. */
  readonly only?: ReadonlyArray<string>;
}

/** Checks specs until it is disposed, which stops its threads. */
export interface Pool extends AsyncDisposable {
  readonly check: (job: Job) => Promise<Model.Run>;
}

// The most a check of any spec here kept alive was 0.8 GB, a third of it tla-ts itself.
const heap = 1536;

// A thread also holds about 200 MB outside its heap, and new objects before they age.
const perThread = 2 * 1024 ** 3;

// tla-ts keeps about 6 MB of every check, which a thread gives back only by ending.
const checksPerThread = 40;

/**
 * How many threads fit into three quarters of the memory this process may use, which a
 * container or a service can set below the machine's.
 */
export const capacity = (
  memory = Math.min(
    NodeOs.totalmem(),
    process.constrainedMemory() || Number.POSITIVE_INFINITY,
  ),
) => Math.max(1, Math.floor((memory * 0.75) / perThread));

/**
 * Makes a pool of `size` threads that gives up on a check after `limit` seconds, or once
 * it needs more than `megabytes` of heap.
 */
export const make = (size: number, limit: number, megabytes = heap): Pool => {
  const waiting: Array<Job & { readonly done: (run: Model.Run) => void }> = [];
  const idle: Array<NodeWorker.Worker> = [];
  // Every thread that has not ended, with how many checks it ran.
  const all = new Map<NodeWorker.Worker, number>();

  const start = () => {
    const thread = new NodeWorker.Worker(new URL("./worker.ts", import.meta.url), {
      // tla-ts would keep what it compiles in the temporary folder, about 200 MB for
      // twenty specs and without a limit, and a second run is no faster for it.
      env: { ...process.env, TLA_TS_NO_MODULE_UNITS: "1" },
      // Deep specs need the stack tla-ts gives its own threads.
      resourceLimits: { stackSizeMb: 8, maxOldGenerationSizeMb: megabytes },
    });
    // A thread can also run out of memory between two checks, or after one it was given
    // up on. An error nobody listens to would end this process, and a check sent to a
    // thread that is gone would never end.
    thread.on("error", () => {});
    thread.on("exit", () => {
      const at = idle.indexOf(thread);
      if (at !== -1) {
        idle.splice(at, 1);
        all.delete(thread);
      }
    });
    all.set(thread, 0);
    return thread;
  };

  const next = () => {
    if (waiting.length === 0 || (idle.length === 0 && all.size >= size)) {
      return;
    }
    waiting.sort((a, b) => b.weight - a.weight);
    const job = waiting.shift();
    if (job === undefined) {
      return;
    }
    const warm = idle.pop();
    const thread = warm ?? start();
    let started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    const settle = (run: Model.Run, reusable: boolean) => {
      clearTimeout(timer);
      thread.off("message", answer).off("error", crash).off("exit", exit);
      const checks = (all.get(thread) ?? 0) + 1;
      all.set(thread, checks);
      job.done(run);
      if (reusable && checks < checksPerThread) {
        idle.push(thread);
        next();
        return;
      }
      // The next thread starts once this one gave its memory back.
      void thread.terminate().then(() => {
        all.delete(thread);
        next();
      });
    };
    const stop = (message: string) =>
      settle(Model.unfinished(message, Math.round(performance.now() - started)), false);
    const begin = () => {
      started = performance.now();
      timer = setTimeout(
        () => stop(`it took longer than ${limit} s, which --limit sets`),
        limit * 1000,
      );
    };
    const answer = (message: Model.Run | "ready") =>
      message === "ready" ? begin() : settle(message, true);
    const crash = (error: unknown) =>
      stop(
        error instanceof Error &&
          "code" in error &&
          error.code === "ERR_WORKER_OUT_OF_MEMORY"
          ? `it needed more than the ${megabytes} MB of memory a check may use`
          : String(error),
      );
    const exit = (code: number) =>
      stop(`the checking thread stopped with code ${code}`);
    thread.on("message", answer).on("error", crash).on("exit", exit);
    if (warm !== undefined) {
      begin();
    }
    thread.postMessage({ source: job.source, path: job.path, only: job.only });
    next();
  };

  return {
    check: (job) =>
      new Promise((done) => {
        waiting.push({ ...job, done });
        next();
      }),
    [Symbol.asyncDispose]: async () => {
      await Promise.all([...all.keys()].map((thread) => thread.terminate()));
      all.clear();
    },
  };
};
