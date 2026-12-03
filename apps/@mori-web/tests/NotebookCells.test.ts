import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Menu, MenuEvents, ToastProvider } from "@effect/ui-kit";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import * as Table from "@mori/view/Table";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { failure, notice } from "../src/components/Notice.ts";
import { cellActions } from "../src/views/notebook/CellActions.ts";
import {
  NotebookView,
  WaitBeforeNoticeExpires,
} from "../src/views/notebook/NotebookView.ts";
import { SortCells } from "../src/views/notebook/SortCells.ts";
import { forecast } from "./notebooks.ts";

const props = { host: "py", notebook: "n1", selected: null };
const target = { host: "py", notebook: "n1" };
const sorting = SortCells({ preview: null });
const live = forecast(["current", "current", "current"]);
const handle = (label: string) => HtmlLocator.role("button", { name: `Move ${label}` });
const article = (position: number, label: string) =>
  HtmlLocator.role("article", { name: `Cell ${position}: ${label}` });
const setOrder = (order: ReadonlyArray<string>, base: string) => ({
  target,
  changes: [{ kind: "set_order", order, base_etag: base }],
});
const moved = { document: "doc-moved", cells: [] };

/** The notebook as the host has it after a reorder to `order`, read at `etag`. */
const reordered = (order: ReadonlyArray<string>, etag: string): Snapshot.Snapshot => ({
  ...live,
  document: live.document && { ...live.document, order, orderEtag: etag },
  cells: order.flatMap((id, index) => {
    const cell = live.cells.find((candidate) => candidate.id === id);
    return cell === undefined ? [] : [{ ...cell, index }];
  }),
});

const conflict = new Notebook.OperationFailed({
  operation: "notebook.edit",
  status: 412,
  title: "Precondition failed",
  detail: null,
  cell: null,
  current: "order-2",
  decisions: [],
});

describe("dragging a cell", () => {
  it.effect("shows the drop at once and sends one set_order", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .mounted(SortCells, { _tag: "Lifted", cell: "growth" })
        .mounted(SortCells, { _tag: "Dropped", cell: "growth", to: 2 })
        .expectExact(Notebook.Edit)
        .expect(article(3, "growth"))
        .toExist();
      assert.deepStrictEqual(
        s.pending[0]?.command.args,
        setOrder(["forecast", "summary", "growth"], "order-1"),
      );
      s.resolve(Notebook.Edit, moved)
        .expectExact(Notebook.Save)
        .resolve(Notebook.Save, "doc-moved")
        .loaded("notebook", reordered(["forecast", "summary", "growth"], "order-2"))
        .expect(article(3, "growth"))
        .toExist();
    }),
  );

  it.effect("keeps the order it froze while a peer reorders mid-drag", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .mounted(SortCells, { _tag: "Lifted", cell: "growth" })
        .loaded("notebook", reordered(["summary", "growth", "forecast"], "order-2"))
        .expect(article(1, "growth"))
        .toExist()
        .mounted(SortCells, { _tag: "Dropped", cell: "growth", to: 1 })
        .expectExact(Notebook.Edit);
      // The edit names the etag the drag started from, so the host refuses it.
      assert.deepStrictEqual(
        s.pending[0]?.command.args,
        setOrder(["forecast", "growth", "summary"], "order-1"),
      );
      s.fail(Notebook.Edit, conflict)
        .keepPending(WaitBeforeNoticeExpires)
        .expect(article(2, "growth"))
        .toExist()
        .resolve(WaitBeforeNoticeExpires, undefined)
        .expect(HtmlLocator.role("button", { name: "Try again" }))
        .toBeAbsent();
    }),
  );

  it.effect("rolls a refused move back and offers to try it on the new order", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .mounted(SortCells, { _tag: "Lifted", cell: "summary" })
        .mounted(SortCells, { _tag: "Dropped", cell: "summary", to: 0 })
        .expect(article(1, "summary"))
        .toExist()
        .loaded("notebook", reordered(["forecast", "growth", "summary"], "order-2"))
        .fail(Notebook.Edit, conflict)
        .keepPending(WaitBeforeNoticeExpires)
        .expect(article(3, "summary"))
        .toExist()
        .expect(
          Locator.text("Another client changed the order first, so summary went back."),
        )
        .toExist()
        .click(HtmlLocator.role("button", { name: "Try again" }))
        .expectExact(WaitBeforeNoticeExpires, Notebook.Edit);
      assert.deepStrictEqual(
        s.pending[1]?.command.args,
        setOrder(["summary", "forecast", "growth"], "order-2"),
      );
      s.expect(article(1, "summary"))
        .toExist()
        .resolve(Notebook.Edit, moved)
        .resolve(Notebook.Save, "doc-moved")
        .resolve(WaitBeforeNoticeExpires, undefined);
    }),
  );

  it.effect("puts a cancelled drag back without an edit", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .mounted(SortCells, { _tag: "Lifted", cell: "forecast" })
        .mounted(SortCells, { _tag: "Cancelled", cell: "forecast" })
        .expectExact()
        .expect(Locator.text("forecast returned to position 2 of 3."))
        .toExist();
    }),
  );
});

describe("moving a cell from the keyboard", () => {
  it.effect("lifts on Space, moves with the arrows, and drops on Space", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .fire(handle("growth"), "click", { pointerType: "" })
        .expect(handle("growth"))
        .toHaveAttribute("aria-pressed", "true")
        .expect(Locator.text("Picked up growth, position 1 of 3.", { exact: false }))
        .toExist()
        .expectMount(SortCells({ preview: { cell: "growth", to: 0 } }))
        .keydown(handle("growth"), "ArrowDown")
        .expectMount(SortCells({ preview: { cell: "growth", to: 1 } }))
        .keydown(handle("growth"), "ArrowDown")
        .keydown(handle("growth"), "ArrowDown")
        .expectMount(SortCells({ preview: { cell: "growth", to: 2 } }))
        .expect(Locator.text("growth, position 3 of 3."))
        .toExist()
        .fire(handle("growth"), "click", { pointerType: "" })
        .expectExact(Notebook.Edit, HtmlCommand.Focus)
        .expectMount(sorting)
        .expect(Locator.text("Moved growth to position 3 of 3."))
        .toExist();
      assert.deepStrictEqual(
        s.pending[0]?.command.args,
        setOrder(["forecast", "summary", "growth"], "order-1"),
      );
      s.resolve(HtmlCommand.Focus, { found: true })
        .resolve(Notebook.Edit, moved)
        .resolve(Notebook.Save, "doc-moved");
    }),
  );

  it.effect("puts the cell back on Escape and when focus leaves the handle", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .fire(handle("forecast"), "click", { pointerType: "" })
        .keydown(handle("forecast"), "ArrowUp")
        .keydown(handle("forecast"), "Escape")
        .expectExact()
        .expectMount(sorting)
        .expect(Locator.text("forecast returned to position 2 of 3."))
        .toExist()
        .fire(handle("forecast"), "click", { pointerType: "" })
        .blur(handle("forecast"))
        .expectExact()
        .expectMount(sorting);
    }),
  );

  it.effect("ignores a pointer's click on the handle", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .fire(handle("growth"), "click", { pointerType: "mouse" })
        .expectIgnored()
        .expect(handle("growth"))
        .toHaveAttribute("aria-pressed", "false");
    }),
  );

  it.effect("moves one place with Alt and an arrow, queuing a second move", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .keydown(handle("growth"), "ArrowDown", { alt: true })
        .resolve(HtmlCommand.Focus, { found: true })
        .keepPending(Notebook.Edit)
        .keydown(handle("growth"), "ArrowDown", { alt: true })
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(article(3, "growth"))
        .toExist()
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(
        s.pending[0]?.command.args,
        setOrder(["forecast", "growth", "summary"], "order-1"),
      );
      s.resolve(Notebook.Edit, moved)
        .expectExact(Notebook.Save)
        .resolve(Notebook.Save, "doc-moved")
        .loaded("notebook", reordered(["forecast", "growth", "summary"], "order-2"))
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(
        s.pending[0]?.command.args,
        setOrder(["forecast", "summary", "growth"], "order-2"),
      );
      s.resolve(Notebook.Edit, moved).resolve(Notebook.Save, "doc-moved");
    }),
  );
});

describe("cell actions", () => {
  it.effect("deletes a cell and restores it where it was", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .childEmit(Menu, "menu-growth", MenuEvents.Picked({ value: "delete" }))
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        changes: [
          { kind: "delete_cell", id: "growth", base_etag: "etag-growth = 0.08" },
        ],
      });
      s.resolve(Notebook.Edit, { document: "doc-2", cells: [] })
        .keepPending(WaitBeforeNoticeExpires)
        .resolve(Notebook.Save, "doc-2")
        .loaded("notebook", reordered(["forecast", "summary"], "order-2"))
        .expect(Locator.text("Deleted growth."))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Undo" }))
        .expectExact(WaitBeforeNoticeExpires, Notebook.Edit);
      assert.deepStrictEqual(s.pending[1]?.command.args, {
        target,
        changes: [
          {
            kind: "create_cell",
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
          {
            kind: "set_order",
            base_etag: "order-2",
            order: ["growth", "forecast", "summary"],
          },
        ],
      });
      s.expect(Locator.text("Deleted growth."))
        .toBeAbsent()
        .resolve(Notebook.Edit, { document: "doc-3", cells: [] })
        .emitted(View.Events.Selected({ cell: "growth" }))
        .resolve(Notebook.Save, "doc-3")
        .resolve(WaitBeforeNoticeExpires, undefined);
    }),
  );

  it.effect("hides a cell's code and renames it, keeping its source", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);
      const config = {
        column: null,
        disabled: false,
        hide_code: true,
        expand_output: false,
      };

      s.loaded("notebook", live)
        .expectMount(sorting)
        .childEmit(Menu, "menu-forecast", MenuEvents.Picked({ value: "hide-code" }))
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        changes: [
          {
            kind: "replace_cell",
            base_etag: "etag-forecast = [growth * month for month in range(12)]",
            cell: {
              id: "forecast",
              code: "forecast = [growth * month for month in range(12)]",
              name: "_",
              config,
            },
          },
        ],
      });
      s.resolve(Notebook.Edit, { document: "doc-2", cells: [] })
        .resolve(Notebook.Save, "doc-2")
        .childEmit(Menu, "menu-summary", MenuEvents.Picked({ value: "rename" }))
        .resolve(HtmlCommand.Focus, { found: true })
        .type(HtmlLocator.role("textbox", { name: "Name of summary" }), "peak")
        .keydown(HtmlLocator.role("textbox", { name: "Name of summary" }), "Enter")
        .expectExact(HtmlCommand.Focus, Notebook.Edit);
      assert.deepStrictEqual(s.pending[1]?.command.args, {
        target,
        changes: [
          {
            kind: "replace_cell",
            base_etag: "etag-summary = max(forecast)",
            cell: {
              id: "summary",
              code: "summary = max(forecast)",
              name: "peak",
              config: { ...config, hide_code: false },
            },
          },
        ],
      });
      s.resolve(HtmlCommand.Focus, { found: true })
        .resolve(Notebook.Edit, { document: "doc-3", cells: [] })
        .resolve(Notebook.Save, "doc-3");
    }),
  );

  it.effect("adds a cell above the first from the right-click menu", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .childEmit(
          Menu,
          "cell-context",
          MenuEvents.RequestedOpen({
            triggerId: "nb-context-growth",
            reason: "trigger-press",
          }),
        )
        .childEmit(Menu, "cell-context", MenuEvents.Picked({ value: "add-above" }))
        .expectExact(Notebook.Edit);
      const { changes } = Schema.decodeUnknownSync(
        Schema.Struct({ changes: Schema.Array(Notebook.Change) }),
      )(s.pending[0]?.command.args);
      const created = changes[0];
      const order = changes[1];
      assert.strictEqual(created?.kind, "create_cell");
      assert.deepStrictEqual(order?.kind === "set_order" ? order.order : [], [
        created?.kind === "create_cell" ? created.cell.id : "",
        "growth",
        "forecast",
        "summary",
      ]);
      s.fail(Notebook.Edit, conflict).sent(ToastProvider, notice(failure(conflict)));
    }),
  );

  it.effect("tells the user the code was copied", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", live)
        .expectMount(sorting)
        .childEmit(Menu, "menu-growth", MenuEvents.Picked({ value: "copy" }))
        .resolve(Table.Copy, undefined)
        .sent(
          ToastProvider,
          notice({ id: "cell-copied", title: "Copied the code of growth" }),
        );
    }),
  );
});

describe("permissions", () => {
  it.effect("offers no handle and no moves without notebook.edit", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotebookView, props);

      s.loaded("notebook", { ...live, operations: ["runtime.run"] })
        .expect(handle("growth"))
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Add a cell below growth" }))
        .toBeAbsent();
    }),
  );

  it("lists only the actions the host permits", () => {
    const facts = {
      code: true,
      codeShown: true,
      disabled: false,
      output: true,
      folded: false,
      sql: false,
      expanded: false,
      cancellable: false,
      sending: false,
    };
    const values = (
      operations: ReadonlyArray<string>,
      position?: { readonly index: number; readonly count: number },
    ) =>
      cellActions({ ...facts, operations, position }).map((group) => [
        group.group,
        group.actions.map((action) => action.value),
      ]);

    assert.deepStrictEqual(values([]), [
      ["edit", ["copy", "hide-code"]],
      ["layout", ["fold"]],
    ]);
    assert.deepStrictEqual(
      values(["runtime.run", "notebook.edit"], { index: 0, count: 2 }),
      [
        ["run", ["run"]],
        ["edit", ["add-above", "add-below", "rename", "copy", "hide-code", "disable"]],
        ["layout", ["up", "down", "fold"]],
        ["danger", ["delete"]],
      ],
    );
  });
});
