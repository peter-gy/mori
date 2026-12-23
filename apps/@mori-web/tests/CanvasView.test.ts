/** What the Canvas view does with a drag, by what it knows of the canvas's layout file. */
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import * as Canvas from "@mori/protocol/Canvas";
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import { assert, describe, it } from "@effect/vitest";
import { Predicate } from "effect";
import { CanvasView, ReadCamera, Stage } from "../src/views/canvas/CanvasView.ts";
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
/** What each pending canvas write would send. The view's own camera commands name none. */
const writes = (
  pending: ReadonlyArray<{ readonly command: { readonly args: unknown } }>,
) =>
  pending.flatMap(({ command }): ReadonlyArray<unknown> =>
    Predicate.hasProperty(command.args, "base") ? [command.args] : [],
  );
const across = HtmlLocator.role("radio", { name: "Across" });

describe("CanvasView on a notebook that keeps its canvas", () => {
  it("sends the next change after one that changed nothing", () => {
    const shared = {
      ...notebook,
      operations: ["notebook.edit", "mori.notebook.configure"],
      appConfigEtag: "config-1",
    };
    const scene = HtmlScene.start(CanvasView, props);

    scene
      .loaded("notebook", shared)
      .loaded("layout", { _tag: "InNotebook" })
      .mounted(Stage, { _tag: "Picked", ids: [] })
      .keepPending(ReadCamera)
      .click(HtmlLocator.role("button", { name: "Spec" }))
      .click(HtmlLocator.role("button", { name: "Apply" }))
      // The canvas is as it was, and so is the etag that names it.
      .resolve(Notebook.Configure, "config-1")
      .click(across);
    assert.deepStrictEqual(writes(scene.pending), [
      {
        target: { host: "python", notebook: "n1" },
        base: "config-1",
        canvas: { ...Canvas.empty, arrangement: "across" },
      },
    ]);
  });
});

describe("CanvasView on a notebook with a layout file", () => {
  it("writes a drag on top of the canvas it read", () => {
    const scene = HtmlScene.start(CanvasView, props);

    scene
      .loaded("notebook", notebook)
      .loaded("layout", file("e1"))
      .mounted(Stage, dragged)
      .expectHas(Layout.Write);
    assert.deepStrictEqual(writes(scene.pending), [
      {
        target: { host: "python", notebook: "n1" },
        base: "e1",
        canvas: {
          ...Canvas.empty,
          arrangement: "free",
          positions: { growth: { x: 5, y: 5 }, forecast: { x: 40, y: 80 } },
        },
      },
    ]);
  });

  it("takes no drag over a layout it has not read, before or after a failure", () => {
    const scene = HtmlScene.start(CanvasView, props);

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
    assert.deepStrictEqual(writes(scene.pending), []);
  });

  it("keeps a drag of a read-only canvas in this browser and says so", () => {
    const scene = HtmlScene.start(CanvasView, props);

    scene
      .loaded("notebook", notebook)
      .loaded("layout", file("e1", "The document does not permit edits."))
      .mounted(Stage, dragged)
      .expect(note("The document does not permit edits. Changes stay in this browser."))
      .toExist();
    assert.deepStrictEqual(writes(scene.pending), []);
  });
});
