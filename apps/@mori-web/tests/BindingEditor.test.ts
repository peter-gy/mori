import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, describe, it } from "@effect/vitest";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import { Effect, Schema } from "effect";
import { NumberControl, NumberControlEvents } from "../src/components/NumberControl.ts";
import { Slider, SliderEvents, valueAt } from "../src/components/Slider.ts";
import { BindingEditor } from "../src/views/inputs/BindingEditor.ts";
import { pass, working } from "./scenes.ts";

const target = { host: "engine", notebook: "game" };
const readCommit = Schema.decodeUnknownSync(
  Schema.Struct({ id: Schema.String, commit: Schema.Json, key: Schema.String }),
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
    awaited: [],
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
    /** The keys of the commits that are out. */
    keys: () => work.pending.map(({ command }) => readCommit(command.args).key),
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
          "value",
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
      const toggle = HtmlLocator.role("switch", { name: "level" });
      const reader = yield* editor({ kind: "boolean" }, true, false);
      reader.s.expect(toggle).toBeDisabled();
      const { s, go, out, take } = yield* editor({ kind: "boolean" }, false);
      s.click(toggle);
      go();
      assert.deepStrictEqual(out(), [commit(3, true)]);
      take(4, true).expect(toggle).toBeChecked();
    }),
  );

  it.effect("sends one value of a drag at a time, and the last one at the end", () =>
    Effect.gen(function* () {
      const { s, go, out, keys, take, work, props } = yield* editor(
        { kind: "number", min: 0, max: 10, step: 1 },
        5,
      );
      const seen = { name: "3", version: 3 };
      const move = (value: number) => {
        s.childEmit(Slider, SliderEvents.Moved({ value, seen }));
        go();
      };

      move(6);
      move(7);
      move(8);
      assert.deepStrictEqual(out(), [commit(3, 6)]);
      const [key = ""] = keys();
      // The host has the first value, and its run is not over.
      take(4, 6);
      s.props({ ...props(4, 6), awaited: [key] });
      go();
      assert.deepStrictEqual(out(), []);
      move(9);
      assert.deepStrictEqual(out(), []);
      // Only the run of someone else goes on, so the value under the finger follows.
      s.props({ ...props(4, 6), awaited: ["somebody-elses-run"] });
      go();
      assert.deepStrictEqual(out(), [commit(4, 9)]);
      const [next = ""] = keys();
      take(5, 9);
      s.props({ ...props(5, 9), awaited: [next] });
      go();
      // Letting go waits for nothing.
      s.childEmit(Slider, SliderEvents.Committed({ value: 10, seen }));
      go();
      assert.deepStrictEqual(out(), [commit(5, 10)]);
      take(6, 10);
      work.expectNone();
    }),
  );

  it.effect("sends no more of a drag once someone else changed the value", () =>
    Effect.gen(function* () {
      const { s, go, out, props, refuse, take, work } = yield* editor(
        { kind: "number", min: 0, max: 10, step: 1 },
        5,
      );
      const seen = { name: "3", version: 3 };
      s.childEmit(Slider, SliderEvents.Moved({ value: 6, seen }));
      go();
      assert.deepStrictEqual(out(), [commit(3, 6)]);
      s.props(props(4, 1));
      refuse();
      s.childEmit(Slider, SliderEvents.Moved({ value: 7, seen }));
      go();
      assert.deepStrictEqual(out(), []);
      s.childEmit(Slider, SliderEvents.Committed({ value: 7, seen }));
      go();
      refuse();

      // The next drag begins at their value and is followed again.
      const theirs = { name: "4", version: 4 };
      s.childEmit(Slider, SliderEvents.Moved({ value: 2, seen: theirs }));
      go();
      assert.deepStrictEqual(out(), [commit(4, 2)]);
      take(5, 2);
      s.childEmit(Slider, SliderEvents.Committed({ value: 2, seen: theirs }));
      go();
      work.expectNone();
    }),
  );
});

it("puts a point of the track on the value's grid", () => {
  const grid = { min: 0.3, max: 1.6, step: 0.02 };
  assert.deepStrictEqual(
    [-1, 0, 0.5, 1, 2].map((at) => valueAt(grid, at)),
    [0.3, 0.3, 0.96, 1.6, 1.6],
  );
  // The last step stays below a bound that is off the grid.
  assert.strictEqual(valueAt({ min: 0, max: 10, step: 3 }, 1), 9);
});
