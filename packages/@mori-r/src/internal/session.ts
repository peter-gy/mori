/**
 * One R runtime's session: the `Rscript` process that holds its namespace, which each
 * execution reaches as the cell's own code.
 *
 * @module
 */
import * as Backend from "@mori/core/Backend";
import type * as Cells from "@mori/core/Cells";
import { Effect } from "effect";
import type * as Analysis from "../Analysis.ts";
import * as Engine from "./engine.ts";

const message = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/** The range of a one-based line of `code`, the last line for one past the end. */
function lineRange(code: string, line: number | null) {
  if (line === null || line < 1) {
    return null;
  }
  const lines = code.split("\n");
  const index = Math.min(line - 1, Math.max(0, lines.length - 1));
  const text = lines[index] ?? "";

  return {
    start: { line: index, character: 0 },
    end: { line: index, character: text.length },
  };
}

/** The session's view of how an execution in the process ended. */
const done =
  (code: string) =>
  ({ result, updated }: Engine.Done): Cells.Done => ({
    updated,
    result:
      result.status === "failed"
        ? {
            status: "failed",
            name: result.name,
            message: result.message,
            traceback: result.traceback,
            range: lineRange(code, result.line),
          }
        : result,
  });

/**
 * Starts the process of one runtime, which closing the scope stops. The process
 * attaches every package the document's `library()` calls name before it reports
 * ready, so a cell that runs alone after a restart finds their functions.
 */
export const launch = (context: Cells.Launch<Analysis.Cell>) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        Engine.spawn(
          {
            console: context.console,
            reset: () =>
              context.reset(
                "A cell did not stop after being interrupted, so its R worker was terminated and the runtime replaced",
              ),
            exit: context.exit,
          },
          [...new Set([...context.cells.values()].flatMap((cell) => cell.attaches))],
        ),
      catch: (cause) => new Backend.BackendError({ message: message(cause) }),
    }),
    (engine) => Effect.promise(() => engine.stop()),
  ).pipe(
    Effect.map((engine): Cells.Session<Analysis.Cell> => ({
      version: engine.version,
      run: ({ executionId, token, code, cell, inputs, outputs, track }) =>
        cell.text === null
          ? Effect.succeed({ result: { status: "cancelled" }, updated: [] })
          : Effect.promise(() =>
              engine.run({
                kind: "run",
                executionId,
                run: token,
                source: cell.text ?? "",
                inputs,
                outputs,
                track,
              }),
            ).pipe(Effect.map(done(code))),
      load: ({ executionId, token, name, text }) =>
        Effect.promise(() =>
          engine.run({ kind: "load", executionId, run: token, name, text }),
        ).pipe(Effect.map(done(""))),
      export: ({ executionId, token, name, limit }) =>
        Effect.promise(() =>
          engine.run({ kind: "export", executionId, run: token, name, limit }),
        ).pipe(Effect.map(done(""))),
      assign: (name, text) => Effect.sync(() => engine.assign(name, text)),
      forget: (names) => Effect.sync(() => engine.forget(names)),
      read: (name, revision, accept) =>
        Effect.tryPromise({
          try: () => engine.read(name, revision.execution_id, revision.update, accept),
          catch: (cause) => new Backend.BackendError({ message: message(cause) }),
        }),
      interrupt: Effect.sync(() => engine.interrupt()),
      cancel: (token) => Effect.sync(() => engine.cancel(token)),
    })),
  );
