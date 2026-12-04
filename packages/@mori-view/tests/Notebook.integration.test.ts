/**
 * Inserting a cell through a host served over HTTP, while another editor appends to the
 * same notebook.
 */
import { NotebookSession } from "@mori/clients/Session";
import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { Schemas } from "@mori/protocol/Schemas";
import { notebookId, serve } from "../../@mori-clients/tests/fixtures.ts";
import * as Notebook from "../src/Notebook.ts";
import * as Snapshot from "../src/Snapshot.ts";

describe("Notebook.Edit", () => {
  it("guards insertion after the observed last cell when another editor appends", async () => {
    const host = await serve([["anchor", "let a = 1"]]);
    const notebook = host.client.notebook(notebookId);
    const session = new NotebookSession(notebook);
    try {
      const initial = Snapshot.fromState(await session.ready);
      const anchored = Notebook.create(initial, "use a", "anchor");
      const append = Notebook.create(initial, "use a", null);
      const peer = await notebook.edit([
        { kind: "create_cell", cell: { id: "peer", code: "" } },
      ]);
      assert.isTrue(peer.ok);

      const submit = (created: Notebook.Created) =>
        notebook.edit(
          Schema.decodeUnknownSync(Schemas.EditRequest)({ changes: created.changes })
            .changes,
        );
      const rejected = await submit(anchored);
      assert.isFalse(rejected.ok);
      if (!rejected.ok) {
        assert.strictEqual(rejected.problem.status, 412);
      }
      assert.isTrue((await submit(append)).ok);
      const updated = await session.waitFor(
        (s) => s.document?.order.includes(append.id) === true,
      );
      assert.deepStrictEqual(updated.document?.order, ["anchor", "peer", append.id]);
    } finally {
      session.close();
      await host.close();
    }
  });
});
