/**
 * Runs model checks on a bounded number of threads, the heaviest waiting one first.
 *
 * @module
 */
import * as NodeWorker from "node:worker_threads";
import * as Model from "./model.ts";

interface Job {
  readonly source: string;
  readonly path: string;
  /** Jobs that weigh more start first. */
  readonly weight: number;
}

/** Checks specs until it is disposed, which stops its threads. */
export interface Pool extends AsyncDisposable {
  readonly check: (job: Job) => Promise<Model.Run>;
}

/** Makes a pool of `size` threads that gives up on a check after `limit` seconds. */
export const make = (size: number, limit: number): Pool => {
  const waiting: Array<Job & { readonly done: (run: Model.Run) => void }> = [];
  const idle: Array<NodeWorker.Worker> = [];
  const all = new Set<NodeWorker.Worker>();

  const start = () => {
    const thread = new NodeWorker.Worker(new URL("./worker.ts", import.meta.url), {
      // Deep specs need the stack tla-ts gives its own threads.
      resourceLimits: { stackSizeMb: 8, maxOldGenerationSizeMb: 4096 },
    });
    all.add(thread);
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
      if (reusable) {
        idle.push(thread);
      } else {
        all.delete(thread);
        void thread.terminate();
      }
      job.done(run);
      next();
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
    const crash = (error: unknown) => stop(String(error));
    const exit = (code: number) =>
      stop(`the checking thread stopped with code ${code}`);
    thread.on("message", answer).on("error", crash).on("exit", exit);
    if (warm !== undefined) {
      begin();
    }
    thread.postMessage({ source: job.source, path: job.path });
    next();
  };

  return {
    check: (job) =>
      new Promise((done) => {
        waiting.push({ ...job, done });
        next();
      }),
    [Symbol.asyncDispose]: async () => {
      await Promise.all([...all].map((thread) => thread.terminate()));
      all.clear();
    },
  };
};
