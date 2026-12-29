import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { Menu, MenuEvents, ToastProvider } from "effect/ui/kit";
import { TipButton, TipButtonEvents } from "@mori/design";
import * as EditPlan from "@mori/clients/Edit";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TrackNear } from "@mori/render/Approach";
import { RenderFrame } from "@mori/render/Frame";
import { failure, notice } from "../src/components/Notice.ts";
import { wide } from "../src/components/Frame.ts";
import { Reveal } from "../src/components/Reveal.ts";
import { SaveDecisionProvider, decide } from "../src/components/SaveDecision.ts";
import { KeepCaret } from "../src/views/notebook/Caret.ts";
import { SortCells } from "../src/views/notebook/SortCells.ts";
import { forecast, linkedTier, tier } from "./notebooks.ts";
import { openNotebook } from "./scenes.ts";

const props = { host: "py", notebook: "n1", selected: null };
/** The sorting mount every editable notebook with more than one cell starts. */
const sorting = SortCells({ preview: null });
const target = { host: "py", notebook: "n1" };
const code = (label: string) =>
  HtmlLocator.role("textbox", { name: `Code of ${label}` });
/** The bar at the foot of a compact window, which acts on one cell. */
const dock = (label: string) =>
  HtmlLocator.role("toolbar", { name: `Actions for ${label}` });

/** A live value a running engine declares. */
const binding = (id: string): Snapshot.Binding => ({
  id,
  runtime_id: "rt1",
  revision: 0,
  control: { kind: "boolean" },
  value: true,
});

/** What an engine found in a cell when it read it. */
const finding = (
  severity: "error" | "warning",
  message: string,
): Snapshot.Cell["diagnostics"][number] => ({
  source: "cpp",
  kind: "compile-error",
  severity,
  message,
  range: null,
  related: [],
});

/** The changes of an edit the view sent. */
const sent = (args: unknown) =>
  Schema.decodeUnknownSync(
    Schema.Struct({ target: Notebook.Target, changes: Schema.Array(EditPlan.Change) }),
  )(args);

/** What a host answers an edit of `growth` with. */
const accepted = (etag: string): Notebook.Accepted => ({
  document: "doc-2",
  version: 2,
  cells: [{ id: "growth", etag, version: 2 }],
});

/** What was sent for `growth`: its code, and the etag it replaces. */
const written = (args: unknown) => {
  const { cell, base } = Schema.decodeUnknownSync(
    Schema.Struct({
      cell: Schema.Struct({ id: Schema.String, code: Schema.String }),
      base: Schema.String,
    }),
  )(args);
  return [cell.id, cell.code, base];
};

/** A notebook view whose host takes what it sends as the test says. */
const opened = Effect.map(openNotebook(props), (view) => ({
  ...view,
  s: view.scene,
  /** The code that is out, and the etag it replaces. */
  out: () => {
    view.work.expectExact(Notebook.Write);
    return written(view.work.pending[0]?.command.args);
  },
  /**
   * The host takes the code as `etag`, and the run and the save end with `problems`, of
   * which the app has `told` someone.
   */
  take: (
    etag: string,
    problems: Partial<Notebook.Settled> = {},
    told: () => void = () => {},
  ) => {
    view.work.resolve(Notebook.Write, accepted(etag));
    view.keep();
    view.work.resolve(Notebook.Settle, { run: null, save: null, ...problems });
    told();
    return view.keep();
  },
  refuse: (error: Notebook.OperationFailed) => {
    view.work.fail(Notebook.Write, error).sent(ToastProvider, notice(failure(error)));
    return view.keep();
  },
}));

const stale = (current: string, operation = "notebook.edit") =>
  new Notebook.OperationFailed({
    operation,
    status: 412,
    title: "Precondition failed",
    detail: null,
    cell: "growth",
    current,
    decisions: [],
  });

/** The notebook after someone named the cell `growth`, which gives it a new etag. */
const named = (snapshot: Snapshot.Snapshot): Snapshot.Snapshot => ({
  ...snapshot,
  cells: snapshot.cells.map((cell) =>
    cell.id === "growth" ? { ...cell, name: "rate", etag: "etag-named" } : cell,
  ),
});

describe("NotebookView", () => {
  it.effect("shows linked source health and the latest sample of its source", () =>
    Effect.gen(function* () {
      const linked = linkedTier();
      const { scene: notebook } = yield* openNotebook(props);
      notebook
        .loaded("notebook", linked)
        .expect(Locator.text("pricing.js"))
        .toExist()
        .expect(Locator.text("source-b"))
        .toExist()
        .expect(Locator.text("The source is not connected"))
        .toExist();
    }),
  );

  it.effect("shows the engine a cell names in a composite document alone", () =>
    Effect.gen(function* () {
      const marked = forecast(
        ["current", "current", "current"],
        "a",
        "%%sql\ngrowth = 0.08",
      );
      const composite = yield* openNotebook(props);
      const single = yield* openNotebook(props);

      composite.scene
        .loaded("notebook", { ...marked, composite: true })
        .expectMount(sorting)
        .expect(Locator.text("%%sql"))
        .toExist();
      single.scene
        .loaded("notebook", { ...marked, engine: "sql" })
        .expectMount(sorting)
        .expect(Locator.text("%%sql"))
        .toBeAbsent();
    }),
  );

  it.effect("selects the engine producer from the consumer cell", () =>
    Effect.gen(function* () {
      const { scene } = yield* openNotebook(props);

      scene
        .loaded("notebook", tier())
        .click(HtmlLocator.role("button", { name: "Reads threshold from DuckDB" }))
        .emitted(View.Events.Selected({ cell: "threshold" }));
    }),
  );

  it.effect("sends typed code once and shows it until the host's code arrives", () =>
    Effect.gen(function* () {
      const { s, keep, out, take, drafts } = yield* opened;

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep().keydown(code("growth"), "Enter", { meta: true });
      // The cell is locked while its code is out, so nobody discards what still lands.
      keep()
        .expect(Locator.text("sending…"))
        .toExist()
        .expect(Locator.text("edited here"))
        .toBeAbsent()
        .expect(code("growth"))
        .toHaveAttribute("readonly", "")
        .keydown(code("growth"), "Enter", { meta: true });
      keep().keydown(code("growth"), "Escape");
      keep().childEmit(TipButton, "run-growth", TipButtonEvents.Pressed());
      keep();
      assert.strictEqual(drafts().size, 1);
      assert.deepStrictEqual(out(), ["growth", "growth = 0.12", "etag-growth = 0.08"]);

      take("etag-2")
        .expect(code("growth"))
        .toHaveValue("growth = 0.12")
        // Saving the document formatted the code.
        .loaded(
          "notebook",
          forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.120"),
        )
        .expectExact()
        .expect(code("growth"))
        .toHaveValue("growth = 0.120");
    }),
  );

  it.effect(
    "keeps the etag a draft started from, so a change made elsewhere is a conflict",
    () =>
      Effect.gen(function* () {
        const { s, keep, out, take, refuse } = yield* opened;
        const error = stale("etag-growth = 0.1");

        s.loaded("notebook", forecast(["current", "current", "current"]))
          .expectMount(sorting)
          .type(code("growth"), "growth = 0.12");
        keep()
          .loaded(
            "notebook",
            forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.1"),
          )
          .type(code("growth"), "growth = 0.125");
        keep().keydown(code("growth"), "Enter", { shift: true });
        keep();
        assert.deepStrictEqual(out(), [
          "growth",
          "growth = 0.125",
          "etag-growth = 0.08",
        ]);

        refuse(error)
          .expect(code("growth"))
          .toHaveValue("growth = 0.125")
          .expect(Locator.text("changed elsewhere"))
          .toExist()
          .childEmit(TipButton, "run-growth", TipButtonEvents.Pressed());
        keep();
        assert.deepStrictEqual(out(), [
          "growth",
          "growth = 0.125",
          "etag-growth = 0.1",
        ]);
        take("etag-3");
      }),
  );

  describe("a cell whose settings changed under a draft", () => {
    const live = forecast(["current", "current", "current"]);

    it.effect("takes the draft over the settings it has now", () =>
      Effect.gen(function* () {
        const { s, keep, out, take } = yield* opened;
        s.loaded("notebook", live)
          .expectMount(sorting)
          .type(code("growth"), "growth = 0.125");
        keep()
          .loaded("notebook", named(live))
          .keydown(code("growth"), "Enter", { shift: true });
        keep();
        assert.deepStrictEqual(out(), ["growth", "growth = 0.125", "etag-named"]);
        take("etag-3");
      }),
    );

    it.effect("is no conflict once the page shows them", () =>
      Effect.gen(function* () {
        const { s, keep, refuse } = yield* opened;
        s.loaded("notebook", live)
          .expectMount(sorting)
          .type(code("growth"), "growth = 0.125");
        keep().keydown(code("growth"), "Enter", { shift: true });
        keep();
        refuse(stale("etag-named"))
          .loaded("notebook", named(live))
          .expect(Locator.text("edited here"))
          .toExist()
          .expect(Locator.text("changed elsewhere"))
          .toBeAbsent();
      }),
    );
  });

  it.effect("reports a run that met a changed cell and keeps the peer's source", () =>
    Effect.gen(function* () {
      const { s, keep, take, work } = yield* opened;
      const error = stale("etag-growth = 0.1", "runtime.run");

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep().keydown(code("growth"), "Enter", { shift: true });
      keep().loaded(
        "notebook",
        forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.1"),
      );
      take("etag-2", { run: error }, () => {
        work.sent(ToastProvider, notice(failure(error)));
      })
        .expect(code("growth"))
        .toHaveValue("growth = 0.1");
    }),
  );

  it.effect("shows the host's code when a peer took the sent code back at once", () =>
    Effect.gen(function* () {
      const { s, keep, take } = yield* opened;
      const live = forecast(["current", "current", "current"]);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep().keydown(code("growth"), "Enter", { shift: true });
      keep();
      take("etag-2")
        .expect(code("growth"))
        .toHaveValue("growth = 0.12")
        // Both changes reached the page in one frame, and the cell has its first etag.
        .loaded("notebook", {
          ...live,
          cells: live.cells.map((cell) =>
            cell.id === "growth" ? { ...cell, version: 3 } : cell,
          ),
        })
        .expect(code("growth"))
        .toHaveValue("growth = 0.08");
    }),
  );

  it.effect("says nothing when a later edit overtook the save after a run", () =>
    Effect.gen(function* () {
      const { s, keep, take, work } = yield* opened;

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep().keydown(code("growth"), "Enter", { shift: true });
      keep();
      // The runtime took a while to start, and someone moved a cell meanwhile.
      take("etag-2", { save: stale("doc-3", "notebook.save") }).expectExact();
      work.expectExact();
    }),
  );

  it.effect("asks for the decision a save needs", () =>
    Effect.gen(function* () {
      const { s, keep, take, work } = yield* opened;
      const error = new Notebook.OperationFailed({
        operation: "notebook.save",
        status: 409,
        title: "The file changed outside the host",
        detail: null,
        cell: null,
        current: null,
        decisions: [
          {
            id: "file-changed",
            prompt: "The file changed",
            options: [
              { id: "reload", label: "Reload" },
              { id: "overwrite", label: "Overwrite" },
            ],
          },
        ],
      });

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep().keydown(code("growth"), "Enter", { shift: true });
      keep();
      take("etag-2", { save: error }, () => {
        work.sent(SaveDecisionProvider, decide(target, "doc-2", error));
      });
    }),
  );

  it.effect("runs a cell it has no draft for as it was read", () =>
    Effect.gen(function* () {
      const { s, keep, work } = yield* opened;

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .childEmit(TipButton, "run-growth", TipButtonEvents.Pressed());
      keep();
      work.expectExact(Notebook.Settle);
      assert.deepInclude(work.pending[0]?.command.args, {
        target,
        cells: [{ id: "growth", etag: "etag-growth = 0.08" }],
        document: null,
      });
      work.resolve(Notebook.Settle, { run: null, save: null });
      keep();
    }),
  );

  it.effect("edits a cell whose id names an Object property", () =>
    Effect.gen(function* () {
      const { scene: s, keep } = yield* openNotebook(props);
      const base = forecast(["current", "current", "current"]);
      const ids = ["constructor", "__proto__", "toString"];
      const renamed: Snapshot.Snapshot = {
        ...base,
        cells: base.cells.map((cell, index) => ({
          ...cell,
          id: ids[index] ?? cell.id,
          label: ids[index] ?? cell.label,
          parents: [],
          children: [],
        })),
        edges: [],
      };

      s.loaded("notebook", renamed)
        .expectMount(sorting)
        .expect(code("constructor"))
        .toHaveValue("growth = 0.08")
        .type(code("constructor"), "growth = 0.5");
      keep()
        .expect(code("constructor"))
        .toHaveValue("growth = 0.5")
        .expect(code("__proto__"))
        .toHaveValue("forecast = [growth * month for month in range(12)]");
    }),
  );

  it.effect("renders a host's HTML through the frame mount, never inline", () =>
    Effect.gen(function* () {
      const { scene: s } = yield* openNotebook(props);
      const html = "<p>Total</p><script>parent.document.cookie</script>";
      const base = forecast(["current", "current", "current"]);

      s.loaded("notebook", {
        ...base,
        cells: base.cells.map((cell) =>
          cell.id === "summary"
            ? { ...cell, output: { mimetype: "text/html", data: html } }
            : cell,
        ),
      })
        .expectMount(sorting)
        .expectMount(RenderFrame({ html }))
        .expect(Locator.text("Total"))
        .toBeAbsent();
    }),
  );

  it.effect("mounts editors for later cells once they come near the pane's view", () =>
    Effect.gen(function* () {
      const { scene: s } = yield* openNotebook(props);
      const base = forecast(["current", "current", "current"]);
      const [first] = base.cells;
      const cells = Array.from({ length: 30 }, (_, index) => ({
        ...first,
        id: `c${index}`,
        index,
        label: `c${index}`,
        code: `c${index} = ${index}`,
      }));

      s.loaded("notebook", { ...base, cells, edges: [] })
        .expectMount(TrackNear())
        .expect(code("c3"))
        .toHaveValue("c3 = 3")
        .expect(code("c28"))
        .toBeAbsent()
        .expect(Locator.text("c28 = 28"))
        .toExist()
        .mounted(TrackNear, ["c28"])
        .expect(code("c28"))
        .toHaveValue("c28 = 28")
        .expect(code("c29"))
        .toBeAbsent();
    }),
  );

  it.effect("acts on the cell in hand from one dock in a compact window", () =>
    Effect.gen(function* () {
      const { scene: s } = yield* openNotebook(
        { ...props, selected: "growth" },
        new Map(),
        { ...wide, compact: true },
      );
      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .expectMount(KeepCaret())
        .expectMount(Reveal({ id: "growth" }))
        .expect(dock("growth"))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Run cell" }))
        .toHaveCount(1);
    }),
  );

  it.effect("shows a live value in the cell that defines it, not above the cells", () =>
    Effect.gen(function* () {
      const base = forecast(["current", "current", "current"]);
      const { scene: s } = yield* openNotebook(props);
      const list = HtmlLocator.role("region", { name: "Live bindings" });

      s.loaded("notebook", { ...base, bindings: [binding("growth")] })
        .expectMount(sorting)
        .expect(Locator.attr("class", "nb-bindings"))
        .toHaveCount(1)
        .expect(list)
        .toBeAbsent();
      s.loaded("notebook", { ...base, bindings: [binding("elsewhere")] })
        .expect(Locator.attr("class", "nb-bindings"))
        .toBeAbsent()
        .expect(list)
        .toExist();
    }),
  );

  it.effect("draws from values that stay equal while nothing changes", () =>
    Effect.gen(function* () {
      const { scene: s } = yield* openNotebook({ ...props, selected: "growth" });
      s.loaded("notebook", forecast(["current", "outdated", "failed"]))
        .expectMount(sorting)
        .expectMount(Reveal({ id: "growth" }))
        .expectLazyReused();

      const { scene: composite } = yield* openNotebook(props);
      composite.loaded("notebook", tier()).expectLazyReused();
    }),
  );

  it.effect("honors the author's hidden-code setting before a cell has run", () =>
    Effect.gen(function* () {
      const base = forecast(["unexecuted", "unexecuted", "unexecuted"]);
      const snapshot = {
        ...base,
        cells: base.cells.map((cell) => ({
          ...cell,
          config: { ...cell.config, hideCode: cell.id === "summary" },
        })),
      };
      const { scene: reading } = yield* openNotebook(props);
      reading
        .loaded("notebook", snapshot)
        .expectMount(sorting)
        .expect(code("summary"))
        .toBeAbsent();
      const { scene: selected } = yield* openNotebook({
        ...props,
        selected: "summary",
      });
      selected
        .loaded("notebook", snapshot)
        .expectMount(sorting)
        .expectMount(Reveal({ id: "summary" }))
        .expect(code("summary"))
        .toHaveValue("summary = max(forecast)");
    }),
  );

  it.effect("shows each message of a broken cell once", () =>
    Effect.gen(function* () {
      const base = forecast(["failed", "unexecuted", "unexecuted"]);
      const diagnostics = [
        finding("error", "Use of undeclared identifier 'rate'"),
        finding("error", "Expected ';'"),
        finding("error", "Expected ';'"),
        finding("warning", "Unused variable 'years'"),
      ];
      const { scene } = yield* openNotebook(props);

      scene
        .loaded("notebook", {
          ...base,
          cells: base.cells.map((cell) =>
            cell.id === "growth"
              ? {
                  ...cell,
                  diagnostics,
                  error: { name: null, message: "Use of undeclared identifier 'rate'" },
                }
              : cell.id === "forecast"
                ? { ...cell, diagnostics: [finding("error", "Expected ')'")] }
                : cell,
          ),
        })
        .expectMount(sorting);

      for (const message of [
        "Use of undeclared identifier 'rate'",
        "Expected ';'",
        "Unused variable 'years'",
        // This cell has not run, so only its analysis tells.
        "Expected ')'",
      ]) {
        scene.expect(Locator.text(message)).toHaveCount(1);
      }

      scene
        .childEmit(Menu, "menu-growth", MenuEvents.Picked({ value: "fold" }))
        .expect(Locator.className("nb-error"))
        .toBeAbsent()
        .expect(Locator.text("Use of undeclared identifier 'rate'"))
        .toHaveCount(1);
    }),
  );

  it.effect("selection keeps withheld source unavailable", () =>
    Effect.gen(function* () {
      const base = forecast(["unexecuted", "unexecuted", "unexecuted"]);
      const { scene: selected } = yield* openNotebook({
        ...props,
        selected: "summary",
      });
      selected
        .loaded("notebook", {
          ...base,
          cells: base.cells.map((cell) =>
            cell.id === "summary" ? { ...cell, code: null, body: null } : cell,
          ),
        })
        .expectMount(sorting)
        .expectMount(Reveal({ id: "summary" }))
        .expect(code("summary"))
        .toBeAbsent()
        .expect(Locator.text("The host withholds this cell's source."))
        .toExist();
    }),
  );

  it.effect(
    "reads a rendered output first and shows its code once the cell is selected",
    () =>
      Effect.gen(function* () {
        const html = "<p>Peak growth</p>";
        const base = forecast(["current", "current", "current"]);
        const rendered: Snapshot.Snapshot = {
          ...base,
          cells: base.cells.map((cell) =>
            cell.id === "summary"
              ? { ...cell, output: { mimetype: "text/html", data: html } }
              : cell,
          ),
        };
        const { scene: reading } = yield* openNotebook(props);

        reading
          .loaded("notebook", rendered)
          .expectMount(sorting)
          .expectMount(RenderFrame({ html }))
          .expect(code("summary"))
          .toBeAbsent()
          .expect(code("forecast"))
          .toExist();

        const { scene: selected } = yield* openNotebook({
          ...props,
          selected: "summary",
        });

        selected
          .loaded("notebook", rendered)
          .expectMount(sorting)
          .expectMount(RenderFrame({ html }))
          .expectMount(Reveal({ id: "summary" }))
          .expect(code("summary"))
          .toHaveValue("summary = max(forecast)");
      }),
  );

  it.effect(
    "reveals a folded cell's code on a later selection after H hid it while selected",
    () =>
      Effect.gen(function* () {
        const html = "<p>Peak growth</p>";
        const base = forecast(["current", "current", "current"]);
        const rendered: Snapshot.Snapshot = {
          ...base,
          cells: base.cells.map((cell) =>
            cell.id === "summary"
              ? { ...cell, output: { mimetype: "text/html", data: html } }
              : cell,
          ),
        };
        const name = HtmlLocator.role("button", { name: "summary" });
        const { scene: s } = yield* openNotebook({
          ...props,
          selected: "summary",
        });

        s.loaded("notebook", rendered)
          .expectMount(sorting)
          .expectMount(RenderFrame({ html }))
          .expectMount(Reveal({ id: "summary" }))
          .expect(code("summary"))
          .toHaveValue("summary = max(forecast)")
          .keydown(name, "h")
          .expect(code("summary"))
          .toBeAbsent()
          .click(name)
          .emitted(View.Events.Selected({ cell: null }))
          .props({ ...props, selected: null })
          .expect(code("summary"))
          .toBeAbsent()
          .click(name)
          .emitted(View.Events.Selected({ cell: "summary" }))
          .props({ ...props, selected: "summary" })
          .expectMount(Reveal({ id: "summary" }))
          .expect(code("summary"))
          .toHaveValue("summary = max(forecast)");
      }),
  );

  it.effect("shows hidden code when H is pressed on the cell's eye", () =>
    Effect.gen(function* () {
      const base = forecast(["current", "current", "current"]);
      const snapshot = {
        ...base,
        cells: base.cells.map((cell) => ({
          ...cell,
          config: { ...cell.config, hideCode: cell.id === "summary" },
        })),
      };
      const { scene: s } = yield* openNotebook(props);

      s.loaded("notebook", snapshot)
        .expectMount(sorting)
        .expect(code("summary"))
        .toBeAbsent()
        .keydown(
          Locator.inside(
            Locator.attr("data-cell", "summary"),
            Locator.className("nb-eye"),
          ),
          "h",
        )
        .expect(code("summary"))
        .toHaveValue("summary = max(forecast)")
        .expectExact(Notebook.Edit)
        .resolve(Notebook.Edit, accepted("etag-2"))
        .resolve(Notebook.Save, "doc-2");
    }),
  );

  it.effect(
    "selects a cell from its name, and clears the selection from it again",
    () =>
      Effect.gen(function* () {
        const name = HtmlLocator.role("button", { name: "growth" });
        const { scene: s } = yield* openNotebook(props);

        s.loaded("notebook", forecast(["current", "current", "current"]))
          .expectMount(sorting)
          .click(name)
          .emitted(View.Events.Selected({ cell: "growth" }));

        const { scene: selected } = yield* openNotebook({
          ...props,
          selected: "growth",
        });

        selected
          .loaded("notebook", forecast(["current", "current", "current"]))
          .expectMount(sorting)
          .expectMount(Reveal({ id: "growth" }))
          .expect(name)
          .toHaveAttribute("aria-pressed", "true")
          .click(name)
          .emitted(View.Events.Selected({ cell: null }));
      }),
  );

  describe("drafts", () => {
    const growth = "growth = 0.125";
    const live = forecast(["current", "current", "current"]);
    const without = {
      ...live,
      cells: live.cells.filter((cell) => cell.id !== "growth"),
      edges: [],
    };
    const typed = Effect.gen(function* () {
      const view = yield* opened;
      view.scene
        .loaded("notebook", live)
        .expectMount(sorting)
        .type(code("growth"), growth);
      view.keep();
      return view;
    });
    const offer = Locator.text("growth was deleted elsewhere", { exact: false });

    it.effect("outlive the view they were typed in", () =>
      Effect.gen(function* () {
        const first = yield* typed;
        const { scene } = yield* openNotebook(props, first.drafts());

        scene
          .loaded("notebook", live)
          .expectMount(sorting)
          .expect(code("growth"))
          .toHaveValue(growth)
          .expect(Locator.text("edited here"))
          .toExist();
      }),
    );

    it.effect("offer a deleted cell's code back, and add it as a cell", () =>
      Effect.gen(function* () {
        const { scene, keep, drafts } = yield* openNotebook(props);
        scene
          .loaded("notebook", {
            ...live,
            cells: live.cells.map((cell) => ({
              ...cell,
              name: cell.id,
              config: { ...cell.config, column: 1 },
            })),
          })
          .expectMount(sorting)
          .type(code("growth"), growth);
        keep();
        scene
          .loaded("notebook", without)
          .expect(offer)
          .toExist()
          .click(HtmlLocator.role("button", { name: "Add it back" }))
          .expectExact(Notebook.Edit)
          // Its own edit is out, so the offer waits for the outcome.
          .expect(offer)
          .toBeAbsent();
        assert.deepStrictEqual(sent(scene.pending[0]?.command.args).changes, [
          {
            kind: "create_cell",
            // The cell comes back as it was, apart from its code.
            cell: {
              id: "growth",
              code: growth,
              name: "growth",
              config: {
                column: 1,
                disabled: false,
                hide_code: false,
                expand_output: false,
              },
            },
          },
        ]);
        scene
          .resolve(Notebook.Edit, accepted("etag-new"))
          .emitted(View.Events.Selected({ cell: "growth" }))
          .resolve(Notebook.Save, "doc-2")
          .loaded(
            "notebook",
            forecast(["unexecuted", "current", "current"], "a", growth),
          )
          .expectMount(sorting);
        keep().expect(offer).toBeAbsent();
        assert.strictEqual(drafts().size, 0);
      }),
    );

    it.effect("go when someone discards them", () =>
      Effect.gen(function* () {
        const { scene, keep, drafts } = yield* typed;
        scene
          .loaded("notebook", without)
          .click(HtmlLocator.role("button", { name: "Discard the code" }));
        keep().expect(offer).toBeAbsent();
        assert.strictEqual(drafts().size, 0);
      }),
    );

    it.effect("keep growing while the notebook catches up, and are sent after", () =>
      Effect.gen(function* () {
        const { s, keep, out, refuse } = yield* typed;
        s.loaded("notebook", { ...live, phase: "replay" }).type(
          code("growth"),
          "growth = 0.1259",
        );
        keep().keydown(code("growth"), "Enter", { shift: true });
        keep()
          .expect(code("growth"))
          .toHaveValue("growth = 0.1259")
          .loaded("notebook", live)
          .expectMount(sorting)
          .keydown(code("growth"), "Enter", { shift: true });
        keep();
        assert.deepStrictEqual(out(), [
          "growth",
          "growth = 0.1259",
          "etag-growth = 0.08",
        ]);
        refuse(stale("etag-2"));
      }),
    );
  });
});
