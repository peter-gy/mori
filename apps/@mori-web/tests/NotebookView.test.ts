import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Menu, MenuEvents, ToastProvider } from "@effect/ui-kit";
import { TipButton, TipButtonEvents } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { TrackNear } from "../src/components/Approach.ts";
import { RenderFrame } from "../src/components/Media.ts";
import { failure, notice } from "../src/components/Notice.ts";
import { Reveal } from "../src/components/Reveal.ts";
import {
  NotebookView,
  NotebookViewMessage,
  WaitBeforeRun,
} from "../src/views/notebook/NotebookView.ts";
import { LineageView } from "../src/views/lineage/LineageView.ts";
import { forecast, tier } from "./notebooks.ts";

const props = { host: "py", notebook: "n1", selected: null };
const target = { host: "py", notebook: "n1" };
const code = (label: string) =>
  HtmlLocator.role("textbox", { name: `Code of ${label}` });
const settings = {
  column: null,
  disabled: false,
  hide_code: false,
  expand_output: false,
};

/** What a host answers an edit of `growth` with. */
const accepted = (etag: string): Notebook.Accepted => ({
  document: "doc-2",
  cells: [{ id: "growth", etag }],
});

/** The edit of `growth` to `growth = 0.125`, against `base`. */
const edit = (base: string) => ({
  target,
  changes: [
    {
      kind: "replace_cell",
      base_etag: base,
      cell: { id: "growth", code: "growth = 0.125", name: "_", config: settings },
    },
  ],
});

const stale = (current: string) =>
  new Notebook.OperationFailed({
    operation: "notebook.edit",
    status: 412,
    title: "Precondition failed",
    detail: null,
    cell: "growth",
    current,
    decisions: [],
  });

const sample = (update: number, source: string) => ({
  local_revision: { execution_id: "e-sql", update },
  source_revision: { execution_id: source, update: 0 },
  digest: "digest",
  capture: "sample" as const,
  captured_at: "2026-11-20T12:00:00Z",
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
              host: "finance",
              notebook: { id: "n-source", name: "pricing", path: "pricing.js" },
              status: "disconnected",
              message: "The source is not connected",
              names: {
                threshold: {
                  source: "rate",
                  state: "held",
                  freshness: "unknown",
                  ancestry: [{ path: "/work/pricing.js", cell: "rate" }],
                  depth: 1,
                  samples: [sample(3, "source-a"), sample(4, "source-b")],
                },
              },
            },
          },
        };
        const notebook = yield* HtmlScene.make(NotebookView, props);
        notebook
          .loaded("notebook", linked)
          .expect(Locator.text("pricing.js"))
          .toExist()
          .expect(Locator.text("source-b"))
          .toExist()
          .expect(Locator.text("The source is not connected"))
          .toExist();
        const lineage = yield* HtmlScene.make(LineageView, {
          ...props,
          selected: "tier",
        });
        lineage
          .loaded("notebook", linked)
          .expect(Locator.text("source-a"))
          .toExist()
          .expect(Locator.text("finance · disconnected", { exact: false }))
          .toExist();
      }),
  );

  it.effect("shows the engine a composite cell names and nudges its literal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded(
        "notebook",
        forecast(["current", "current", "current"], "a", "%%sql\ngrowth = 0.08"),
      )
        .expect(Locator.text("%%sql"))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Increase growth" }))
        .toExist();
    }),
  );

  it.effect("selects the engine producer from the consumer cell", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(NotebookView, props);

      scene
        .loaded("notebook", tier())
        .click(HtmlLocator.role("button", { name: "Reads threshold from DuckDB" }))
        .emitted(View.Events.Selected({ cell: "threshold" }));
    }),
  );

  it.effect("runs and saves exactly the revision its edit wrote", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .type(code("growth"), "growth = 0.12")
        .keydown(code("growth"), "Enter", { shift: true })
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        changes: [
          {
            kind: "replace_cell",
            base_etag: "etag-growth = 0.08",
            cell: { id: "growth", code: "growth = 0.12", name: "_", config: settings },
          },
        ],
      });

      s.resolve(Notebook.Edit, accepted("etag-2")).expectExact(
        Notebook.Run,
        Notebook.Save,
      );
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        cells: [{ id: "growth", etag: "etag-2" }],
      });
      assert.deepStrictEqual(s.pending[1]?.command.args, { target, etag: "doc-2" });
      s.resolve(Notebook.Run, "r1")
        .resolve(Notebook.Save, "doc-2")
        .expect(code("growth"))
        .toHaveValue("growth = 0.12");
    }),
  );

  it.effect("sends one edit however often a pending draft is run", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .type(code("growth"), "growth = 0.12")
        .keydown(code("growth"), "Enter", { meta: true })
        .keepPending(Notebook.Edit)
        .keydown(code("growth"), "Enter", { meta: true })
        .childEmit(TipButton, "run-growth", TipButtonEvents.Pressed())
        .expectExact(Notebook.Edit)
        .resolve(Notebook.Edit, accepted("etag-2"))
        .expectExact(Notebook.Run, Notebook.Save)
        .resolve(Notebook.Run, "r1")
        .resolve(Notebook.Save, "doc-2");
    }),
  );

  it.effect(
    "keeps the etag a draft started from, so a change made elsewhere is a conflict",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(NotebookView, props);
        const error = stale("etag-growth = 0.1");

        s.loaded("notebook", forecast(["current", "current", "current"]))
          .type(code("growth"), "growth = 0.12")
          .loaded(
            "notebook",
            forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.1"),
          )
          .type(code("growth"), "growth = 0.125")
          .keydown(code("growth"), "Enter", { shift: true })
          .expectExact(Notebook.Edit);
        assert.deepStrictEqual(s.pending[0]?.command.args, edit("etag-growth = 0.08"));

        s.fail(Notebook.Edit, error)
          .sent(ToastProvider, notice(failure(error)))
          .expect(code("growth"))
          .toHaveValue("growth = 0.125")
          .expect(Locator.text("changed elsewhere"))
          .toExist()
          .childEmit(TipButton, "run-growth", TipButtonEvents.Pressed())
          .expectExact(Notebook.Edit);
        assert.deepStrictEqual(s.pending[0]?.command.args, edit("etag-growth = 0.1"));
        s.resolve(Notebook.Edit, accepted("etag-3"))
          .expectExact(Notebook.Run, Notebook.Save)
          .resolve(Notebook.Run, "r2")
          .resolve(Notebook.Save, "doc-2");
      }),
  );

  it.effect(
    "nudges a parameter once, pauses while its dependents show outdated, then runs it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(NotebookView, props);
        const increase = HtmlLocator.role("button", { name: "Increase growth" });

        s.loaded("notebook", forecast(["current", "current", "current"]))
          .click(increase)
          .expectExact(Notebook.Edit)
          .expect(increase)
          .toBeDisabled();
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          target,
          changes: [
            {
              kind: "replace_cell",
              base_etag: "etag-growth = 0.08",
              cell: {
                id: "growth",
                code: "growth = 0.088",
                name: "_",
                config: settings,
              },
            },
          ],
        });

        s.resolve(Notebook.Edit, accepted("etag-2"))
          .expectExact(WaitBeforeRun, Notebook.Save)
          .resolve(Notebook.Save, "doc-2")
          .resolve(
            WaitBeforeRun,
            NotebookViewMessage.CompletedWaitBeforeRun({
              cell: "growth",
              etag: "etag-2",
            }),
          )
          .expectExact(Notebook.Run);
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          target,
          cells: [{ id: "growth", etag: "etag-2" }],
        });
        s.resolve(Notebook.Run, "r2");
      }),
  );

  it.effect("runs a cell it has no draft for as it was read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", forecast(["current", "current", "current"]))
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
      const s = yield* HtmlScene.make(NotebookView, props);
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
        .expect(code("constructor"))
        .toHaveValue("growth = 0.08")
        .type(code("constructor"), "growth = 0.5")
        .expect(code("constructor"))
        .toHaveValue("growth = 0.5")
        .expect(code("__proto__"))
        .toHaveValue("forecast = [growth * month for month in range(12)]");
    }),
  );

  it.effect("renders a host's HTML through the frame mount, never inline", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);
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
        .expectMount(RenderFrame({ html }))
        .expect(Locator.text("Total"))
        .toBeAbsent();
    }),
  );

  it.effect("mounts editors for later cells once they come near the pane's view", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);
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

  it.effect("shows a pending input as waiting when the notebook permits no reply", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);
      const base = forecast(["running", "queued", "queued"]);
      const asking: Snapshot.Snapshot = {
        ...base,
        operations: base.operations.filter((operation) => operation !== "input.reply"),
        cells: base.cells.map((cell) =>
          cell.id === "growth"
            ? {
                ...cell,
                inputs: [
                  {
                    id: "i1",
                    seq: 0,
                    prompt: "Rate? ",
                    password: false,
                    status: "pending" as const,
                  },
                ],
              }
            : cell,
        ),
      };

      s.loaded("notebook", asking)
        .expect(Locator.text("Rate?"))
        .toExist()
        .expect(Locator.text("waiting for an answer"))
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
        const reading = yield* HtmlScene.make(NotebookView, props);

        reading
          .loaded("notebook", rendered)
          .expectMount(RenderFrame({ html }))
          .expect(code("summary"))
          .toBeAbsent()
          .expect(code("forecast"))
          .toExist();

        const selected = yield* HtmlScene.make(NotebookView, {
          ...props,
          selected: "summary",
        });

        selected
          .loaded("notebook", rendered)
          .expectMount(RenderFrame({ html }))
          .expectMount(Reveal({ id: "summary" }))
          .expect(code("summary"))
          .toHaveValue("summary = max(forecast)");
      }),
  );

  it.effect(
    "selects a cell from its name, and clears the selection from it again",
    () =>
      Effect.gen(function* () {
        const name = HtmlLocator.role("button", { name: "growth" });
        const s = yield* HtmlScene.make(NotebookView, props);

        s.loaded("notebook", forecast(["current", "current", "current"]))
          .click(name)
          .emitted(View.Events.Selected({ cell: "growth" }));

        const selected = yield* HtmlScene.make(NotebookView, {
          ...props,
          selected: "growth",
        });

        selected
          .loaded("notebook", forecast(["current", "current", "current"]))
          .expectMount(Reveal({ id: "growth" }))
          .expect(name)
          .toHaveAttribute("aria-pressed", "true")
          .click(name)
          .emitted(View.Events.Selected({ cell: null }));
      }),
  );

  it.effect("deletes a cell from its menu and saves the document", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .childEmit(Menu, "menu-growth", MenuEvents.Picked({ value: "delete" }))
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        changes: [
          { kind: "delete_cell", id: "growth", base_etag: "etag-growth = 0.08" },
        ],
      });
      s.resolve(Notebook.Edit, { document: "doc-2", cells: [] })
        .expectExact(Notebook.Save)
        .resolve(Notebook.Save, "doc-2");
    }),
  );
});
