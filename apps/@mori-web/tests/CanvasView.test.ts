/** What the Canvas view does with a drag, by what it knows of the canvas's layout file. */
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import * as Canvas from "@mori/protocol/Canvas";
import * as CanvasWrites from "@mori/view/CanvasWrites";
import type * as Layout from "@mori/view/Layout";
import { assert, describe, it } from "@effect/vitest";
import * as CanvasChanges from "../src/views/canvas/CanvasChanges.ts";
import { CanvasView, Stage } from "../src/views/canvas/CanvasView.ts";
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
