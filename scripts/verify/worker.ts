/**
 * A thread that checks one spec after another for {@link file://./pool.ts}.
 *
 * tla-ts prepares its runtime once per thread, which can take seconds, and each check
 * after that starts at once.
 *
 * @module
 */
import * as NodeWorker from "node:worker_threads";
import * as Model from "./model.ts";

NodeWorker.parentPort?.on("message", (job: { source: string; path: string }) => {
  void Model.check(job.source, job.path).then((run) =>
    NodeWorker.parentPort?.postMessage(run),
  );
});
