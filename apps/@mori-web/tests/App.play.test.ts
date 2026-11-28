import { Router } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import type * as View from "@mori/view/View";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as App from "../src/App.ts";
import { AppRoute } from "../src/routes.ts";
import { flow, freshness, graph, lineage, runs } from "../src/views/registry.ts";
import { forecast, tier } from "./notebooks.ts";

const views = [graph, flow, lineage, runs, freshness] as const;
const Web = App.makeNoDeps<View.Requirements<(typeof views)[number]>>(views);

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

/**
 * The app on a Python host whose one notebook is `forecast`, or `notebook`, recording
 * what it sends.
 */
const host = (
  url: string,
  notebook: Snapshot.Snapshot = forecast(["current", "current", "current"]),
) => {
  const sent: Array<string> = [];

  const layer = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    App.Authenticate.toLayer(() =>
      Effect.succeed(App.AppMessage.SucceededAuthenticate()),
    ),
    Gateway.Hosts.toLayer(() =>
      Effect.succeed([
        {
          id: "py",
          name: "marimo",
          url: "http://127.0.0.1:2718/api/marimo/v1",
          source: "local",
          engine: "python",
          description: null,
          pid: 1,
        },
      ]),
    ),
    Gateway.Identity.toLayer(() => Effect.succeed("tab")),
    Gateway.AddHost.toLayer(() => Effect.die("This test adds no hosts")),
    Host.Notebooks.toLayer(() =>
      Effect.succeed({
        phase: "live" as const,
        connection: "connected" as const,
        operations: [],
        projects: [],
        notebooks: [
          {
            id: "n1",
            name: "forecast",
            path: "forecast.py",
            project: "p",
            runtime: null,
            attachments: [],
            modifiedAt: null,
            engines: [],
          },
        ],
      }),
    ),
    Notebook.Live.toLayer(() => Stream.concat(Stream.make(notebook), Stream.never)),
    Notebook.Edit.toLayer(({ changes }) =>
      Effect.sync(() => {
        sent.push(
          `edit ${changes.map((change) => (change.kind === "replace_cell" ? change.cell.code : change.kind)).join()}`,
        );

        return {
          document: "doc-2",
          cells: changes.flatMap((change) =>
            change.kind === "replace_cell"
              ? [{ id: change.cell.id, etag: "etag-2" }]
              : [],
          ),
        };
      }),
    ),
    // A document whose etag is `doc-disk` has a file that changed on disk, so its save
    // needs a decision.
    Notebook.Save.toLayer(({ etag, decisions }) => {
      const picked = Object.entries(decisions ?? {}).map(
        ([id, option]) => `${id}=${option}`,
      );

      sent.push(["save", etag, ...picked].join(" "));

      return etag === "doc-disk" && decisions === undefined
        ? Effect.fail(
            new Notebook.OperationFailed({
              operation: "notebook.save",
              status: 409,
              title: "Decision required",
              detail: "The notebook file changed on disk since it was read.",
              cell: null,
              current: null,
              decisions: [
                {
                  id: "file",
                  prompt: "Resolve the change to forecast.py",
                  options: [
                    { id: "reload", label: "Reload the file" },
                    { id: "overwrite", label: "Save this revision over it" },
                  ],
                },
              ],
            }),
          )
        : Effect.succeed(etag);
    }),
    Notebook.Run.toLayer(({ cells }) =>
      Effect.sync(() => {
        sent.push(`run ${cells.map((cell) => `${cell.id}@${cell.etag}`).join()}`);

        return "r1";
      }),
    ),
    Notebook.Reply.toLayer(() => Effect.void),
    Notebook.Control.toLayer(({ action }) =>
      Effect.sync(() => {
        sent.push(action);
      }),
    ),
    Notebook.Cancel.toLayer(() => Effect.void),
    Notebook.DownloadOutput.toLayer(() => Effect.void),
    NoopHtmlHost,
  ).pipe(Layer.provideMerge(TestHost.layer()));

  return { sent, layer };
};

const props = Effect.map(Router.currentRoute(AppRoute), (route) => ({
  route,
  initialLaunchKey: null,
}));

const currentUrl = Effect.map(Router.Router, (router) => router.location().url);

const region = (name: string) => HtmlLocator.role("region", { name });

const workspace = host("/h/py/n/n1?panes=graph,flow");

it.layer(workspace.layer, { buildPerTest: true })("App", (it) => {
  it.effect("highlights a cell selected in one pane in every other pane", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Web, props);

      yield* play.click(HtmlLocator.role("button", { name: /^forecast,/ }));

      assert.include(yield* currentUrl, "cell=forecast");
      yield* play
        .expect(
          Locator.inside(
            region("Flow view"),
            HtmlLocator.role("button", { name: /^forecast/ }),
          ),
        )
        .toHaveAttribute("aria-pressed", "true");
      yield* play
        .expect(
          Locator.inside(
            region("Flow view"),
            HtmlLocator.role("button", { name: /^growth/ }),
          ),
        )
        .toHaveAttribute("aria-pressed", "false");
    }),
  );

  it.effect("switches one pane's view and keeps the other pane", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Web, props);

      yield* play.click(HtmlLocator.role("combobox", { name: "View: Flow" }));
      yield* play.click(HtmlLocator.role("option", { name: /^Freshness/ }));

      assert.include(yield* currentUrl, "panes=graph%2Cfreshness");
      yield* play.expect(region("Freshness view")).toExist();
      yield* play.expect(region("Graph view")).toExist();
      yield* play.expect(region("Flow view")).toBeAbsent();
    }),
  );
});

const composite = host("/h/py/n/n1?panes=graph,lineage,runs", tier());

it.layer(composite.layer, { buildPerTest: true })("Composite workspace", (it) => {
  it.effect(
    "selects a producer in Lineage and highlights it in the Graph and Runs panes",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Web, props);

        yield* play.click(HtmlLocator.role("button", { name: /^tier, JavaScript/ }));
        const lineage = region("Lineage view");
        yield* play.expect(Locator.inside(lineage, Locator.text("update 3"))).toExist();
        yield* play.click(
          Locator.inside(lineage, HtmlLocator.role("button", { name: "threshold" })),
        );

        assert.include(yield* currentUrl, "cell=threshold");
        yield* play
          .expect(HtmlLocator.role("button", { name: /^threshold, DuckDB/ }))
          .toHaveAttribute("aria-pressed", "true");
        yield* play
          .expect(
            Locator.inside(
              region("Runs view"),
              HtmlLocator.role("button", { name: /^threshold/ }),
            ),
          )
          .toHaveAttribute("aria-pressed", "true");
      }),
  );
});

const nudged = host("/h/py/n/n1?panes=graph,flow");

it.layer(nudged.layer, { buildPerTest: true })("App nudges", (it) => {
  it.effect("a parameter from the hint, then runs it after a pause", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Web, props);

      yield* play.click(HtmlLocator.role("button", { name: "Increase growth" }));
      yield* play
        .expect(HtmlLocator.role("button", { name: "Increase growth" }))
        .toBeDisabled();
      assert.deepStrictEqual(nudged.sent, ["edit growth = 0.088", "save doc-2"]);

      yield* TestClock.adjust("650 millis");
      yield* play.expect(region("Graph view")).toExist();
      assert.deepStrictEqual(nudged.sent, [
        "edit growth = 0.088",
        "save doc-2",
        "run growth@etag-2",
      ]);
    }),
  );
});

const streaming = host("/h/py/n/n1?panes=graph", {
  ...forecast(["unexecuted", "unexecuted", "unexecuted"]),
  phase: "snapshot",
});

it.layer(streaming.layer, { buildPerTest: true })(
  "App while a snapshot arrives",
  (it) => {
    it.effect("offers no run of stale cells until the snapshot is live", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Web, props);

        yield* play
          .expect(HtmlLocator.role("button", { name: /^Run stale/ }))
          .toBeDisabled();
        assert.deepStrictEqual(streaming.sent, []);
      }),
    );
  },
);

const unsavedIdle = (): Snapshot.Snapshot => ({
  ...forecast(["current", "current", "current"]),
  runtime: { id: "rt1", status: "ready", message: null, failed: false },
  document: { etag: "doc-3", orderEtag: "order-1", savedEtag: "doc-1", saved: false },
});

const idle = host("/h/py/n/n1?panes=graph", unsavedIdle());

it.layer(idle.layer, { buildPerTest: true })("App with an idle runtime", (it) => {
  it.effect("interrupts a ready runtime that has no active run", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Web, props);

      yield* play.click(HtmlLocator.role("button", { name: "Runtime" }));
      yield* play.click(HtmlLocator.role("menuitem", { name: "Interrupt" }));
      assert.deepStrictEqual(idle.sent, ["interrupt"]);
    }),
  );
});

const unsaved = host("/h/py/n/n1?panes=graph", unsavedIdle());

it.layer(unsaved.layer, { buildPerTest: true })("App with unsaved edits", (it) => {
  it.effect("shows unsaved changes and saves the document it shows", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Web, props);

      yield* play.expect(Locator.text("Unsaved changes")).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Save" }));
      assert.deepStrictEqual(unsaved.sent, ["save doc-3"]);
    }),
  );
});

const conflicted = host("/h/py/n/n1?panes=graph", {
  ...unsavedIdle(),
  document: {
    etag: "doc-disk",
    orderEtag: "order-1",
    savedEtag: "doc-1",
    saved: false,
  },
});

it.layer(conflicted.layer, { buildPerTest: true })(
  "App with a file that changed on disk",
  (it) => {
    it.effect("asks whether to reload or overwrite, then saves with the choice", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Web, props);

        yield* play.click(HtmlLocator.role("button", { name: "Save" }));
        yield* play.expect(Locator.text("Resolve the change to forecast.py")).toExist();
        yield* play
          .expect(HtmlLocator.role("button", { name: "Reload the file" }))
          .toExist();
        yield* play.expect(Locator.text("Unsaved changes")).toExist();

        yield* play.click(
          HtmlLocator.role("button", { name: "Save this revision over it" }),
        );
        assert.deepStrictEqual(conflicted.sent, [
          "save doc-disk",
          "save doc-disk file=overwrite",
        ]);
        yield* play
          .expect(Locator.text("Resolve the change to forecast.py"))
          .toBeAbsent();
      }),
    );
  },
);
