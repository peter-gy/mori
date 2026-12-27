import * as Session from "@mori/clients/Session";
import * as Engines from "../src/Engines.ts";
import { expect, it } from "vite-plus/test";
import { document, open } from "./host.ts";

const watch = (url: string | URL, notebookId: string) =>
  new Session.NotebookSession(
    Session.connect({ url, token: "compose" }).notebook(notebookId),
  );

const segmentsOf = (state: Session.NotebookState, runId: string) =>
  [...state.segments.values()].filter((segment) => segment.run_id === runId);

type Segment = ReturnType<typeof segmentsOf>[number];

/** The states of the executions a segment names, in plan order. */
const statesOf = (state: Session.NotebookState, segment: Segment) =>
  segment.execution_ids.flatMap((id) => state.executions.get(id)?.state ?? []);

/** When the first execution of a segment started and the last one ended. */
const times = (state: Session.NotebookState, segment: Segment | undefined) => {
  const states = segment === undefined ? [] : statesOf(state, segment);

  return {
    started: Math.min(
      ...states.map((own) =>
        own.status === "queued" ? Number.NaN : Date.parse(own.started_at ?? ""),
      ),
    ),
    completed: Math.max(
      ...states.map((own) =>
        own.status === "completed" ? Date.parse(own.completed_at ?? "") : Number.NaN,
      ),
    ),
  };
};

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

      const state = session.state;
      expect(segmentsOf(state, run.id)).toHaveLength(3);
      const byCell = new Map(
        [...state.executions.values()].flatMap((execution) =>
          execution.run_id === run.id ? [[execution.cell_id, execution] as const] : [],
        ),
      );
      const [markdown, sql, js] = segmentsOf(state, run.id).sort(
        (a, b) => times(state, a).started - times(state, b).started,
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
      expect(times(state, js).started).toBeGreaterThanOrEqual(
        times(state, sql).completed,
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

it("cancels the executions of every segment a cancelled run never reached", async () => {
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
        segmentsOf(s, runId).some((segment) =>
          statesOf(s, segment).some(({ status }) => status === "running"),
        ),
      );
      await session.client.cancel({ runId });
      await session.settled(runId);
      const ends = segmentsOf(session.state, runId).map((segment) =>
        statesOf(session.state, segment).map((own) =>
          own.status === "completed"
            ? [own.started_at === null ? "never started" : "started", own.outcome.kind]
            : [own.status],
        ),
      );

      // The segment the cancellation reached and those it never did end cancelled.
      expect(ends).toEqual([
        [["started", "cancelled"]],
        [["never started", "cancelled"]],
        [["never started", "cancelled"]],
      ]);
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
      await session.settled(run.id);
      const { state } = session;
      const [js, lua] = ["js", "lua"].map((engine) =>
        segmentsOf(state, run.id)
          .filter((segment) => segment.engine === engine)
          .map((segment) => times(state, segment)),
      );

      // Lua's first cell waits for nothing that JavaScript binds.
      expect(lua?.[0]?.completed).toBeLessThan(js?.[0]?.completed ?? 0);
      for (const own of [js ?? [], lua ?? []]) {
        for (const [index, segment] of own.slice(1).entries()) {
          expect(segment.started).toBeGreaterThanOrEqual(own[index]?.completed ?? 0);
        }
      }
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);

it("names no engine for the cells of a run that nothing evaluates", async () => {
  const compose = await open({
    "lost.mori": document({
      lost: "%%nope\n1",
      kept: "%%js\nconst kept = 1;",
    }),
  });

  try {
    const nb = await compose.notebook("lost.mori");
    const session = watch(compose.client.url, nb.id);

    try {
      await session.ready;
      await nb.start();
      const run = await nb.run("lost", "kept");
      await session.settled(run.id);
      const engines = segmentsOf(session.state, run.id).map((segment) => [
        segment.execution_ids.map((id) => session.state.executions.get(id)?.cell_id),
        segment.engine,
      ]);

      expect(engines).toContainEqual([["lost"], null]);
      expect(engines).toContainEqual([["kept"], "js"]);
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
});

it("publishes each segment once for its plan and again only for what it read", async () => {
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
      const published: Array<string> = [];
      const stop = session.subscribe((event) => {
        if (event?.event === "mori.segment") {
          published.push(event.data["mori.segment"].id);
        }
      });
      const run = await nb.run("one");
      await session.settled(run.id);
      stop();
      const told = segmentsOf(session.state, run.id).map((segment) => [
        segment.engine,
        statesOf(session.state, segment).map((own) =>
          own.status === "completed" ? own.outcome.kind : own.status,
        ),
        published.filter((id) => id === segment.id).length,
      ]);

      // Only the segment that read a value has more to say after the plan: that the value
      // was staged, and how long it took to load.
      expect(told).toEqual([
        ["sql", ["succeeded"], 1],
        ["js", ["failed"], 3],
        ["sql", ["skipped"], 1],
      ]);
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);

it("names cells that failed without starting in a segment that never began", async () => {
  const compose = await open({
    "twice.mori": document({
      one: "%%sql\nx = 1",
      two: "%%js\nconst x = 2;",
      fine: "%%js\nconst fine = 3;",
    }),
  });

  try {
    const nb = await compose.notebook("twice.mori");
    const session = watch(compose.client.url, nb.id);

    try {
      await session.ready;
      await nb.start();
      const run = await nb.run("one", "two", "fine");
      await session.settled(run.id);
      const { state } = session;
      const ends = segmentsOf(state, run.id).flatMap((segment) =>
        segment.execution_ids.map((id) => {
          const execution = state.executions.get(id);
          const own = execution?.state;

          return [
            execution?.cell_id,
            own?.status === "completed"
              ? { started: own.started_at !== null, outcome: own.outcome.kind }
              : own?.status,
          ];
        }),
      );

      expect(Object.fromEntries(ends)).toEqual({
        fine: { started: true, outcome: "succeeded" },
        one: { started: false, outcome: "failed" },
        two: { started: false, outcome: "failed" },
      });
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);
