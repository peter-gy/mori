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
  // Code that a test passes in place of its first is a later revision.
  version: id === "growth" && code !== "growth = 0.08" ? 2 : 1,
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
  residency: execution === null ? null : "live",
  needsRun: status === "outdated" || status === "unexecuted" || status === "cancelled",
  detail:
    status === "outdated"
      ? id === "growth"
        ? "Cell growth changed since it ran"
        : "growth comes from cell growth, which is outdated: Cell growth changed since it ran"
      : status === "cancelled"
        ? "It was cancelled before it finished"
        : null,
  ended: null,
  execution,
  output: null,
  console: [],
  inputs: [],
  error: null,
  startedAt: execution === null ? null : 1000,
  completedAt: execution === null ? null : 1004,
  ...syntax(code),
  waitsFor: null,
  stale: status === "outdated" || status === "unexecuted" || status === "cancelled",
});

/** The literal a host declares for `written`, a number, quoted text, or a Python boolean. */
const literalOf = (written: string): Snapshot.Parameter["literal"] | undefined =>
  /^-?[\d.]+$/.test(written)
    ? { kind: "number", value: Number(written), integer: !written.includes(".") }
    : /^(["']).*\1$/.test(written)
      ? {
          kind: "text",
          value: written.slice(1, -1),
          quote: written.startsWith("'") ? "'" : '"',
        }
      : written === "True" || written === "False"
        ? { kind: "boolean", value: written === "True", spelling: ["False", "True"] }
        : undefined;

/**
 * The parameter a cell whose last line is `name = literal` declares, after an optional
 * engine marker, as a host would describe it.
 */
const syntax = (
  code: string,
): Pick<Snapshot.Cell, "language" | "parameters" | "sql" | "manual"> => {
  const lines = code.split("\n");
  const line = lines.length - 1;
  const [, name, written] = /^(\w+) = (.+)$/.exec(lines[line] ?? "") ?? [];
  const literal = written === undefined ? undefined : literalOf(written);

  return {
    language: "python",
    parameters:
      name === undefined || written === undefined || literal === undefined
        ? []
        : [
            {
              name,
              range: {
                start: { line, character: name.length + 3 },
                end: { line, character: name.length + 3 + written.length },
              },
              literal,
            },
          ],
    sql: null,
    manual: false,
  };
};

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
    document: {
      etag: "doc-1",
      version: growth === "growth = 0.08" ? 1 : 2,
      order: ["growth", "forecast", "summary"],
      orderEtag: "order-1",
      savedEtag: "doc-1",
      saved: true,
    },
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

/** The state of a segment that evaluated `execution` alone. */
const segmentState = (execution: Snapshot.Execution): Snapshot.SegmentState =>
  execution.status === "queued"
    ? { status: "queued" }
    : execution.status === "running"
      ? { status: "running", startedAt: execution.startedAt ?? 0 }
      : {
          status: "completed",
          startedAt: execution.startedAt,
          completedAt: execution.completedAt ?? 0,
          outcome: "succeeded",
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
          executions: [execution.id],
          state: segmentState(execution),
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

const sample = (update: number, source: string) => ({
  local_revision: { execution_id: "e-sql", update },
  source_revision: { execution_id: source, update: 0 },
  digest: "digest",
  capture: "sample" as const,
  captured_at: "2026-11-20T12:00:00Z",
  ancestry: [
    {
      host_id: null,
      notebook_id: "n-source",
      cell_id: "rate",
      name: "rate",
      locator: "/work/pricing.js",
    },
  ],
  depth: 1,
});

/** {@link tier} whose threshold comes from a linked notebook that is gone. */
export const linkedTier = (): Snapshot.Snapshot => ({
  ...tier(),
  links: {
    threshold: {
      locator: "js:../pricing.js",
      grant: "finance",
      notebook: { id: "n-source", name: "pricing", path: "pricing.js" },
      status: "disconnected",
      message: "The source is not connected",
      names: {
        threshold: {
          source: "rate",
          state: "held",
          freshness: "unknown",
          samples: [sample(3, "source-a"), sample(4, "source-b")],
        },
      },
    },
  },
});
