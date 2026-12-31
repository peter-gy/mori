/**
 * Runs chart documents in a sandbox.
 *
 * Each run evaluates both cells of the document it is handed, which is the document as it
 * was when the host accepted the run. The sandbox holds nothing between runs.
 *
 * @module
 */
import { Effect } from "effect";
import * as Backend from "mori/core/Backend";
import * as Ids from "mori/core/Ids";
import type * as Protocol from "mori/core/Protocol";
import { Schemas } from "mori/core/Protocol";
import * as Runner from "mori/core/Runner";
import * as Chart from "./Chart.ts";
import type * as Sandbox from "./Sandbox.ts";

const failed = ({ message }: Sandbox.SourceError): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: {
    kind: "exception",
    message,
    source: "sandbox",
    severity: "error",
    range: null,
    name: "SourceError",
    traceback: null,
    related: [],
  },
});

const skipped: Protocol.ExecutionOutcome = {
  kind: "skipped",
  reason: "upstream-failed",
  message: "The query failed.",
  related: [],
};

export const make = (sandbox: Sandbox.Sandbox): Backend.Make =>
  Effect.fnUntraced(function* ({ report }) {
    const runner = yield* Runner.make({ report });

    const evaluate = Effect.fnUntraced(
      function* ({ runId, document }: Backend.CellRun) {
        const plan = (name: Chart.Cell) => {
          const cell = document.cells.get(Chart.cells[name]);
          return cell === undefined
            ? Effect.die(new Error(`The document has no ${name}`))
            : Effect.succeed({ id: Ids.execution(), cell });
        };
        const query = yield* plan("query");
        const chart = yield* plan("chart");
        yield* report(
          Backend.Event.Planned({
            runId,
            executions: [query, chart].map(({ id, cell }) => ({
              id,
              cellId: cell.id,
              codeFingerprint: cell.code_fingerprint,
            })),
          }),
        );
        const complete = (
          executionId: Protocol.ExecutionId,
          outcome: Protocol.ExecutionOutcome,
          dependsOn: Readonly<Record<string, Protocol.Revision>> = {},
        ) => report(Backend.Event.Completed({ executionId, outcome, dependsOn }));

        yield* report(Backend.Event.Started({ executionId: query.id }));
        const rows = yield* sandbox.query(query.cell.code).pipe(
          Effect.tapError((error) => complete(query.id, failed(error))),
          Effect.tapError(() => complete(chart.id, skipped)),
        );
        yield* report(
          Backend.Event.VariableBound({
            executionId: query.id,
            name: "rows",
            preview: `${rows.length} rows`,
          }),
        );
        yield* complete(query.id, { kind: "succeeded" });

        // Naming the rows the chart was drawn from lets clients tell that it is outdated
        // once the query changes.
        const drawnFrom = { rows: { execution_id: query.id, update: 0 } };
        yield* report(Backend.Event.Started({ executionId: chart.id }));
        const data = yield* sandbox
          .draw(chart.cell.code, rows)
          .pipe(
            Effect.tapError((error) => complete(chart.id, failed(error), drawnFrom)),
          );
        yield* report(
          Backend.Event.OutputDisplayed({
            executionId: chart.id,
            media: { mimetype: "image/svg+xml", data },
          }),
        );
        yield* complete(chart.id, { kind: "succeeded" }, drawnFrom);
      },
      Effect.match({
        onFailure: () => "failed" as const,
        onSuccess: () => "succeeded" as const,
      }),
    );

    return {
      prepare: () => Effect.void,
      start: (runtimeId) => report(Backend.Event.Running({ runtimeId })),
      stop: (runtimeId) =>
        Effect.andThen(runner.halt, report(Backend.Event.Stopped({ runtimeId }))),
      runCells: (run) => runner.accept(run.runId, () => evaluate(run)),
      cancel: (runId) =>
        Effect.suspend(() =>
          runner.active()?.runId === runId ? runner.halt : Effect.void,
        ),
      interrupt: runner.halt,
      forget: () => Effect.void,
    };
  });

/** The cells of a new document. */
export const cells = (
  code: Readonly<Record<Chart.Cell, string>>,
): ReadonlyArray<Protocol.CellInput> => [
  { id: Schemas.CellId.make(Chart.cells.query), code: code.query },
  { id: Schemas.CellId.make(Chart.cells.chart), code: code.chart },
];
