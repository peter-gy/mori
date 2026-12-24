import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, describe, it } from "@effect/vitest";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import { Effect, Schema } from "effect";
import { NumberControl, NumberControlEvents } from "../src/components/NumberControl.ts";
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

/** The commit a control sent. */
const sent = (args: unknown) =>
  Schema.decodeUnknownSync(Schema.Struct({ commit: Schema.Json }))(args).commit;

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
    "keeps the first-keystroke revision and the text when another client changes it",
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
          .toHaveValue("My edit")
          .submit(field)
          .expectExact(Notebook.CommitBinding);
        assert.deepStrictEqual(sent(scene.pending[0]?.command.args), {
          runtime_id: "rt1",
          revision: 4,
          value: "My edit",
        });
        scene
          .keepPending(Notebook.CommitBinding)
          .type(field, "Later")
          .keydown(field, "Escape")
          .expect(field)
          .toHaveValue("My edit")
          .resolve(Notebook.CommitBinding, {
            ...initial,
            revision: 5,
            value: "My edit",
          });
      }),
  );
  it.effect("shows the last of several quick changes and commits it last", () =>
    Effect.gen(function* () {
      const control = { kind: "number" as const, min: 0, max: 10, step: 1 };
      const scene = yield* editor(control, 5);
      const settle = (value: number, version: number) =>
        scene
          .childEmit(
            NumberControl,
            "level",
            NumberControlEvents.Committed({
              value,
              seen: { name: String(version), version },
            }),
          )
          .keepPending(Notebook.CommitBinding);
      const commit = () => sent(scene.pending[0]?.command.args);
      const taken = (revision: number, value: number): Snapshot.Binding => ({
        id: "level",
        runtime_id: "rt1",
        revision,
        control,
        value,
      });

      settle(6, 3);
      settle(7, 3);
      settle(8, 3).expectExact(Notebook.CommitBinding);
      assert.deepStrictEqual(commit(), { runtime_id: "rt1", revision: 3, value: 6 });
      scene
        .resolve(Notebook.CommitBinding, taken(4, 6))
        .expectExact(Notebook.CommitBinding);
      assert.deepStrictEqual(commit(), { runtime_id: "rt1", revision: 4, value: 8 });
      scene.resolve(Notebook.CommitBinding, taken(5, 8)).expectNone();

      // A gesture that began before the last answer goes on from the control's own work.
      settle(9, 4);
      assert.deepStrictEqual(commit(), { runtime_id: "rt1", revision: 5, value: 9 });
      scene.resolve(Notebook.CommitBinding, taken(6, 9));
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
