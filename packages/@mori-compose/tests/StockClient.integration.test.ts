import { describe, expect, it } from "@effect/vitest";
import { data, document, follow, freshness, latest, open, until } from "./host.ts";

const tier = document({
  threshold: "%%sql\nthreshold = 500",
  tier: '%%js\nconst tier = threshold > 400 ? "premium" : "standard";',
});

describe("a stock client of a composite notebook", () => {
  it("sees a JavaScript consumer go outdated after its DuckDB producer is edited and current after it runs again", async () => {
    const s = await open({ "tier.mori": tier });

    try {
      const notebook = await s.notebook("tier.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();

      const first = await notebook.run("threshold");

      expect(first.state).toMatchObject({
        status: "completed",
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "tier").outcome !== undefined);

      const producer = latest(stream.state, "threshold");
      const consumer = latest(stream.state, "tier");

      expect(consumer.outcome).toEqual({ kind: "succeeded" });
      expect(consumer.dependsOn).toEqual({
        threshold: { execution_id: producer.execution?.id, update: 0 },
      });
      expect(consumer.variables.map((item) => [item.name, item.preview])).toEqual([
        ["tier", "'premium'"],
      ]);
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "current"],
          ["tier", "current"],
        ]),
      );
      await until(() => stream.state.analysis?.cells["tier"]?.parents?.length === 1);
      expect(stream.state.analysis?.cells["tier"]?.parents).toEqual(["threshold"]);

      const before = (await notebook.client.edit([])).ok;
      expect(before).toBe(true);
      const old = stream.state.cells.get("threshold")?.etag ?? "";
      const edited = await notebook.replace("threshold", "%%sql\nthreshold = 300");

      await until(
        () =>
          stream.state.cells.get("threshold")?.etag === edited.cells["threshold"]?.etag,
      );
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "edited"],
          ["tier", "edited"],
        ]),
      );

      const refused = await notebook.client.run({
        cells: [{ id: "threshold", etag: old }],
      });

      expect(refused.ok ? 200 : refused.status).toBe(412);

      const second = await notebook.run("threshold");

      expect(second.state).toMatchObject({ outcome: { kind: "succeeded" } });
      await until(
        () => latest(stream.state, "tier").execution?.id !== consumer.execution?.id,
      );
      await until(() => latest(stream.state, "tier").outcome !== undefined);

      const rerun = latest(stream.state, "threshold");
      const reread = latest(stream.state, "tier");

      expect(reread.dependsOn).toEqual({
        threshold: { execution_id: rerun.execution?.id, update: 0 },
      });
      expect(reread.variables.map((item) => [item.name, item.preview])).toEqual([
        ["tier", "'standard'"],
      ]);
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "current"],
          ["tier", "current"],
        ]),
      );

      const fresh = follow(notebook.client);

      await until(() => fresh.state.ready);
      expect(freshness(fresh.state)).toEqual(freshness(stream.state));
      fresh.close();
      stream.close();
    } finally {
      await s.close();
    }
  }, 60_000);

  it("answers runtime.execute with 501", async () => {
    const s = await open({ "tier.mori": tier });

    try {
      const notebook = await s.notebook("tier.mori");

      await notebook.start();
      const reply = await notebook.client.execute({ code: "1" });

      expect(reply.ok ? 202 : reply.status).toBe(501);
      expect(data(await notebook.client.stop()).state.status).toBe("stopping");
    } finally {
      await s.close();
    }
  }, 60_000);
});
