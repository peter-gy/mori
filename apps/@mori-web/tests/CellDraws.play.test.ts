/**
 * Which cells a notebook draws again after an event, on the runtime that keeps what
 * `h.lazy` built. A scene keeps nothing between renders, so it can't tell.
 */
import { Component } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Queue, Schema, Stream } from "effect";
import * as Calls from "@mori/agent/Calls";
import * as Bridge from "../src/agent/Bridge.ts";
import { Frame, wide } from "../src/components/Frame.ts";
import { SaveDecisionProvider } from "../src/components/SaveDecision.ts";
import {
  Drafts,
  SettleOffers,
  StoreDrafts,
  TakeOffers,
} from "../src/views/notebook/Drafts.ts";
import { DraftTabs } from "../src/views/notebook/DraftTabs.ts";
import { KeepWork, Sent } from "../src/views/notebook/Sent.ts";
import { Typist } from "../src/views/notebook/Typist.ts";
import { tab } from "./browser.ts";
import { NotebookView } from "../src/views/notebook/NotebookView.ts";
import { forecast } from "./notebooks.ts";

/** The notebook view inside the owners a workspace gives it. */
const Workspace = Html.component({
  name: "DrawsWorkspace",
  props: View.Props,
  model: Schema.Null,
  message: Schema.Never,
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      ToastProvider(h, {
        props: { timeout: 6000, limit: 3 },
        view: () =>
          SaveDecisionProvider(h, {
            props: {},
            view: () =>
              Sent(h, {
                props: {},
                view: () =>
                  Typist(h, {
                    props: {},
                    view: () => NotebookView(h, { props: h.props }),
                  }),
              }),
          }),
      }),
  })
  .pipe(
    Component.provide([
      { provider: Frame, props: () => ({ initial: wide }) },
      Drafts,
      Layer.mergeAll(StoreDrafts.layer, TakeOffers.layer, SettleOffers.layer).pipe(
        Layer.provide(DraftTabs.layer),
      ),
      KeepWork.layer,
    ]),
  );

const unused = () => Effect.die("This test sends no commands");

const NoopHtmlHost = Layer.succeed(Html.Host, {
  focus: () => {},
  blur: () => {},
  scrollIntoView: () => {},
  measure: () => ({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
  }),
  select: () => {},
  requestSubmit: () => false,
  showPicker: () => false,
});

it.effect("draws only the cell an event or a keystroke changed", () =>
  Effect.gen(function* () {
    const drawn: Array<string> = [];
    /** The cell, noting each read of a field that only a cell's content draws from. */
    const watched = (cell: Snapshot.Cell): Snapshot.Cell =>
      Object.defineProperty({ ...cell }, "diagnostics", {
        enumerable: true,
        get: () => {
          drawn.push(cell.id);
          return [];
        },
      });
    const cellsDrawn = () => [...new Set(drawn.splice(0))].sort();

    const base = forecast(["current", "current", "current"]);
    const [growth, forecasted, summary] = base.cells.map(watched);
    const failed = watched({ ...base.cells[2], status: "failed" });
    const snapshots = yield* Queue.unbounded<Snapshot.Snapshot>();
    yield* Queue.offer(snapshots, { ...base, cells: [growth, forecasted, summary] });

    const layer = Layer.mergeAll(
      Notebook.Live.toLayer(() => Stream.fromQueue(snapshots)),
      Notebook.SqlCatalog.toLayer(unused),
      Notebook.ScratchRun.toLayer(() => Stream.empty),
      Notebook.Cancel.toLayer(unused),
      Notebook.CommitBinding.toLayer(unused),
      Notebook.DownloadOutput.toLayer(unused),
      Notebook.Edit.toLayer(unused),
      Notebook.Write.toLayer(unused),
      Notebook.Settle.toLayer(unused),
      Notebook.Try.toLayer(unused),
      Notebook.Solve.toLayer(unused),
      Notebook.Execute.toLayer(unused),
      Notebook.PreviewSqlDraft.toLayer(unused),
      Notebook.Reply.toLayer(unused),
      Notebook.Save.toLayer(unused),
      Bridge.AnswerAgent.toLayer(unused),
      Calls.Calls.layer,
      Gateway.layer({
        origin: "http://127.0.0.1:2780",
        identity: "tab",
        fetch: () => Promise.reject(new Error("This test reaches no host")),
      }),
      NoopHtmlHost,
      tab(),
    ).pipe(Layer.provideMerge(TestHost.layer()));

    yield* Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Workspace, {
        host: "py",
        notebook: "n1",
        selected: null,
      });
      const editor = HtmlLocator.role("textbox", { name: "Code of growth" });
      yield* play.expect(editor).toHaveValue("growth = 0.08");
      assert.deepStrictEqual(cellsDrawn(), ["forecast", "growth", "summary"]);

      yield* Queue.offer(snapshots, { ...base, cells: [growth, forecasted, failed] });
      yield* Effect.yieldNow;
      yield* play.expect(Locator.attr("data-status", "failed")).toExist();
      assert.deepStrictEqual(cellsDrawn(), ["summary"]);

      yield* play.type(editor, "growth = 0.09");
      yield* play.expect(editor).toHaveValue("growth = 0.09");
      assert.deepStrictEqual(cellsDrawn(), ["growth"]);
    }).pipe(Effect.provide(layer));
  }),
);
