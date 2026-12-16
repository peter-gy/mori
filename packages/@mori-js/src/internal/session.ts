/**
 * One JavaScript runtime's session: the worker that holds its namespace, which each
 * execution reaches with its cell compiled to a function.
 *
 * @module
 */
import * as Backend from "@mori/core/Backend";
import * as Cells from "@mori/core/Cells";
import { Effect } from "effect";
import type * as Analysis from "../Analysis.ts";
import { compile } from "./compile.ts";
import * as Engine from "./engine.ts";

const message = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/** The session's view of how an execution in the worker ended. */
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
            range: Cells.lineRange(code, result.line),
          }
        : result,
  });

/** Starts the worker of one runtime, which closing the scope stops. */
export const launch = (context: Cells.Launch<Analysis.Cell>) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        Engine.spawn({
          console: context.console,
          reset: () =>
            context.reset(
              "A cell did not stop within a second of being asked to, so its worker was terminated and the runtime replaced",
            ),
          exit: context.exit,
        }),
      catch: (cause) => new Backend.BackendError({ message: String(cause) }),
    }),
    (engine) => Effect.promise(() => engine.stop()),
  ).pipe(
    Effect.map((engine): Cells.Session<Analysis.Cell> => ({
      run: ({ executionId, token, code, cell, label, inputs, outputs, track }) => {
        if (cell.program === null) {
          return Effect.succeed({ result: { status: "cancelled" }, updated: [] });
        }

        const { source, provide } = compile({
          code,
          cell,
          program: cell.program,
          inputs,
          outputs,
        });

        return Effect.promise(() =>
          engine.run({
            kind: "run",
            executionId,
            run: token,
            source,
            filename: "cell:" + encodeURIComponent(label),
            provide,
            inputs,
            outputs,
            track,
          }),
        ).pipe(Effect.map(done(code)));
      },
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
