import { Schema } from "effect";
import { Schemas } from "@mori/protocol/Schemas";
import { describe, expect, it } from "@effect/vitest";
import { Links, Segment } from "@mori/protocol/Composite";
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

/** A completed segment of run r1. */
const segment = (
  id: string,
  engine: string,
  executions: ReadonlyArray<string>,
  inputs: ReadonlyArray<unknown> = [],
) =>
  Schema.decodeUnknownSync(Segment)({
    id,
    run_id: "r1",
    engine,
    execution_ids: executions,
    state: {
      status: "completed",
      started_at: "2026-11-27T12:00:01.000Z",
      completed_at: "2026-11-27T12:00:01.010Z",
      outcome: { kind: "succeeded" },
    },
    inputs,
  });

/** The link record of the document `etag` names. */
const links = (etag: string) =>
  Schema.decodeUnknownSync(Links)({
    notebook_id: "n1",
    document_etag: etag,
    host_id: "host-1",
    links: {
      link: {
        locator: "./a.mori",
        grant: null,
        notebook: null,
        status: "unresolved",
        message: null,
        names: {},
      },
    },
  });

describe("Composite notebooks", () => {
  it("derives planned transfers and outdates consumers across different engines", () => {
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
    expect(Composite.plannedTransfers(snapshot).get("tier")?.[0]?.names).toEqual([
      "threshold",
    ]);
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

  it("shows the links of the current document, never those of an earlier one", () => {
    const etag = initial.document?.etag ?? "";

    expect(
      Object.keys(Snapshot.fromState({ ...initial, links: links(etag) }).links),
    ).toEqual(["link"]);
    expect(
      Snapshot.fromState({ ...initial, links: links("an-earlier-etag") }).links,
    ).toEqual({});
  });

  it("reads a run's lanes, engines, and transfers from its reported segments", () => {
    const run = Schema.decodeUnknownSync(Schemas.Run)({
      id: "r1",
      notebook_id: "n1",
      runtime_id: "rt1",
      origin: { kind: "cells", cell_ids: [threshold.id] },
      created_at: "2026-11-27T12:00:01.000Z",
      state: { status: "queued" },
    });
    const moved = {
      name: "threshold",
      revision: { execution_id: sql.id, update: 2 },
      digest: "d1",
      encoding: "json",
      bytes: 3,
      capture_ms: 1,
      materialize_ms: 4,
    };
    // Published out of plan order, as a reconnecting client can receive them.
    const segments = [
      segment("s3", "python", [py.id]),
      segment("s1", "sql", [sql.id]),
      segment("s2", "js", [js.id], [moved]),
    ];
    const snapshot = Snapshot.fromState({
      ...initial,
      runs: new Map([[run.id, run]]),
      segments: new Map(segments.map((item) => [item.id, item])),
    });

    expect(
      snapshot.runs[0]?.segments.map(({ id, engine, executions }) => [
        id,
        engine,
        executions,
      ]),
    ).toEqual([
      ["s1", "sql", ["e-sql"]],
      ["s2", "js", ["e-js"]],
      ["s3", "python", ["e-py"]],
    ]);
    expect(Composite.segmentOf(snapshot, js.id)?.id).toBe("s2");
    expect(Composite.segmentOf(snapshot, js.id)?.state).toEqual({
      status: "completed",
      startedAt: Date.parse("2026-11-27T12:00:01.000Z"),
      completedAt: Date.parse("2026-11-27T12:00:01.010Z"),
      outcome: "succeeded",
    });

    const transfer = {
      name: "threshold",
      revision: { execution: "e-sql", update: 2 },
      digest: "d1",
      encoding: "json",
      bytes: 3,
      captureMs: 1,
      materializeMs: 4,
    };
    expect(Composite.received(snapshot).get("tier")).toEqual([transfer]);
    expect(Composite.received(snapshot).has("summary")).toBe(false);
    expect(
      Composite.lineage(snapshot, py.id).reads.map(({ read, transfer }) => [
        read.name,
        transfer,
      ]),
    ).toEqual([
      ["tier", undefined],
      ["threshold", transfer],
    ]);
  });
});
