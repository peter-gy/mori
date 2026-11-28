import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { document, open } from "./host.ts";

const watch = (url: string | URL, notebookId: string) =>
  new Session.NotebookSession(
    Session.connect({ url, token: "compose" }).notebook(notebookId),
  );

const segmentsOf = (state: Session.NotebookState, runId: string) =>
  [...state.segments.values()].filter((segment) => segment.run_id === runId);

it("publishes each engine segment of a run with its child run and transfers", async () => {
  const compose = await open({
    "tier.mori": document({
      note: "%%md\nTiers follow the threshold.",
      threshold: "%%sql\nthreshold = 500",
      tier: '%%js\nconst tier = threshold > 400 ? "premium" : "standard";',
    }),
  });

  try {
    const nb = await compose.notebook("tier.mori");
    const session = watch(compose.client.url, nb.id);

    try {
      await session.ready;
      await nb.start();
      const run = await nb.run("note", "threshold");
      const settled = await session.settled(run.id);
      expect(settled.state).toMatchObject({ outcome: { kind: "succeeded" } });

      const state = await session.waitFor(
        (s) =>
          segmentsOf(s, run.id).length === 3 &&
          segmentsOf(s, run.id).every((segment) => segment.state === "completed"),
      );
      const byCell = new Map(
        [...state.executions.values()].flatMap((execution) =>
          execution.run_id === run.id ? [[execution.cell_id, execution] as const] : [],
        ),
      );
      const [markdown, sql, js] = segmentsOf(state, run.id).sort(
        (a, b) => Date.parse(a.started_at ?? "") - Date.parse(b.started_at ?? ""),
      );

      expect(markdown).toMatchObject({
        engine: "md",
        child_run_id: null,
        execution_ids: [byCell.get("note")?.id],
        inputs: [],
      });
      expect(sql).toMatchObject({
        engine: "sql",
        execution_ids: [byCell.get("threshold")?.id],
        inputs: [],
      });
      expect(sql?.child_run_id).toEqual(expect.any(String));
      expect(js).toMatchObject({
        engine: "js",
        execution_ids: [byCell.get("tier")?.id],
        inputs: [
          {
            name: "threshold",
            revision: { execution_id: byCell.get("threshold")?.id, update: 0 },
            encoding: "json",
            bytes: 3,
            capture_ms: expect.any(Number),
            materialize_ms: expect.any(Number),
          },
        ],
      });
      expect(js?.child_run_id).not.toBe(sql?.child_run_id);
      expect(Date.parse(js?.started_at ?? "")).toBeGreaterThanOrEqual(
        Date.parse(sql?.completed_at ?? ""),
      );

      // A client that connects later rebuilds the run's lanes from the snapshot.
      const late = watch(compose.client.url, nb.id);
      try {
        const replayed = await late.ready;
        expect(
          segmentsOf(replayed, run.id).map(({ id, engine, inputs }) => ({
            id,
            engine,
            inputs: inputs.length,
          })),
        ).toEqual(
          expect.arrayContaining(
            [markdown, sql, js].map((segment) => ({
              id: segment?.id,
              engine: segment?.engine,
              inputs: segment?.inputs.length,
            })),
          ),
        );
      } finally {
        late.close();
      }

      // A later run replaces every result of the first, which releases it with its segments.
      const next = await nb.run("note", "threshold");
      await session.settled(next.id);
      const released = await session.waitFor((s) => !s.runs.has(run.id));
      expect(segmentsOf(released, run.id)).toEqual([]);
      expect(segmentsOf(released, next.id).map((segment) => segment.engine)).toEqual(
        expect.arrayContaining(["md", "sql", "js"]),
      );
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);

it("completes the segments a cancelled run never reached", async () => {
  const compose = await open({
    "hold.mori": document({
      hold: "%%js\nconst hold = await new Promise((resolve) => setTimeout(() => resolve(1), 1500));",
      after: "%%sql\nafter = 1",
      tail: "%%js\nconst tail = after + hold;",
    }),
  });

  try {
    const nb = await compose.notebook("hold.mori");
    const session = watch(compose.client.url, nb.id);

    try {
      await session.ready;
      await nb.start();
      const submitted = await session.client.run({ cells: [{ id: "tail" }] });
      if (!submitted.ok) {
        throw new Error(submitted.problem.title);
      }
      const runId = submitted.data.id;
      await session.waitFor((s) =>
        segmentsOf(s, runId).some((segment) => segment.state === "running"),
      );
      await session.client.cancel({ runId });
      await session.settled(runId);
      const state = await session.waitFor((s) =>
        segmentsOf(s, runId).every((segment) => segment.state === "completed"),
      );
      const unreached = segmentsOf(state, runId).filter(
        (segment) => segment.started_at === null,
      );

      expect(unreached.length).toBeGreaterThan(0);
      expect(unreached.every((segment) => segment.child_run_id === null)).toBe(true);
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);
