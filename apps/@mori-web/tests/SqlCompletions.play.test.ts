import { Component } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import type * as Sql from "@mori/protocol/Sql";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Queue, Schema, Stream } from "effect";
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

const base = forecast(["current", "current", "current"]);

/** A SQL notebook with one editable query cell and the runs it has finished. */
const notebook = (runs: Snapshot.Snapshot["runs"]): Snapshot.Snapshot => ({
  ...base,
  operations: [...base.operations, "mori.sql.catalog"],
  language: "sql",
  cells: [
    {
      ...base.cells[0],
      code: "SELECT 1",
      body: "SELECT 1",
      language: "sql",
      parameters: [],
      sql: {
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 8 } },
        quoted: null,
      },
    },
  ],
  edges: [],
  runs,
});

const finished: Snapshot.Run = {
  id: "r2",
  origin: "code",
  cells: [],
  status: "completed",
  outcome: "succeeded",
  message: null,
  createdAt: 2000,
  startedAt: 2000,
  completedAt: 2004,
  executions: [],
  segments: [],
};

const catalog: Sql.Catalog = {
  dialect: "duckdb",
  version: "",
  schemas: ["temp"],
  relations: [
    {
      schema: "temp",
      name: "session sales",
      cell: null,
      kind: "view",
      definition: "",
      reference: '"temp"."session sales"',
      columns: [{ name: "net collected", type: "INTEGER" }],
    },
  ],
};

/** The notebook view inside the owners a workspace gives it. */
const Workspace = Html.component({
  name: "SqlWorkspace",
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

it.effect("keeps SQL completions open while a finished run refreshes the catalog", () =>
  Effect.gen(function* () {
    const snapshots = yield* Queue.unbounded<Snapshot.Snapshot>();
    const refreshed = yield* Deferred.make<Sql.Catalog>();
    const reads: Array<string> = [];
    yield* Queue.offer(snapshots, notebook([]));

    const layer = Layer.mergeAll(
      Notebook.Live.toLayer(() => Stream.fromQueue(snapshots)),
      Notebook.SqlCatalog.toLayer(({ revision }) => {
        reads.push(revision);
        // The first read answers at once. A refresh stays in flight until the test ends it.
        return reads.length === 1 ? Effect.succeed(catalog) : Deferred.await(refreshed);
      }),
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
      const completions = HtmlLocator.role("listbox", { name: "SQL completions" });
      const caret = { selectionStart: 13, selectionEnd: 13 };

      yield* play.type(editor, 'SELECT s."net" FROM "session sales" AS s');
      yield* play.keydown(editor, " ", { ...caret, ctrl: true });
      yield* play.expect(completions).toExist();

      // The run finishing changes the catalog's args, so the view reads the catalog again.
      yield* Queue.offer(snapshots, notebook([finished]));
      // The stream fiber takes the snapshot once this fiber yields, before the next settle.
      yield* Effect.yieldNow;
      yield* play.expect(completions).toExist();
      assert.deepStrictEqual(reads, ["", "r2"]);

      yield* play.keydown(editor, "Enter", caret);
      yield* play
        .expect(editor)
        .toHaveValue('SELECT s."net collected" FROM "session sales" AS s');
      yield* Deferred.succeed(refreshed, catalog);
    }).pipe(Effect.provide(layer));
  }),
);
