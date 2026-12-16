/**
 * Inserting a cell through a host served over HTTP, while another editor appends to the
 * same notebook.
 */
import * as EditPlan from "@mori/clients/Edit";
import { NotebookSession } from "@mori/clients/Session";
import { assert, describe, it } from "@effect/vitest";
import { Result } from "effect";
import { notebookId, serve } from "../../@mori-clients/tests/fixtures.ts";
import * as Snapshot from "../src/Snapshot.ts";

describe("Notebook.Edit", () => {
  it("guards insertion after the observed last cell when another editor appends", async () => {
    const host = await serve([["anchor", "let a = 1"]]);
    const notebook = host.client.notebook(notebookId);
    const session = new NotebookSession(notebook);
    try {
      const initial = await session.ready;
      const read = Snapshot.read(Snapshot.fromState(initial));
      const plan = (change: EditPlan.Change) => {
        const planned = EditPlan.plan(initial, read, [change]);
        assert.isTrue(Result.isSuccess(planned));
        return Result.isSuccess(planned) ? planned.success.changes : [];
      };
      const anchored = plan({
        kind: "create_cell",
        cell: { id: "anchored", code: "use a" },
        after: "anchor",
      });
      const append = plan({
        kind: "create_cell",
        cell: { id: "append", code: "use a" },
      });
      const peer = await notebook.edit([
        { kind: "create_cell", cell: { id: "peer", code: "" } },
      ]);
      assert.isTrue(peer.ok);

      const rejected = await notebook.edit(anchored);
      assert.isFalse(rejected.ok);
      if (!rejected.ok) {
        assert.strictEqual(rejected.problem.status, 412);
      }
      assert.isTrue((await notebook.edit(append)).ok);
      const updated = await session.waitFor(
        (s) => s.document?.order.includes("append") === true,
      );
      assert.deepStrictEqual(updated.document?.order, ["anchor", "peer", "append"]);
    } finally {
      session.close();
      await host.close();
    }
  });
});
