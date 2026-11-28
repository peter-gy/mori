import { Schema } from "effect";
import { Schemas } from "@mori/protocol/Schemas";
import { describe, expect, it } from "@effect/vitest";
import * as Composite from "../src/Composite.ts";
import * as Snapshot from "../src/Snapshot.ts";
import { bound, cell, ran, state } from "./fixtures.ts";

const threshold = cell("threshold", "%%sql\nthreshold = 500");
const tier = cell("tier", "%%js\nconst tier = threshold;");
const summary = cell("summary", "summary = tier");
const sql = ran("e-sql", threshold);
const js = ran("e-js", tier, { threshold: { execution_id: sql.id, update: 2 } });
const py = ran("e-py", summary, { tier: { execution_id: js.id, update: 0 } });
const initial = state({
  cells: [threshold, tier, summary],
  graph: {
    threshold: { defs: ["threshold"], refs: [] },
    tier: { defs: ["tier"], refs: ["threshold"] },
    summary: { defs: ["summary"], refs: ["tier"] },
  },
  executions: [sql, js, py],
  variables: [
    bound("threshold", sql.id, 2),
    bound("tier", js.id),
    bound("summary", py.id),
  ],
});

describe("Composite notebooks", () => {
  it("derives handoffs and outdates consumers across different engines", () => {
    const changed = cell("threshold", "%%sql\nthreshold = 350");
    const snapshot = Snapshot.fromState({
      ...initial,
      cells: new Map([...initial.cells, [threshold.id, changed]]),
    });

    expect(snapshot.cells.map(({ engine, status }) => [engine, status])).toEqual([
      ["sql", "outdated"],
      ["js", "outdated"],
      ["python", "outdated"],
    ]);
    expect(Composite.handoffs(snapshot).get("tier")?.[0]?.names).toEqual(["threshold"]);
  });

  it("uses the revision the consumer read even after the producer's engine changes", () => {
    const project = Snapshot.projector();
    project(initial);
    const edited = cell("threshold", "%%js\nconst threshold = 600;");
    const replacement = ran("e-new", edited);
    const changed = {
      ...initial,
      cells: new Map([...initial.cells, [threshold.id, edited]]),
      executions: new Map(
        [replacement, js, py].map((execution) => [execution.id, execution]),
      ),
      variables: new Map(
        [bound("threshold", replacement.id)].map((item) => [item.id, item]),
      ),
    };
    const after = project(changed);
    const { reads } = Composite.lineage(after, py.id);

    expect(
      reads.map(({ consumer, producer, read, depth }) => ({
        reader: consumer.engine,
        source: producer?.engine,
        revision: read.revision,
        depth,
      })),
    ).toEqual([
      {
        reader: "python",
        source: "js",
        revision: { execution: "e-js", update: 0 },
        depth: 0,
      },
      {
        reader: "js",
        source: "sql",
        revision: { execution: "e-sql", update: 2 },
        depth: 1,
      },
    ]);
    const { reads: reconnected } = Composite.lineage(
      Snapshot.fromState(changed),
      js.id,
    );
    expect(reconnected[0]?.read.revision).toEqual({ execution: "e-sql", update: 2 });
    expect(reconnected[0]?.producer).toBeUndefined();
  });

  it("keeps two visits to the same engine distinct on a run timeline", () => {
    const report = cell("report", "%%sql\nreport = 10");
    const total = cell("total", "%%sql\ntotal = 20");
    const run = Schema.decodeUnknownSync(Schemas.Run)({
      id: "r1",
      notebook_id: "n1",
      runtime_id: "rt1",
      origin: { kind: "cells", cell_ids: [threshold.id] },
      created_at: "2026-11-27T12:00:01.000Z",
      state: { status: "queued" },
    });
    const snapshot = Snapshot.fromState({
      ...initial,
      cells: new Map([...initial.cells, [report.id, report], [total.id, total]]),
      runs: new Map([[run.id, run]]),
      executions: new Map(
        [sql, js, py, ran("e-report", report), ran("e-total", total)].map(
          (execution) => [execution.id, execution],
        ),
      ),
    });
    const ordered = (snapshot.runs[0]?.executions ?? []).flatMap((id) =>
      snapshot.executions.filter((execution) => execution.id === id),
    );

    expect(
      Composite.engineGroups(ordered).map(({ engine, executions }) => [
        engine,
        executions.map(({ id }) => id),
      ]),
    ).toEqual([
      ["sql", ["e-sql"]],
      ["js", ["e-js"]],
      ["python", ["e-py"]],
      ["sql", ["e-report", "e-total"]],
    ]);
  });
});
