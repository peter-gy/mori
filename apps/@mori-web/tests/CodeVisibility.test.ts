import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { TipButton, TipButtonEvents } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { RenderFrame } from "../src/components/Media.ts";
import * as CodeVisibility from "../src/views/notebook/CodeVisibility.ts";
import { NotebookView } from "../src/views/notebook/NotebookView.ts";
import { SortCells } from "../src/views/notebook/SortCells.ts";
import { forecast } from "./notebooks.ts";

const props = { host: "py", notebook: "n1", selected: null };
const target = { host: "py", notebook: "n1" };
const sorting = SortCells({ preview: null });
const chart = "<svg><title>Forecast</title></svg>";
const code = (label: string) =>
  HtmlLocator.role("textbox", { name: `Code of ${label}` });

/** The forecast notebook after a run, with `forecast` drawing a chart. */
const ran = (hideCode: (id: string) => boolean = () => false): Snapshot.Snapshot => {
  const base = forecast(["current", "current", "current"]);
  return {
    ...base,
    cells: base.cells.map((cell) => ({
      ...cell,
      config: { ...cell.config, hideCode: hideCode(cell.id) },
      output:
        cell.id === "forecast"
          ? { mimetype: "text/html", data: chart }
          : { mimetype: "text/plain", data: "0.08" },
    })),
  };
};
const cellOf = (snapshot: Snapshot.Snapshot, id: string) => {
  const found = snapshot.cells.find((cell) => cell.id === id);
  assert.isDefined(found);
  return found;
};
const resting = { override: undefined, selected: false, editing: false };

describe("code visibility", () => {
  it("shows a bare value's code and folds a chart's, unless the view says otherwise", () => {
    const snapshot = ran();
    const growth = cellOf(snapshot, "growth");
    const chartCell = cellOf(snapshot, "forecast");

    assert.isTrue(CodeVisibility.codeShown(growth, resting));
    assert.isFalse(CodeVisibility.codeShown(chartCell, resting));
    assert.isTrue(CodeVisibility.codeShown(chartCell, { ...resting, selected: true }));
    assert.isTrue(CodeVisibility.codeShown(chartCell, { ...resting, override: true }));
    assert.isFalse(
      CodeVisibility.codeShown(growth, { ...resting, selected: true, override: false }),
    );
    assert.isTrue(
      CodeVisibility.codeShown(growth, { ...resting, override: false, editing: true }),
    );
    assert.isFalse(
      CodeVisibility.codeShown(
        cellOf(
          ran(() => true),
          "growth",
        ),
        resting,
      ),
    );
  });

  it("writes hide_code only where the setting keeps the code from showing", () => {
    const snapshot = ran((id) => id === "summary");

    assert.deepStrictEqual(
      CodeVisibility.setCode(cellOf(snapshot, "growth"), false, true),
      { hideCode: true, override: false },
    );
    assert.deepStrictEqual(
      CodeVisibility.setCode(cellOf(snapshot, "summary"), true, true),
      { hideCode: false, override: true },
    );
    // A chart folds its code without a setting, so showing it stays in this view.
    assert.deepStrictEqual(
      CodeVisibility.setCode(cellOf(snapshot, "forecast"), true, true),
      { hideCode: undefined, override: true },
    );
    assert.deepStrictEqual(
      CodeVisibility.setCode(cellOf(snapshot, "forecast"), false, true),
      { hideCode: undefined, override: false },
    );
  });

  it("keeps the choice in this view when the host refuses edits", () => {
    const snapshot = ran((id) => id === "summary");

    assert.deepStrictEqual(
      CodeVisibility.setCode(cellOf(snapshot, "growth"), false, false),
      { hideCode: undefined, override: false },
    );
    assert.deepStrictEqual(
      CodeVisibility.setCode(cellOf(snapshot, "summary"), true, false),
      { hideCode: undefined, override: true },
    );
  });

  it("drops an override once the host's setting agrees with it", () => {
    const overrides = new Map([
      ["growth", false],
      ["forecast", true],
    ]);
    const agreed = ran((id) => id === "growth");

    assert.deepStrictEqual(
      [...CodeVisibility.prune(overrides, agreed, null)],
      [["forecast", true]],
    );
    // Selection would reveal the hidden code, so the override still matters.
    assert.deepStrictEqual(
      [...CodeVisibility.prune(overrides, agreed, "growth")],
      [...overrides],
    );
    assert.strictEqual(CodeVisibility.prune(overrides, ran(), null), overrides);
  });
});

describe("showing and hiding code in the notebook", () => {
  it.effect("shows an executed chart's code from its toolbar and hides it again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", ran())
        .expectMount(sorting)
        .expectMount(RenderFrame({ html: chart }))
        .expect(code("forecast"))
        .toBeAbsent()
        .childEmit(TipButton, "code-forecast", TipButtonEvents.Pressed())
        .expect(code("forecast"))
        .toHaveValue("forecast = [growth * month for month in range(12)]")
        .childEmit(TipButton, "code-forecast", TipButtonEvents.Pressed())
        .expect(code("forecast"))
        .toBeAbsent();
      assert.deepStrictEqual(s.pending, []);
    }),
  );

  it.effect("writes hide_code from the eye, and clears it from the eye again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", ran())
        .expectMount(sorting)
        .expectMount(RenderFrame({ html: chart }))
        .childEmit(TipButton, "code-growth", TipButtonEvents.Pressed())
        .expectExact(Notebook.Edit)
        .expect(code("growth"))
        .toBeAbsent();
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        changes: [
          {
            kind: "replace_cell",
            base_etag: "etag-growth = 0.08",
            cell: {
              id: "growth",
              code: "growth = 0.08",
              name: "_",
              config: {
                column: null,
                disabled: false,
                hide_code: true,
                expand_output: false,
              },
            },
          },
        ],
      });
      s.resolve(Notebook.Edit, { document: "doc-2", cells: [] })
        .resolve(Notebook.Save, "doc-2")
        .loaded(
          "notebook",
          ran((id) => id === "growth"),
        )
        .expect(code("growth"))
        .toBeAbsent()
        .childEmit(TipButton, "code-growth", TipButtonEvents.Pressed())
        .expectExact(Notebook.Edit)
        .expect(code("growth"))
        .toHaveValue("growth = 0.08");
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        changes: [
          {
            kind: "replace_cell",
            base_etag: "etag-growth = 0.08",
            cell: {
              id: "growth",
              code: "growth = 0.08",
              name: "_",
              config: {
                column: null,
                disabled: false,
                hide_code: false,
                expand_output: false,
              },
            },
          },
        ],
      });
      s.resolve(Notebook.Edit, { document: "doc-3", cells: [] }).resolve(
        Notebook.Save,
        "doc-3",
      );
    }),
  );

  it.effect("toggles code from the cell's name with H", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);
      const name = HtmlLocator.role("button", { name: "forecast" });

      s.loaded("notebook", ran())
        .expectMount(sorting)
        .expectMount(RenderFrame({ html: chart }))
        .keydown(name, "h")
        .expect(code("forecast"))
        .toHaveValue("forecast = [growth * month for month in range(12)]");
      assert.deepStrictEqual(s.pending, []);
    }),
  );

  it.effect("hides code in this view when the host refuses edits", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", { ...ran(), operations: ["runtime.run"] })
        .expectMount(RenderFrame({ html: chart }))
        .childEmit(TipButton, "code-growth", TipButtonEvents.Pressed())
        .expect(code("growth"))
        .toBeAbsent()
        .childEmit(TipButton, "code-growth", TipButtonEvents.Pressed())
        .expect(code("growth"))
        .toHaveValue("growth = 0.08");
      assert.deepStrictEqual(s.pending, []);
    }),
  );

  it.effect("shows and hides every cell's code from the notebook", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", ran())
        .expectMount(sorting)
        .expectMount(RenderFrame({ html: chart }))
        .click(HtmlLocator.role("button", { name: "Show all code" }))
        .expect(code("forecast"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Hide all code" }))
        .expect(code("growth"))
        .toBeAbsent()
        .expect(code("summary"))
        .toBeAbsent();
      assert.deepStrictEqual(s.pending, []);
    }),
  );
});
