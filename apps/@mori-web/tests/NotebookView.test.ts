import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { ToastProvider } from "effect/ui/kit";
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
import { Reveal } from "../src/components/Reveal.ts";
import { SaveDecisionProvider, decide } from "../src/components/SaveDecision.ts";
import { SortCells } from "../src/views/notebook/SortCells.ts";
import { VariablesView } from "../src/views/variables/VariablesView.ts";
import { forecast, tier } from "./notebooks.ts";
import { openNotebook } from "./scenes.ts";

const props = { host: "py", notebook: "n1", selected: null };
/** The sorting mount every editable notebook with more than one cell starts. */
const sorting = SortCells({ preview: null });
const target = { host: "py", notebook: "n1" };
const code = (label: string) =>
  HtmlLocator.role("textbox", { name: `Code of ${label}` });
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

/** The edit of `growth` to `growth = 0.125`, against `base`. */
const edit = (base: string) => ({
  target,
  changes: [
    {
      kind: "replace_cell" as const,
      cell: { id: "growth", code: "growth = 0.125" },
      base_etag: base,
    },
  ],
});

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

const sample = (update: number, source: string) => ({
  local_revision: { execution_id: "e-sql", update },
  source_revision: { execution_id: source, update: 0 },
  digest: "digest",
  capture: "sample" as const,
  captured_at: "2026-11-20T12:00:00Z",
  ancestry: [
    {
      host_id: null,
      notebook_id: "n-source",
      cell_id: "rate",
      name: "rate",
      locator: "/work/pricing.js",
    },
  ],
  depth: 1,
});

describe("NotebookView", () => {
  it.effect(
    "shows linked source health and the sampled revision each consumer read",
    () =>
      Effect.gen(function* () {
        const linked: Snapshot.Snapshot = {
          ...tier(),
          links: {
            threshold: {
              locator: "js:../pricing.js",
              grant: "finance",
              notebook: { id: "n-source", name: "pricing", path: "pricing.js" },
              status: "disconnected",
              message: "The source is not connected",
              names: {
                threshold: {
                  source: "rate",
                  state: "held",
                  freshness: "unknown",
                  samples: [sample(3, "source-a"), sample(4, "source-b")],
                },
              },
            },
          },
        };
        const { scene: notebook } = yield* openNotebook(props);
        notebook
          .loaded("notebook", linked)
          .expect(Locator.text("pricing.js"))
          .toExist()
          .expect(Locator.text("source-b"))
          .toExist()
          .expect(Locator.text("The source is not connected"))
          .toExist();
        const variables = yield* HtmlScene.make(VariablesView, {
          ...props,
          selected: "tier",
        });
        variables
          .loaded("notebook", linked)
          .expect(Locator.text("source-a"))
          .toExist()
          .expect(Locator.text("finance · disconnected", { exact: false }))
          .toExist();
      }),
  );

  it.effect("shows the engine a composite cell names", () =>
    Effect.gen(function* () {
      const { scene: s } = yield* openNotebook(props);

      s.loaded(
        "notebook",
        forecast(["current", "current", "current"], "a", "%%sql\ngrowth = 0.08"),
      )
        .expectMount(sorting)
        .expect(Locator.text("%%sql"))
        .toExist();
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

  it.effect("admits the exact edited revision before a save can format it", () =>
    Effect.gen(function* () {
      const { scene: s, keep } = yield* openNotebook(props);

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep()
        .keydown(code("growth"), "Enter", { shift: true })
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(sent(s.pending[0]?.command.args), {
        target,
        changes: [
          {
            kind: "replace_cell",
            cell: { id: "growth", code: "growth = 0.12" },
            base_etag: "etag-growth = 0.08",
          },
        ],
      });

      s.resolve(Notebook.Edit, accepted("etag-2"));
      keep().expectExact(Notebook.Run);
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        cells: [{ id: "growth", etag: "etag-2" }],
      });
      s.resolve(Notebook.Run, "r1").expectExact(Notebook.Save);
      assert.deepStrictEqual(s.pending[0]?.command.args, { target, etag: "doc-2" });
      s.expect(code("growth"))
        .toHaveValue("growth = 0.12")
        .loaded(
          "notebook",
          forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.120"),
        )
        .resolve(Notebook.Save, "doc-3")
        .expectExact()
        .expect(code("growth"))
        .toHaveValue("growth = 0.120");
    }),
  );

  it.effect("sends one edit and one run while submission is pending", () =>
    Effect.gen(function* () {
      const { scene: s, keep } = yield* openNotebook(props);

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep()
        .keydown(code("growth"), "Enter", { meta: true })
        .keepPending(Notebook.Edit)
        .keydown(code("growth"), "Enter", { meta: true })
        .childEmit(TipButton, "run-growth", TipButtonEvents.Pressed())
        .expectExact(Notebook.Edit)
        .resolve(Notebook.Edit, accepted("etag-2"));
      keep()
        .keepPending(Notebook.Run)
        .loaded(
          "notebook",
          forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.12"),
        )
        .keydown(code("growth"), "Enter", { meta: true })
        .childEmit(TipButton, "run-growth", TipButtonEvents.Pressed())
        .expectExact(Notebook.Run)
        .resolve(Notebook.Run, "r1")
        .expectExact(Notebook.Save)
        .resolve(Notebook.Save, "doc-2");
    }),
  );

  it.effect(
    "keeps the etag a draft started from, so a change made elsewhere is a conflict",
    () =>
      Effect.gen(function* () {
        const { scene: s, keep } = yield* openNotebook(props);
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
        keep()
          .keydown(code("growth"), "Enter", { shift: true })
          .expectExact(Notebook.Edit);
        assert.deepStrictEqual(
          sent(s.pending[0]?.command.args),
          edit("etag-growth = 0.08"),
        );

        s.fail(Notebook.Edit, error).sent(ToastProvider, notice(failure(error)));
        keep()
          .expect(code("growth"))
          .toHaveValue("growth = 0.125")
          .expect(Locator.text("changed elsewhere"))
          .toExist()
          .childEmit(TipButton, "run-growth", TipButtonEvents.Pressed())
          .expectExact(Notebook.Edit);
        assert.deepStrictEqual(
          sent(s.pending[0]?.command.args),
          edit("etag-growth = 0.1"),
        );
        s.resolve(Notebook.Edit, accepted("etag-3"));
        keep()
          .expectExact(Notebook.Run)
          .resolve(Notebook.Run, "r2")
          .resolve(Notebook.Save, "doc-2");
      }),
  );

  describe("a cell whose settings changed under a draft", () => {
    const live = forecast(["current", "current", "current"]);

    it.effect("takes the draft over the settings it has now", () =>
      Effect.gen(function* () {
        const { scene: s, keep } = yield* openNotebook(props);
        s.loaded("notebook", live)
          .expectMount(sorting)
          .type(code("growth"), "growth = 0.125");
        keep()
          .loaded("notebook", named(live))
          .keydown(code("growth"), "Enter", { shift: true })
          .expectExact(Notebook.Edit);
        assert.deepStrictEqual(sent(s.pending[0]?.command.args), edit("etag-named"));
        s.resolve(Notebook.Edit, accepted("etag-3"));
        keep().resolve(Notebook.Run, "r2").resolve(Notebook.Save, "doc-2");
      }),
    );

    it.effect("is no conflict once the page shows them", () =>
      Effect.gen(function* () {
        const { scene: s, keep } = yield* openNotebook(props);
        const error = stale("etag-named");
        s.loaded("notebook", live)
          .expectMount(sorting)
          .type(code("growth"), "growth = 0.125");
        keep()
          .keydown(code("growth"), "Enter", { shift: true })
          .fail(Notebook.Edit, error)
          .sent(ToastProvider, notice(failure(error)));
        keep()
          .loaded("notebook", named(live))
          .expect(Locator.text("edited here"))
          .toExist()
          .expect(Locator.text("changed elsewhere"))
          .toBeAbsent();
      }),
    );
  });

  it.effect("reports a changed cell before admission and keeps the peer's source", () =>
    Effect.gen(function* () {
      const { scene: s, keep } = yield* openNotebook(props);
      const error = stale("etag-growth = 0.1", "runtime.run");

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep()
        .keydown(code("growth"), "Enter", { shift: true })
        .resolve(Notebook.Edit, accepted("etag-2"));
      keep()
        .loaded(
          "notebook",
          forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.1"),
        )
        .fail(Notebook.Run, error)
        .expectExact()
        .sent(ToastProvider, notice(failure(error)))
        .expect(code("growth"))
        .toHaveValue("growth = 0.1");
    }),
  );

  it.effect("shows the host's code when a peer took the sent code back at once", () =>
    Effect.gen(function* () {
      const { scene: s, keep } = yield* openNotebook(props);
      const live = forecast(["current", "current", "current"]);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep()
        .keydown(code("growth"), "Enter", { shift: true })
        .resolve(Notebook.Edit, accepted("etag-2"));
      keep()
        .resolve(Notebook.Run, "r1")
        .resolve(Notebook.Save, "doc-2")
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
      const { scene: s, keep } = yield* openNotebook(props);

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .type(code("growth"), "growth = 0.12");
      keep()
        .keydown(code("growth"), "Enter", { shift: true })
        .resolve(Notebook.Edit, accepted("etag-2"));
      // The runtime took a while to start, and someone moved a cell meanwhile.
      keep()
        .resolve(Notebook.Run, "r1")
        .fail(Notebook.Save, stale("doc-3", "notebook.save"))
        .expectExact();
    }),
  );

  it.effect("asks for a save decision after the run was admitted", () =>
    Effect.gen(function* () {
      const { scene: s, keep } = yield* openNotebook(props);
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
      keep()
        .keydown(code("growth"), "Enter", { shift: true })
        .resolve(Notebook.Edit, accepted("etag-2"));
      keep()
        .expectExact(Notebook.Run)
        .resolve(Notebook.Run, "r1")
        .fail(Notebook.Save, error)
        .expectExact()
        .sent(SaveDecisionProvider, decide(target, "doc-2", error));
    }),
  );

  it.effect("runs a cell it has no draft for as it was read", () =>
    Effect.gen(function* () {
      const { scene: s } = yield* openNotebook(props);

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expectMount(sorting)
        .childEmit(TipButton, "run-growth", TipButtonEvents.Pressed())
        .expectExact(Notebook.Run);
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        cells: [{ id: "growth", etag: "etag-growth = 0.08" }],
      });
      s.resolve(Notebook.Run, "r3");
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
        .expect(code("c23"))
        .toHaveValue("c23 = 23")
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
      const view = yield* openNotebook(props);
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
        const { scene, keep } = yield* typed;
        scene
          .loaded("notebook", { ...live, phase: "replay" })
          .type(code("growth"), "growth = 0.1259");
        keep()
          .keydown(code("growth"), "Enter", { shift: true })
          .expectExact()
          .expect(code("growth"))
          .toHaveValue("growth = 0.1259")
          .loaded("notebook", live)
          .expectMount(sorting)
          .keydown(code("growth"), "Enter", { shift: true })
          .expectExact(Notebook.Edit)
          .fail(Notebook.Edit, stale("etag-2"))
          .sent(ToastProvider, notice(failure(stale("etag-2"))));
        keep();
      }),
    );
  });
});
