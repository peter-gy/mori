import * as Session from "@mori/clients/Session";
import * as Engines from "../src/Engines.ts";
import { expect, it } from "vite-plus/test";
import { document, open } from "./host.ts";

const watch = (url: string | URL, notebookId: string) =>
  new Session.NotebookSession(
    Session.connect({ url, token: "compose" }).notebook(notebookId),
  );

/** When a completed segment began and ended. */
const times = (segment: ReturnType<typeof segmentsOf>[number] | undefined) =>
  segment?.state.status === "completed"
    ? {
        started: Date.parse(segment.state.started_at ?? ""),
        completed: Date.parse(segment.state.completed_at),
      }
    : { started: Number.NaN, completed: Number.NaN };

const segmentsOf = (state: Session.NotebookState, runId: string) =>
  [...state.segments.values()].filter((segment) => segment.run_id === runId);

it("publishes each engine segment of a run with its executions and transfers", async () => {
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
          segmentsOf(s, run.id).every(
            (segment) => segment.state.status === "completed",
          ),
      );
      const byCell = new Map(
        [...state.executions.values()].flatMap((execution) =>
          execution.run_id === run.id ? [[execution.cell_id, execution] as const] : [],
        ),
      );
      const [markdown, sql, js] = segmentsOf(state, run.id).sort(
        (a, b) => times(a).started - times(b).started,
      );

      expect(markdown).toMatchObject({
        engine: "md",
        execution_ids: [byCell.get("note")?.id],
        inputs: [],
      });
      expect(sql).toMatchObject({
        engine: "sql",
        execution_ids: [byCell.get("threshold")?.id],
        inputs: [],
      });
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
      expect(times(js).started).toBeGreaterThanOrEqual(times(sql).completed);
      for (const segment of [markdown, sql, js]) {
        expect(segment?.state).toMatchObject({ outcome: { kind: "succeeded" } });
      }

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
  const compose = await open(
    {
      "hold.mori": document({
        hold: "%%js\nconst hold = await new Promise((resolve) => setTimeout(() => resolve(1), 1500));",
        after: "%%lua\nlocal after = hold + 1",
        tail: "%%js\nconst tail = after + hold;",
      }),
    },
    { engines: [Engines.sql, Engines.js, Engines.lua] },
  );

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
        segmentsOf(s, runId).some((segment) => segment.state.status === "running"),
      );
      await session.client.cancel({ runId });
      await session.settled(runId);
      const state = await session.waitFor((s) =>
        segmentsOf(s, runId).every((segment) => segment.state.status === "completed"),
      );
      const unreached = segmentsOf(state, runId).filter(
        (segment) =>
          segment.state.status === "completed" && segment.state.started_at === null,
      );

      expect(
        unreached.length,
        JSON.stringify(segmentsOf(state, runId)),
      ).toBeGreaterThan(0);
      // The segment the cancellation reached and those it never did end cancelled.
      expect(
        segmentsOf(state, runId).map((segment) =>
          segment.state.status === "completed" ? segment.state.outcome.kind : null,
        ),
      ).toEqual(segmentsOf(state, runId).map(() => "cancelled"));
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);

const pause = (name: string) =>
  `%%js\nconst ${name} = await new Promise((resolve) => setTimeout(() => resolve(1), 700));`;

it("runs a contained engine beside another one, and each one's cells in turn", async () => {
  const compose = await open(
    {
      "wide.mori": document({
        slow: pause("slow"),
        other: "%%lua\nlocal other = 2",
        reader: "%%lua\nlocal reader = slow + other",
        next: pause("next"),
      }),
    },
    { engines: [Engines.sql, Engines.js, Engines.lua] },
  );

  try {
    const nb = await compose.notebook("wide.mori");
    const session = watch(compose.client.url, nb.id);

    try {
      await session.ready;
      await nb.start();
      const run = await nb.run("slow", "other", "reader", "next");
      const state = await session.waitFor((s) => {
        const found = segmentsOf(s, run.id);

        return (
          found.length > 0 &&
          found.every((segment) => segment.state.status === "completed")
        );
      });
      const times = segmentsOf(state, run.id).map(({ engine, state: at }) => ({
        engine,
        from: at.status === "completed" ? Date.parse(at.started_at ?? "") : Number.NaN,
        to: at.status === "completed" ? Date.parse(at.completed_at) : Number.NaN,
      }));
      const [js, lua] = ["js", "lua"].map((engine) =>
        times.filter((segment) => segment.engine === engine),
      );

      // Lua's first cell waits for nothing that JavaScript binds.
      expect(lua?.[0]?.to).toBeLessThan(js?.[0]?.to ?? 0);
      for (const own of [js ?? [], lua ?? []]) {
        for (const [index, segment] of own.slice(1).entries()) {
          expect(segment.from).toBeGreaterThanOrEqual(own[index]?.to ?? 0);
        }
      }
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);

it("ends each segment with the outcome of its own executions", async () => {
  const compose = await open({
    "broken.mori": document({
      one: "%%sql\none = 1",
      broken: '%%js\nconst broken = [{ n: one }];\nthrow new Error("broken");',
      total: "%%sql\nSELECT n FROM broken",
    }),
  });

  try {
    const nb = await compose.notebook("broken.mori");
    const session = watch(compose.client.url, nb.id);

    try {
      await session.ready;
      await nb.start();
      const run = await nb.run("one");
      await session.settled(run.id);
      const outcomes = segmentsOf(session.state, run.id).map((segment) => [
        segment.execution_ids.map(
          (id) => session.state.executions.get(id)?.cell_id ?? null,
        ),
        segment.state.status === "completed" ? segment.state.outcome : null,
      ]);

      expect(outcomes).toEqual([
        [["one"], { kind: "succeeded" }],
        [["broken"], { kind: "failed", message: null }],
        // A skipped cell does not fail its segment, as it does not fail a run.
        [["total"], { kind: "succeeded" }],
      ]);
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);
