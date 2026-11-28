/**
 * Snapshots of a small forecasting notebook, `growth → forecast → summary`, in the
 * states a run moves it through.
 *
 * @module
 */
import * as Snapshot from "@mori/view/Snapshot";

type Status = Snapshot.Status;

const cell = (
  id: string,
  index: number,
  code: string,
  links: {
    readonly parents: ReadonlyArray<string>;
    readonly children: ReadonlyArray<string>;
  },
  status: Status,
  execution: string | null,
): Snapshot.Cell => ({
  id,
  index,
  name: "_",
  code,
  body: code.replace(/^%%[^\n]*(?:\n|$)/, ""),
  engine: /^%%(\S+)/.exec(code)?.[1] ?? null,
  config: { column: null, disabled: false, hideCode: false, expandOutput: false },
  etag: `etag-${code}`,
  label: id,
  defs: [id],
  refs: links.parents,
  parents: links.parents,
  children: links.children,
  layer: index,
  cyclic: false,
  diagnostics: [],
  status,
  reason: status === "outdated" ? "edited" : null,
  detail:
    status === "outdated"
      ? id === "growth"
        ? "Cell growth changed since it ran"
        : "growth comes from cell growth, which is outdated: Cell growth changed since it ran"
      : null,
  execution,
  output: null,
  console: [],
  inputs: [],
  error: null,
  startedAt: execution === null ? null : 1000,
  completedAt: execution === null ? null : 1004,
  parameters: Snapshot.parameters(code),
});

/** The notebook with each cell in `statuses`, results from executions named `run`. */
export const forecast = (
  statuses: readonly [Status, Status, Status],
  run = "a",
  growth = "growth = 0.08",
): Snapshot.Snapshot => {
  const execution = (status: Status, id: string) =>
    status === "unexecuted" ? null : `${run}-${id}`;

  return {
    ...Snapshot.empty,
    phase: "live",
    connection: "connected",
    name: "forecast",
    operations: [
      "notebook.edit",
      "notebook.save",
      "runtime.run",
      "runtime.start",
      "runtime.stop",
      "runtime.interrupt",
      "input.reply",
    ],
    document: { etag: "doc-1", orderEtag: "order-1", savedEtag: "doc-1", saved: true },
    cells: [
      cell(
        "growth",
        0,
        growth,
        { parents: [], children: ["forecast"] },
        statuses[0],
        execution(statuses[0], "growth"),
      ),
      cell(
        "forecast",
        1,
        "forecast = [growth * month for month in range(12)]",
        { parents: ["growth"], children: ["summary"] },
        statuses[1],
        execution(statuses[1], "forecast"),
      ),
      cell(
        "summary",
        2,
        "summary = max(forecast)",
        { parents: ["forecast"], children: [] },
        statuses[2],
        execution(statuses[2], "summary"),
      ),
    ],
    edges: [
      { from: "growth", to: "forecast", names: ["growth"], cyclic: false },
      { from: "forecast", to: "summary", names: ["forecast"], cyclic: false },
    ],
  };
};

/** A JavaScript tier that records a read of a DuckDB threshold. */
export function tier(
  sql: Snapshot.Status = "current",
  js: Snapshot.Status = "current",
): Snapshot.Snapshot {
  const cells = [
    cell(
      "threshold",
      0,
      "%%sql\nthreshold = 500",
      { parents: [], children: ["tier"] },
      sql,
      "e-sql",
    ),
    cell(
      "tier",
      1,
      '%%js\nconst tier = threshold > 400 ? "premium" : "standard";',
      { parents: ["threshold"], children: [] },
      js,
      "e-js",
    ),
  ];
  const executions = cells.map((item): Snapshot.Execution => {
    const status =
      item.status === "queued" || item.status === "running" ? item.status : "completed";

    return {
      id: item.execution ?? "",
      cell: item.id,
      run: "r1",
      engine: item.engine,
      status,
      outcome: status === "completed" ? "succeeded" : null,
      createdAt: 1000,
      startedAt: status === "queued" ? null : 1000,
      completedAt: status === "completed" ? 1004 : null,
      reads:
        status !== "completed"
          ? null
          : item.id === "threshold"
            ? []
            : [{ name: "threshold", revision: { execution: "e-sql", update: 3 } }],
    };
  });
  const complete = executions.every((execution) => execution.status === "completed");

  return {
    ...Snapshot.empty,
    phase: "live",
    connection: "connected",
    name: "tier",
    path: "tier.mori",
    composite: true,
    cells,
    edges: [{ from: "threshold", to: "tier", names: ["threshold"], cyclic: false }],
    executions,
    runs: [
      {
        id: "r1",
        origin: "cells",
        cells: ["threshold"],
        status: complete ? "completed" : "running",
        outcome: complete ? "succeeded" : null,
        message: null,
        createdAt: 1000,
        startedAt: 1000,
        completedAt: complete ? 1008 : null,
        executions: ["e-sql", "e-js"],
        segments: executions.map((execution, index) => ({
          id: `s-${execution.engine ?? index}`,
          engine: execution.engine ?? "",
          childRun: execution.status === "queued" ? null : `child-${index}`,
          executions: [execution.id],
          status: execution.status,
          startedAt: execution.startedAt,
          completedAt: execution.completedAt,
          inputs:
            execution.cell === "tier"
              ? [
                  {
                    name: "threshold",
                    revision: { execution: "e-sql", update: 3 },
                    digest: "d1",
                    encoding: "json" as const,
                    bytes: 3,
                    captureMs: 1,
                    materializeMs: execution.status === "completed" ? 2 : null,
                  },
                ]
              : [],
        })),
      },
    ],
  };
}
