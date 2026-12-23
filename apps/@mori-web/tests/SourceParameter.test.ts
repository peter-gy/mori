import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, describe, it } from "@effect/vitest";
import * as Notebook from "@mori/view/Notebook";
import { Effect } from "effect";
import { SourceParameter } from "../src/views/inputs/SourceParameter.ts";
import { forecast } from "./notebooks.ts";

const target = { host: "example", notebook: "n1" };
const props = (code: string) => {
  const cell = forecast(["unexecuted", "unexecuted", "unexecuted"], "a", code).cells[0];
  const parameter = cell?.parameters[0];
  if (cell === undefined || parameter === undefined) {
    throw new Error("Expected a source parameter");
  }
  return {
    target,
    cell,
    parameter,
    writable: true,
    ready: true,
    run: true,
    save: true,
  };
};

describe("SourceParameter", () => {
  it.effect("runs and saves the accepted source revision", () =>
    Effect.gen(function* () {
      const input = props("%%sql\ngrowth = 0.08");
      const s = yield* HtmlScene.make(SourceParameter, input);
      const increase = HtmlLocator.role("button", { name: "Increase growth" });

      s.click(increase).expectExact(Notebook.Edit).expect(increase).toBeDisabled();
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        read: { cells: { growth: input.cell.etag }, order: null, appConfig: null },
        changes: [
          { kind: "set_parameter", cell: "growth", name: "growth", value: 0.088 },
        ],
      });
      s.resolve(Notebook.Edit, {
        cells: [{ id: "growth", etag: "etag-2" }],
        document: "doc-2",
      }).expectExact(Notebook.Run);
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        cells: [{ id: "growth", etag: "etag-2" }],
      });
      s.resolve(Notebook.Run, "r2")
        .expectExact(Notebook.Save)
        .resolve(Notebook.Save, "doc-2");
    }),
  );

  it.effect("keeps the text draft's source etag through a peer edit", () =>
    Effect.gen(function* () {
      const input = props('%%sql\nregion = "EMEA"');
      const s = yield* HtmlScene.make(SourceParameter, input);
      const field = HtmlLocator.role("textbox", { name: "region" });
      const peer = props('%%sql\nregion = "EU"');

      s.type(field, "O'Brien").props(peer).submit(field).expectExact(Notebook.Edit);
      // The draft started from the input's etag, so the peer's edit is a conflict.
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        read: { cells: { growth: input.cell.etag }, order: null, appConfig: null },
        changes: [
          { kind: "set_parameter", cell: "growth", name: "region", value: "O'Brien" },
        ],
      });
      s.fail(
        Notebook.Edit,
        new Notebook.OperationFailed({
          operation: "notebook.edit",
          status: 412,
          title: "Precondition failed",
          detail: null,
          cell: peer.cell.id,
          current: peer.cell.etag,
          decisions: [],
        }),
      )
        .expect(field)
        .toHaveValue("EU")
        .expect(HtmlLocator.role("alert"))
        .toHaveText("This cell changed. Try again using its latest value.");
    }),
  );

  it.effect(
    "uses document edits for booleans even when run and save are unavailable",
    () =>
      Effect.gen(function* () {
        const input = props("%%sql\nenabled = True");
        const s = yield* HtmlScene.make(SourceParameter, {
          ...input,
          run: false,
          save: false,
        });
        s.click(HtmlLocator.role("checkbox", { name: "enabled" })).expectExact(
          Notebook.Edit,
        );
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          target,
          read: { cells: { growth: input.cell.etag }, order: null, appConfig: null },
          changes: [
            { kind: "set_parameter", cell: "growth", name: "enabled", value: false },
          ],
        });
        s.resolve(Notebook.Edit, {
          cells: [{ id: "growth", etag: "etag-2" }],
          document: "doc-2",
        }).expectNone();
      }),
  );

  it.effect("saves an edit to a manual cell without running it", () =>
    Effect.gen(function* () {
      const input = props("%%hurl\nquantity = 3");
      const s = yield* HtmlScene.make(SourceParameter, {
        ...input,
        cell: { ...input.cell, manual: true },
      });

      s.click(HtmlLocator.role("button", { name: "Increase quantity" })).expectExact(
        Notebook.Edit,
      );
      s.resolve(Notebook.Edit, {
        cells: [{ id: "growth", etag: "etag-2" }],
        document: "doc-2",
      })
        .expectExact(Notebook.Save)
        .resolve(Notebook.Save, "doc-2")
        .expectNone();
    }),
  );

  it.effect("keeps typed text and its field while the notebook catches up", () =>
    Effect.gen(function* () {
      const input = props("%%sql\nregion = 'EU'");
      const s = yield* HtmlScene.make(SourceParameter, input);
      const field = HtmlLocator.role("textbox", { name: "region" });

      s.type(field, "US")
        .props({ ...input, ready: false })
        .expect(field)
        .toHaveValue("US")
        .expect(field)
        .toHaveAttributes({ disabled: false })
        .submit(field)
        .expectNone()
        .props(input)
        .submit(field)
        .expectExact(Notebook.Edit)
        .resolve(Notebook.Edit, { cells: [], document: "doc-2" })
        .resolve(Notebook.Save, "doc-2");
    }),
  );
});
