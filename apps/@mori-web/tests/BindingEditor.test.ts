import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, describe, it } from "@effect/vitest";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import { Effect, Schema } from "effect";
import { NumberControl, NumberControlEvents } from "../src/components/NumberControl.ts";
import { BindingEditor } from "../src/views/inputs/BindingEditor.ts";
import { pass, working } from "./scenes.ts";

const target = { host: "engine", notebook: "game" };
const readCommit = Schema.decodeUnknownSync(
  Schema.Struct({ id: Schema.String, commit: Schema.Json }),
);

/** The live input `level` with `control`, and what the app sends for it. */
const editor = Effect.fnUntraced(function* (
  control: Snapshot.Binding["control"],
  value: Snapshot.Binding["value"],
  writable = true,
) {
  const at = (revision: number, held: Snapshot.Binding["value"]): Snapshot.Binding => ({
    id: "level",
    runtime_id: "rt1",
    revision,
    control,
    value: held,
  });
  const props = (binding: Snapshot.Binding) => ({
    target,
    binding,
    writable,
    ready: true,
  });
  const work = yield* working;
  const scene = yield* HtmlScene.make(BindingEditor, props(at(3, value)));
  const go = () => pass(scene, work);
  return {
    s: go(),
    go,
    work,
    props: (revision: number, held: Snapshot.Binding["value"]) =>
      props(at(revision, held)),
    /** The commits that are out. */
    out: () =>
      work.pending.map(({ command }) => {
        const { id, commit } = readCommit(command.args);
        assert.strictEqual(id, "level");
        return commit;
      }),
    take: (revision: number, held: Snapshot.Binding["value"]) => {
      work.resolve(Notebook.CommitBinding, at(revision, held));
      return go();
    },
    refuse: () => {
      work.fail(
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
      );
      return go();
    },
  };
});
const commit = (revision: number, value: Schema.Json) => ({
  runtime_id: "rt1",
  revision,
  value,
});

describe("Runtime inputs", () => {
  it.effect("validates the JSON draft and applies one revision-checked commit", () =>
    Effect.gen(function* () {
      const { s, go, out, take } = yield* editor({ kind: "json" }, { tiles: [] });
      const field = HtmlLocator.role("textbox", { name: "level" });
      s.type(field, "{").submit(field);
      go()
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Enter a valid JSON value.")
        .type(field, '{"tiles":[2,3]}')
        .submit(field);
      go().submit(field);
      go();
      assert.deepStrictEqual(out(), [commit(3, { tiles: [2, 3] })]);
      take(4, { tiles: [2, 3] });
    }),
  );

  it.effect(
    "keeps the first-keystroke revision and the text when another client changes it",
    () =>
      Effect.gen(function* () {
        const { s, go, props, out, refuse, take } = yield* editor(
          { kind: "text" },
          "First",
        );
        const field = HtmlLocator.role("textbox", { name: "level" });
        s.type(field, "My edit").props(props(4, "Their edit")).submit(field);
        go();
        assert.deepStrictEqual(out(), [commit(3, "My edit")]);
        refuse()
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "Someone else changed this input. Apply again to replace their value, or press Escape to see it.",
          )
          .expect(field)
          .toHaveValue("My edit")
          .submit(field);
        go();
        assert.deepStrictEqual(out(), [commit(4, "My edit")]);
        s.type(field, "Later").keydown(field, "Escape");
        go().expect(field).toHaveValue("My edit");
        take(5, "My edit");
      }),
  );

  it.effect("shows the last of several quick changes and commits it last", () =>
    Effect.gen(function* () {
      const { s, go, out, take, work } = yield* editor(
        { kind: "number", min: 0, max: 10, step: 1 },
        5,
      );
      const settle = (value: number, version: number) => {
        s.childEmit(
          NumberControl,
          "level",
          NumberControlEvents.Committed({
            value,
            seen: { name: String(version), version },
          }),
        );
        go();
      };

      settle(6, 3);
      settle(7, 3);
      settle(8, 3);
      assert.deepStrictEqual(out(), [commit(3, 6)]);
      take(4, 6);
      assert.deepStrictEqual(out(), [commit(4, 8)]);
      take(5, 8);
      work.expectNone();

      // A gesture that began before the last answer goes on from the control's own work.
      settle(9, 4);
      assert.deepStrictEqual(out(), [commit(5, 9)]);
      take(6, 9);
    }),
  );

  it.effect("commits a boolean directly and keeps read-only inputs visible", () =>
    Effect.gen(function* () {
      const checkbox = HtmlLocator.role("checkbox", { name: "level" });
      const reader = yield* editor({ kind: "boolean" }, true, false);
      reader.s.expect(checkbox).toBeDisabled();
      const { s, go, out, take } = yield* editor({ kind: "boolean" }, false);
      s.click(checkbox);
      go();
      assert.deepStrictEqual(out(), [commit(3, true)]);
      take(4, true).expect(checkbox).toBeChecked();
    }),
  );
});
