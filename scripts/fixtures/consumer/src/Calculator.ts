/**
 * Serves two documents whose cells are evaluated by a function: `draft`, which clients
 * edit and run, and `published`, which they only read.
 *
 * @module
 */
import { Effect } from "effect";
import * as Backend from "mori/core/Backend";
import * as Host from "mori/core/Host";
import * as Http from "mori/core/Http";
import * as Ids from "mori/core/Ids";
import { Schemas } from "mori/core/Protocol";
import * as Runner from "mori/core/Runner";

/** Answers what a cell shows for its code. */
export type Evaluate = (code: string) => Effect.Effect<string>;

const make = (evaluate: Evaluate): Backend.Make =>
  Effect.fnUntraced(function* ({ report }) {
    const runner = yield* Runner.make({ report });
    const work = Effect.fnUntraced(function* (run: Backend.CellRun) {
      const planned = run.cellIds
        .flatMap((id) => run.document.cells.get(id) ?? [])
        .map((cell) => ({ cell, executionId: Ids.execution() }));
      yield* report(
        Backend.Event.Planned({
          runId: run.runId,
          executions: planned.map(({ cell, executionId }) => ({
            id: executionId,
            cellId: cell.id,
            codeFingerprint: cell.code_fingerprint,
          })),
        }),
      );
      for (const { cell, executionId } of planned) {
        yield* report(Backend.Event.Started({ executionId }));
        const media = { mimetype: "text/plain", data: yield* evaluate(cell.code) };
        yield* report(Backend.Event.OutputDisplayed({ executionId, media }));
        yield* report(
          Backend.Event.Completed({ executionId, outcome: { kind: "succeeded" } }),
        );
      }
      return "succeeded" as const;
    });

    return {
      prepare: () => Effect.void,
      start: (runtimeId) => report(Backend.Event.Running({ runtimeId })),
      stop: (runtimeId) =>
        Effect.andThen(runner.halt, report(Backend.Event.Stopped({ runtimeId }))),
      runCells: (run) => runner.accept(run.runId, () => work(run)),
      cancel: (runId) =>
        Effect.suspend(() =>
          runner.active()?.runId === runId ? runner.halt : Effect.void,
        ),
      interrupt: runner.halt,
      forget: () => Effect.void,
    };
  });

/** Serves the documents on a free port until the scope closes. */
export const serve = Effect.fnUntraced(function* (evaluate: Evaluate, token: string) {
  const host = yield* Host.make();
  const backend = make(evaluate);
  const projectId = Schemas.ProjectId.make("sums");
  yield* host.addProject(
    {
      id: projectId,
      name: "Sums",
      root: null,
      status: "indexed",
      message: null,
      operations: [],
    },
    { backend },
  );
  const document = {
    projectId,
    cells: [{ id: Schemas.CellId.make("sum"), code: "1 + 2" }],
    backend,
  };
  yield* host.registerNotebook({
    ...document,
    id: Schemas.NotebookId.make("draft"),
    name: "Draft",
  });
  yield* host.registerNotebook({
    ...document,
    id: Schemas.NotebookId.make("published"),
    name: "Published",
    operations: [],
  });
  const { url } = yield* Http.serve({ host, token });

  return { host, url };
});
