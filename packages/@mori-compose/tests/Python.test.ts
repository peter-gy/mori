import { describe, expect, it } from "@effect/vitest";
import { Engines } from "../src/index.ts";
import { data, document, follow, freshness, latest, open, until } from "./host.ts";

/**
 * A marimo checkout at the revision mori vendors. The Python engine runs a stock
 * `marimo edit` from it, so these cases run only where one is configured.
 */
const checkout = process.env["MARIMO_CHECKOUT"];
const live = describe.skipIf(checkout === undefined);
const engines = () => [
  Engines.sql(),
  Engines.python({ checkout: checkout ?? "" }),
  Engines.js(),
];

const chain = document({
  threshold: "%%sql\nthreshold = 500",
  plan: '%%python\nplan = {"threshold": threshold, "tier": "premium" if threshold > 400 else "standard"}\nplan',
  label: "%%js\nconst label = `${plan.tier} from ${plan.threshold}`;",
});

live("a composite notebook with a Python engine", () => {
  it("carries a DuckDB value through Python to JavaScript, outdated after an edit and current after a rerun", async () => {
    const s = await open({ "chain.mori": chain }, { engines: engines() });

    try {
      const notebook = await s.notebook("chain.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);

      await notebook.start();
      await until(() => stream.state.runtime?.state.status === "ready");
      expect(stream.state.runtime?.marimo_version).toMatch(/^\d+\.\d+/);
      expect((await notebook.run("threshold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "label").outcome !== undefined, 30_000);

      const producer = latest(stream.state, "threshold");
      const middle = latest(stream.state, "plan");
      const consumer = latest(stream.state, "label");

      expect(middle.outcome).toEqual({ kind: "succeeded" });
      expect(middle.dependsOn).toEqual({
        threshold: { execution_id: producer.execution?.id, update: 0 },
      });
      expect(consumer.dependsOn).toEqual({
        plan: { execution_id: middle.execution?.id, update: 0 },
      });
      expect(consumer.variables.map((item) => [item.name, item.preview])).toEqual([
        ["label", "'premium from 500'"],
      ]);
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "current"],
          ["plan", "current"],
          ["label", "current"],
        ]),
      );
      await until(() => stream.state.analysis?.cells["label"]?.parents?.length === 1);
      expect(stream.state.analysis?.cells["plan"]?.parents).toEqual(["threshold"]);
      expect(stream.state.analysis?.cells["label"]?.parents).toEqual(["plan"]);

      const edited = await notebook.replace("threshold", "%%sql\nthreshold = 300");

      await until(
        () =>
          stream.state.cells.get("threshold")?.etag === edited.cells["threshold"]?.etag,
      );
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "edited"],
          ["plan", "edited"],
          ["label", "edited"],
        ]),
      );

      expect((await notebook.run("threshold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(
        () => latest(stream.state, "label").execution?.id !== consumer.execution?.id,
      );
      await until(() => latest(stream.state, "label").outcome !== undefined, 30_000);

      const rerun = latest(stream.state, "threshold");
      const replanned = latest(stream.state, "plan");
      const relabelled = latest(stream.state, "label");

      expect(replanned.dependsOn).toEqual({
        threshold: { execution_id: rerun.execution?.id, update: 0 },
      });
      expect(relabelled.dependsOn).toEqual({
        plan: { execution_id: replanned.execution?.id, update: 0 },
      });
      expect(relabelled.variables.map((item) => [item.name, item.preview])).toEqual([
        ["label", "'standard from 300'"],
      ]);
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "current"],
          ["plan", "current"],
          ["label", "current"],
        ]),
      );
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("runs a cell without a marker as Python", async () => {
    const s = await open(
      { "bare.mori": document({ x: "x = 20 + 1", y: "%%js\nconst y = x * 2;" }) },
      { engines: engines() },
    );

    try {
      const notebook = await s.notebook("bare.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("x")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "y").outcome !== undefined, 30_000);
      expect(latest(stream.state, "y").variables.map((item) => item.preview)).toEqual([
        "42",
      ]);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("answers a Python cell's input() through the protocol", async () => {
    const s = await open(
      {
        "ask.mori": document({
          name: '%%python\nname = input("Who is there? ")',
          greeting: '%%js\nconst greeting = "hello " + name;',
        }),
      },
      { engines: engines() },
    );

    try {
      const notebook = await s.notebook("ask.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();

      const run = data(
        await notebook.client.run({
          cells: [{ id: "name", etag: stream.state.cells.get("name")?.etag ?? "" }],
        }),
      ).id;

      await until(() => stream.state.inputs.size > 0, 30_000);

      const [asked] = [...stream.state.inputs.values()];

      expect(asked).toMatchObject({
        prompt: "Who is there? ",
        password: false,
        status: "pending",
        execution_id: latest(stream.state, "name").execution?.id,
      });

      const reply = data(
        await notebook.client.input(
          asked.id,
          { value: "Ada" },
          { idempotencyKey: "r" },
        ),
      );

      expect(reply.status).toBe("answered");
      expect((await notebook.finish(run)).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "greeting").outcome !== undefined, 30_000);
      expect(
        latest(stream.state, "greeting").variables.map((item) => item.preview),
      ).toEqual(["'hello Ada'"]);

      const again = await notebook.client.input(asked.id, { value: "Bob" });

      expect(again.ok ? 200 : again.status).toBe(409);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);
});
