import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, describe, it } from "@effect/vitest";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import { Effect } from "effect";
import { BindingEditor } from "../src/views/inputs/BindingEditor.ts";

const target = { host: "engine", notebook: "game" };
const editor = (
  control: Snapshot.Binding["control"],
  value: Snapshot.Binding["value"],
  writable = true,
) =>
  HtmlScene.make(BindingEditor, {
    target,
    binding: { id: "level", runtime_id: "rt1", revision: 3, control, value },
    writable,
    ready: true,
  });

describe("Runtime inputs", () => {
  it.effect("validates the JSON draft and applies one revision-checked commit", () =>
    Effect.gen(function* () {
      const scene = yield* editor({ kind: "json" }, { tiles: [] });
      const field = HtmlLocator.role("textbox", { name: "level" });
      scene
        .type(field, "{")
        .submit(field)
        .expectNone()
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Enter a valid JSON value.");
      scene
        .type(field, '{"tiles":[2,3]}')
        .submit(field)
        .keepPending(Notebook.CommitBinding)
        .submit(field)
        .expectExact(Notebook.CommitBinding);
      assert.deepStrictEqual(scene.pending[0]?.command.args, {
        target,
        id: "level",
        commit: { runtime_id: "rt1", revision: 3, value: { tiles: [2, 3] } },
      });
      scene.resolve(Notebook.CommitBinding, {
        id: "level",
        runtime_id: "rt1",
        revision: 4,
        control: { kind: "json" },
        value: { tiles: [2, 3] },
      });
    }),
  );
  it.effect(
    "keeps the first-keystroke revision when another client changes a text input",
    () =>
      Effect.gen(function* () {
        const initial: Snapshot.Binding = {
          id: "level",
          runtime_id: "rt1",
          revision: 3,
          control: { kind: "text" },
          value: "First",
        };
        const field = HtmlLocator.role("textbox", { name: "level" });
        const scene = yield* HtmlScene.make(BindingEditor, {
          target,
          binding: initial,
          writable: true,
          ready: true,
        });
        scene
          .type(field, "My edit")
          .props({
            target,
            binding: { ...initial, revision: 4, value: "Their edit" },
            writable: true,
            ready: true,
          })
          .submit(field)
          .expectExact(Notebook.CommitBinding);
        assert.deepStrictEqual(scene.pending[0]?.command.args, {
          target,
          id: "level",
          commit: { runtime_id: "rt1", revision: 3, value: "My edit" },
        });
        scene
          .fail(
            Notebook.CommitBinding,
            new Notebook.OperationFailed({
              operation: "mori.binding.commit",
              status: 412,
              title: "Stale binding",
              detail: null,
              cell: null,
              current: null,
              decisions: [],
            }),
          )
          .expect(field)
          .toHaveValue("Their edit");
      }),
  );
  it.effect("commits a boolean directly and keeps read-only inputs visible", () =>
    Effect.gen(function* () {
      const checkbox = HtmlLocator.role("checkbox", { name: "level" });
      const reader = yield* editor({ kind: "boolean" }, true, false);
      reader.expect(checkbox).toBeDisabled();
      const writer = yield* editor({ kind: "boolean" }, false);
      writer.click(checkbox).expectExact(Notebook.CommitBinding);
      assert.deepStrictEqual(writer.pending[0]?.command.args, {
        target,
        id: "level",
        commit: { runtime_id: "rt1", revision: 3, value: true },
      });
      writer
        .resolve(Notebook.CommitBinding, {
          id: "level",
          runtime_id: "rt1",
          revision: 4,
          control: { kind: "boolean" },
          value: true,
        })
        .expect(checkbox)
        .toBeChecked();
    }),
  );
});
