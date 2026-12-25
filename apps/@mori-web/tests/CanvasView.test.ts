/**
 * What the Canvas view does with a drag, by what it knows of the canvas's layout file, and
 * which cards draw their outputs.
 */
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";
import * as Canvas from "@mori/protocol/Canvas";
import * as CanvasWrites from "@mori/view/CanvasWrites";
import type * as Layout from "@mori/view/Layout";
import { RenderFrame } from "@mori/render/Frame";
import { assert, describe, it } from "@effect/vitest";
import * as CanvasChanges from "../src/views/canvas/CanvasChanges.ts";
import { CanvasView, Stage } from "../src/views/canvas/CanvasView.ts";
import type * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { sizeOf } from "../src/views/canvas/arrange.ts";
import { fileOf } from "../src/views/canvas/store.ts";
import { AsyncResult } from "effect/reactivity";
import { forecast } from "./notebooks.ts";

const props = { host: "python", notebook: "n1", selected: null };
/** A notebook on a host that keeps no mori app config, such as \`marimo edit\`. */
const notebook = {
  ...forecast(["current", "current", "current"]),
  operations: ["notebook.edit"],
};
const layout = (etag: string, readOnly: string | null = null): Layout.Layout => ({
  canvas: {
    ...Canvas.empty,
    arrangement: "free",
    positions: { growth: { x: 5, y: 5 } },
  },
  etag,
  readOnly,
});
const file = (etag: string, readOnly: string | null = null): Layout.State => ({
  _tag: "File",
  layout: layout(etag, readOnly),
});
const dragged = {
  _tag: "Moved",
  positions: [{ id: "forecast", x: 40, y: 80 }],
} as const;
const note = (text: string) =>
  Locator.and(HtmlLocator.role("status"), Locator.text(text));
const across = HtmlLocator.role("radio", { name: "Across" });
const target = { host: "python", notebook: "n1" };
/** The change of the canvas a drag makes. */
const change = (shared: boolean, patch: Canvas.Patch) =>
  CanvasChanges.CanvasChangesMessage.ChangedCanvas({ target, patch, shared });
/** The view with the canvas changes the app holds for its notebook. */
const open = (boards: Parameters<typeof CanvasChanges.of>[0] = new Map()) =>
  HtmlScene.start(CanvasView, props).shared(CanvasChanges.CanvasChanges, boards);

describe("CanvasView on a notebook with a layout file", () => {
  it("reads a file only for a notebook that keeps no canvas itself", () => {
    const asked = (snapshot: Partial<Snapshot.Snapshot>, waiting = false) =>
      fileOf(target, AsyncResult.success({ ...notebook, ...snapshot }, { waiting }));
    assert.isUndefined(fileOf(target, AsyncResult.initial()));
    assert.isUndefined(asked({ operations: ["mori.notebook.configure"] }));
    // The first snapshot is on its way, and may not name the operations yet.
    assert.isUndefined(asked({ phase: "snapshot", operations: [] }));
    // The page still shows the notebook it was on before.
    assert.isUndefined(asked({}, true));
    assert.deepStrictEqual(asked({}), target);
    // A stream that catches up keeps the layout on screen.
    assert.deepStrictEqual(
      asked({ phase: "replay", connection: "connecting" }),
      target,
    );
  });

  it("asks the app to store a drag", () => {
    open()
      .loaded("notebook", notebook)
      .loaded("layout", file("e1"))
      .mounted(Stage, dragged)
      .sent(
        CanvasChanges.CanvasChanges,
        change(true, {
          arrangement: "free",
          positions: { forecast: { x: 40, y: 80 } },
        }),
      );
  });

  it("takes no drag over a layout it has not read, before or after a failure", () => {
    const scene = open();

    scene
      .loaded("notebook", notebook)
      .expect(across)
      .toBeDisabled()
      .mounted(Stage, dragged)
      .loaded("layout", {
        _tag: "Unread",
        reason: "/work/layouts/a.canvas.json holds no canvas.",
        last: null,
      })
      .expect(
        note(
          "The canvas cannot be changed now. /work/layouts/a.canvas.json holds no canvas.",
        ),
      )
      .toExist()
      .mounted(Stage, dragged)
      .loaded("layout", file("e1"))
      .expect(across)
      .toBeDisabled(false);
    assert.deepStrictEqual(scene.current.sent, []);
  });

  it("keeps a drag of a read-only canvas in this browser and says so", () => {
    open()
      .loaded("notebook", notebook)
      .loaded("layout", file("e1", "The document does not permit edits."))
      .mounted(Stage, dragged)
      .sent(
        CanvasChanges.CanvasChanges,
        change(false, {
          arrangement: "free",
          positions: { forecast: { x: 40, y: 80 } },
        }),
      )
      .expect(note("The document does not permit edits. Changes stay in this browser."))
      .toExist();
  });

  it("hands over the changes nothing kept once the document has a file", () => {
    const writes = CanvasWrites.change(CanvasWrites.initial, { arrangement: "across" });
    open(
      new Map([
        [
          JSON.stringify(["python", "n1"]),
          { target, writes, request: null, shared: false, problem: null },
        ],
      ]),
    )
      .loaded("notebook", notebook)
      .loaded("layout", { _tag: "Nowhere", reason: "Save the document first." })
      .expect(across)
      .toHaveAttribute("aria-checked", "true")
      .loaded("layout", file("e1"))
      .sent(
        CanvasChanges.CanvasChanges,
        CanvasChanges.CanvasChangesMessage.SharedCanvas({ target }),
      );
  });
});

/** The notebook with an HTML output in each of its cells. */
const pages = {
  ...notebook,
  cells: notebook.cells.map((cell) => ({
    ...cell,
    output: { mimetype: "text/html", data: `<p>${cell.id}</p>` },
  })),
};
const outputs = Locator.attr("class", "media media-frame");
const waiting = Locator.attr("data-pending", "");
const drawn = RenderFrame({ html: "<p>forecast</p>" });
const card = (name: string) =>
  HtmlLocator.role("article", { name: new RegExp(`^${name},`) });

const forecastOf = ({ cells }: Pick<Snapshot.Snapshot, "cells">) => {
  const found = cells.find(({ id }) => id === "forecast");
  if (found === undefined) {
    throw new Error("The notebook has no forecast");
  }
  return found;
};

describe("CanvasView's cards", () => {
  it("draws an output that costs much only once the camera comes near", () => {
    open()
      .loaded("notebook", pages)
      .loaded("layout", file("e1"))
      .expect(outputs)
      .toBeAbsent()
      .expect(waiting)
      .toHaveCount(3)
      .mounted(Stage, { _tag: "Neared", ids: ["forecast"] })
      .expectMount(drawn)
      .expect(outputs)
      .toHaveCount(1)
      .expect(waiting)
      .toHaveCount(2);
  });

  it("keeps the height an output had once the camera left it", () => {
    open()
      .loaded("notebook", pages)
      .loaded("layout", file("e1"))
      .mounted(Stage, { _tag: "Neared", ids: ["forecast"] })
      .expectMount(drawn)
      .mounted(Stage, {
        _tag: "Measured",
        sizes: [{ id: "forecast", width: 520, height: 417 }],
      })
      .mounted(Stage, { _tag: "Neared", ids: [] })
      .expect(card("forecast"))
      .toHaveStyle({ height: "417px" });
  });

  it("expects another height once a card shows another kind of output", () => {
    const empty = { width: 260, height: 74 };
    const sizes = new Map([["forecast", empty]]);

    assert.deepStrictEqual(sizeOf(forecastOf(notebook), [], sizes), empty);
    assert.isAbove(sizeOf(forecastOf(pages), [], sizes).height, 200);
  });

  it("opens the cell whose card a menu was opened over", () => {
    open()
      .loaded("notebook", pages)
      .loaded("layout", file("e1"))
      .mounted(Stage, { _tag: "Aimed", node: "forecast" })
      .childEmit(Menu, "canvas-context", MenuEvents.Picked({ value: "open" }))
      .emitted(View.Events.Opened({ cell: "forecast", view: "notebook" }));
  });
});
