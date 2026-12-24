import { Router } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import * as Relations from "@mori/protocol/Relations";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Queue, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as Agent from "../src/agent/Agent.ts";
import * as App from "../src/App.ts";
import { AppRoute } from "../src/routes.ts";
import {
  database,
  graph,
  inputs,
  notebook,
  results,
  runs,
  variables,
} from "../src/views/registry.ts";
import { forecast, tier } from "./notebooks.ts";

const views = [graph, runs, variables] as const;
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

/** The app on a host with one notebook, recording notebook subscriptions and commands. */
const host = (
  url: string,
  notebook: Snapshot.Snapshot = forecast(["current", "current", "current"]),
  engine = "python",
  catalogOperations = notebook.operations,
  secondHost = false,
  engines: ReadonlyArray<string> = [],
) => {
  const sent: Array<string> = [];
  const opened: Array<Notebook.Target> = [];
  const primary: Gateway.HostSummary = {
    id: "py",
    name: engine,
    url: "http://127.0.0.1:2718/api/marimo/v1",
    source: "local",
    engine,
    description: null,
    pid: 1,
  };

  const layer = Layer.mergeAll(
    App.Authenticate.toLayer(() =>
      Effect.succeed(App.AppMessage.SucceededAuthenticate({ canRegisterHosts: true })),
    ),
    Gateway.Hosts.toLayer(() =>
      Effect.succeed(
        secondHost
          ? [primary, { ...primary, id: "other", name: "Other host" }]
          : [primary],
      ),
    ),
    Gateway.ResolveNotebook.toLayer(({ address }) =>
      "host" in address
        ? Effect.succeed({ ...address, source: null })
        : Effect.fail(new Gateway.Rejected({ message: "Notebook unavailable" })),
    ),
    Gateway.Identity.toLayer(() => Effect.succeed("tab")),
    Gateway.AddHost.toLayer(() => Effect.die("This test adds no hosts")),
    Host.Notebooks.toLayer(({ host }) =>
      Effect.succeed({
        phase: "live" as const,
        connection: "connected" as const,
        operations: [],
        projects: [],
        notebooks: [
          {
            id: "n1",
            name: host === "py" ? "forecast" : "ledger",
            path: "forecast.py",
            project: "p",
            runtime: null,
            attachments: [],
            operations: host === "py" ? catalogOperations : [],
            modifiedAt: null,
            engines: host === "py" ? engines : [],
          },
        ],
      }),
    ),
    Host.ManageNotebook.toLayer(() => Effect.die("This test manages no notebooks")),
    Host.ImportFile.toLayer(() => Effect.die("This test imports no notebooks")),
    Host.JoinSources.toLayer(() => Effect.die("This test joins no sources")),
    Host.FileFormats.toLayer(() => Effect.succeed({ formats: [], max_bytes: 0 })),
    Host.SqlSources.toLayer(() => Effect.succeed([])),
    Notebook.Live.toLayer((target) =>
      Stream.suspend(() => {
        opened.push(target);
        return Stream.concat(Stream.make(notebook), Stream.never);
      }),
    ),
    Notebook.Edit.toLayer(({ changes }) =>
      Effect.sync(() => {
        sent.push(
          `edit ${changes.map((change) => (change.kind === "set_parameter" ? `${change.name} = ${change.value}` : change.kind)).join()}`,
        );

        return {
          document: "doc-2",
          version: 2,
          cells: changes.flatMap((change) =>
            change.kind === "set_parameter" && change.cell !== undefined
              ? [{ id: change.cell, etag: "etag-2", version: 2 }]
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
              detail: "The document's file changed on disk since it was read.",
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
    Notebook.Configure.toLayer(() => Effect.die("This test changes no canvas")),
    Layout.Live.toLayer(() => Stream.never),
    Layout.Write.toLayer(() => Effect.die("This test changes no canvas")),
    NoopHtmlHost,
    // Node has no WebMCP, so the agent registers no tools and reaches no gateway.
    Agent.layer.pipe(Layer.provide(Gateway.layer({ origin: "http://127.0.0.1:9" }))),
  ).pipe(
    Layer.provideMerge(Router.memory({ routes: AppRoute, url })),
    Layer.provideMerge(TestHost.layer()),
  );

  return { sent, opened, layer };
};

const props = Effect.map(Router.currentRoute(AppRoute), (route) => ({
  route,
  initialLaunchKey: null,
}));

const currentUrl = Effect.map(Router.Router, (router) => router.location().url);

const region = (name: string) => HtmlLocator.role("region", { name });

const ViewProbe = Html.component({
  name: "ViewProbe",
  props: View.Props,
  model: Schema.Null,
  message: Schema.Never,
  events: View.Events,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.p(`Mounted for ${h.props.notebook}`),
});

const ViewWeb = App.makeNoDeps(
  [notebook, graph, inputs, results, database].map((view) =>
    View.define({ ...view, component: ViewProbe }),
  ),
);
const readOnly = { ...forecast(["current", "current", "current"]), operations: [] };
const sql = { ...readOnly, operations: ["mori.sql.catalog"] };
const liveBinding = {
  ...readOnly,
  bindings: [
    {
      id: "armed",
      runtime_id: "runtime",
      revision: 1,
      control: { kind: "boolean" as const },
      value: true,
    },
  ],
};
const viewHosts = [
  { engine: "python", snapshot: readOnly, companion: "Graph" },
  { engine: "javascript", snapshot: readOnly, companion: "Graph" },
  {
    engine: "lua",
    snapshot: { ...readOnly, operations: ["mori.binding.commit"] },
    companion: "Graph",
  },
  { engine: "lua", snapshot: liveBinding, companion: "Inputs" },
  { engine: "duckdb", snapshot: sql, companion: "Database" },
  { engine: "sqlite", snapshot: sql, companion: "Database" },
  { engine: "sqlite", snapshot: readOnly, companion: "Graph" },
] as const;

for (const { engine, snapshot, companion } of viewHosts) {
  const notebookHost = host("/h/py/n/n1", snapshot, engine);
  it.layer(notebookHost.layer, { buildPerTest: true })(
    `${engine} with ${companion}`,
    (it) => {
      it.effect(
        "opens the declared default panes and offers the standard read views",
        () =>
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ViewWeb, props);

            yield* play.expect(region("Notebook view")).toExist();
            yield* play.expect(region(`${companion} view`)).toExist();
            yield* play.keydown(
              HtmlLocator.role("combobox", { name: "View: Notebook" }),
              "ArrowDown",
            );
            yield* play
              .expect(HtmlLocator.role("option", { name: /^Inputs/ }))
              .toExist();
            yield* play
              .expect(HtmlLocator.role("option", { name: /^Results/ }))
              .toExist();
            if (companion === "Database") {
              yield* play
                .expect(HtmlLocator.role("option", { name: /^Database/ }))
                .toExist();
            } else {
              yield* play
                .expect(HtmlLocator.role("option", { name: /^Database/ }))
                .toBeAbsent();
            }
          }),
      );
    },
  );
}

const cold = host("/", sql, "sqlite", sql.operations, true);
it.layer(cold.layer, { buildPerTest: true })("Cold catalog", (it) => {
  it.effect(
    "opens view links from advertised operations with no notebook subscription",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ViewWeb, props);
        yield* play
          .expect(HtmlLocator.role("button", { name: "Document actions for ledger" }))
          .toExist();
        yield* play
          .expect(HtmlLocator.role("link", { name: /^forecast/ }))
          .toHaveAttribute("href", "/h/py/n/n1");
        yield* play
          .expect(HtmlLocator.role("link", { name: /^ledger/ }))
          .toHaveAttribute("href", "/h/other/n/n1");
        yield* play.keydown(
          HtmlLocator.role("button", { name: "Document actions for forecast" }),
          "ArrowDown",
        );
        yield* play
          .expect(HtmlLocator.role("menuitem", { name: /^Database/ }))
          .toHaveAttribute("href", "/h/py/n/n1?panes=database");
        yield* play
          .expect(HtmlLocator.role("menuitem", { name: /^Inputs/ }))
          .toHaveAttribute("href", "/h/py/n/n1?panes=inputs");
        yield* play
          .expect(HtmlLocator.role("menuitem", { name: /^Results/ }))
          .toHaveAttribute("href", "/h/py/n/n1?panes=results");
        yield* play.keydown(
          HtmlLocator.role("menuitem", { name: /^Notebook/ }),
          "Escape",
        );
        yield* play.keydown(
          HtmlLocator.role("button", { name: "Document actions for ledger" }),
          "ArrowDown",
        );
        yield* play
          .expect(HtmlLocator.role("menuitem", { name: /^Database/ }))
          .toBeAbsent();
        yield* play
          .expect(HtmlLocator.role("menuitem", { name: /^Results/ }))
          .toHaveAttribute("href", "/h/other/n/n1?panes=results");
        assert.deepStrictEqual(cold.opened, []);
      }),
  );
});

const composed = host("/", sql, "compose", sql.operations, false, [
  "sql",
  "python",
  "lua",
  "js",
]);
it.layer(composed.layer, { buildPerTest: true })("Composite catalog", (it) => {
  it.effect("names every engine of a notebook by its logo in its row link", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewWeb, props);
      const row = HtmlLocator.role("link", { name: /^forecast/ });
      for (const name of ["DuckDB", "Python", "Lua", "JavaScript"]) {
        yield* play
          .expect(Locator.inside(row, HtmlLocator.role("img", { name })))
          .toExist();
      }
    }),
  );
});

const restricted = host(
  "/h/py/n/n1?panes=database,results",
  readOnly,
  "sqlite",
  sql.operations,
);
it.layer(restricted.layer, { buildPerTest: true })("Unavailable view link", (it) => {
  it.effect("preserves the requested pane and allows selecting an available view", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewWeb, props);
      yield* play
        .expect(
          Locator.inside(
            region("Database view"),
            Locator.text(
              "Database is unavailable for this document. Choose another view above.",
            ),
          ),
        )
        .toExist();
      yield* play
        .expect(Locator.inside(region("Database view"), Locator.text("Mounted for n1")))
        .toBeAbsent();
      yield* play
        .expect(Locator.inside(region("Results view"), Locator.text("Mounted for n1")))
        .toExist();
      yield* play.click(HtmlLocator.role("combobox", { name: "View: Database" }));
      yield* play.click(HtmlLocator.role("option", { name: /^Inputs/ }));
      assert.include(yield* currentUrl, "panes=inputs%2Cresults");
    }),
  );
});

const relationSnapshot = {
  ...readOnly,
  operations: ["mori.relation.query"],
  cells: readOnly.cells.map((cell) =>
    cell.id === "forecast"
      ? {
          ...cell,
          output: {
            mimetype: "text/plain",
            data: "",
            relation: Schema.decodeUnknownSync(Relations.Relation)({
              id: "out",
              execution_id: "a-forecast",
              revision: "same-revision",
              columns: [{ name: "value", type: "VARCHAR" }],
              rows: 1,
            }),
          },
        }
      : cell,
  ),
};
const relationWorkspace = host(
  "/h/py/n/n1?panes=results&cell=forecast",
  relationSnapshot,
  "sqlite",
  relationSnapshot.operations,
  true,
);
const ResultsWeb = App.makeNoDeps([results]);
const relationGateway = Gateway.layer({
  origin: "http://example.test",
  fetch: (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    assert.match(
      path,
      /^\/api\/hosts\/(py|other)\/marimo\/extensions\/mori\.relation\/notebooks\/n1\/executions\/a-forecast\/query$/,
    );
    return Promise.resolve(
      Response.json({
        kind: "page",
        offset: 0,
        total: 1,
        rows: [[path.startsWith("/api/hosts/py/") ? "forecast row" : "ledger row"]],
      }),
    );
  },
});

it.layer(Layer.merge(relationWorkspace.layer, relationGateway), { buildPerTest: true })(
  "Results deep links",
  (it) => {
    it.effect("loads the result from the host named in the route", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ResultsWeb, props);
        yield* play
          .expect(HtmlLocator.role("gridcell", { name: "forecast row" }))
          .toExist();

        const router = yield* Router.Router;
        yield* router.navigate("/h/other/n/n1?panes=results&cell=forecast");
        yield* play
          .expect(HtmlLocator.role("gridcell", { name: "ledger row" }))
          .toExist();
        yield* play
          .expect(HtmlLocator.role("gridcell", { name: "forecast row" }))
          .toBeAbsent();
        assert.deepStrictEqual(relationWorkspace.opened, [
          { host: "py", notebook: "n1" },
          { host: "other", notebook: "n1" },
        ]);
      }),
    );
  },
);

const workspace = host(
  "/h/py/n/n1?panes=graph,runs",
  forecast(["unexecuted", "unexecuted", "unexecuted"]),
);

it.layer(workspace.layer, { buildPerTest: true })("App", (it) => {
  it.effect("highlights a cell selected in one pane in every other pane", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Web, props);

      yield* play.click(HtmlLocator.role("button", { name: /^forecast,/ }));

      assert.include(yield* currentUrl, "cell=forecast");
      yield* play
        .expect(
          Locator.inside(
            region("Runs view"),
            HtmlLocator.role("button", { name: /^forecast/ }),
          ),
        )
        .toHaveAttribute("aria-pressed", "true");
      yield* play
        .expect(
          Locator.inside(
            region("Runs view"),
            HtmlLocator.role("button", { name: /^growth/ }),
          ),
        )
        .toHaveAttribute("aria-pressed", "false");
    }),
  );

  it.effect("switches one pane's view and keeps the other pane", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Web, props);

      yield* play.click(HtmlLocator.role("combobox", { name: "View: Runs" }));
      yield* play.click(HtmlLocator.role("option", { name: /^Variables/ }));

      assert.include(yield* currentUrl, "panes=graph%2Cvariables");
      yield* play.expect(region("Variables view")).toExist();
      yield* play.expect(region("Graph view")).toExist();
      yield* play.expect(region("Runs view")).toBeAbsent();
    }),
  );
});

const drafting = host("/h/py/n/n1?panes=notebook");
const unused = () => Effect.die("This test sends no such command");
const editing = Layer.mergeAll(
  Notebook.SqlCatalog.toLayer(unused),
  Notebook.ScratchRun.toLayer(() => Stream.empty),
  Notebook.CommitBinding.toLayer(unused),
  Notebook.Execute.toLayer(unused),
  Notebook.PreviewSqlDraft.toLayer(unused),
  Gateway.layer({ origin: "http://127.0.0.1:9" }),
);
const DraftingWeb = App.makeNoDeps<View.Requirements<typeof notebook | typeof runs>>([
  notebook,
  runs,
]);

it.layer(Layer.provideMerge(editing, drafting.layer), { buildPerTest: true })(
  "Drafts",
  (it) => {
    it.effect("keeps typed code while its pane shows another view", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(DraftingWeb, props);
        const editor = HtmlLocator.role("textbox", { name: "Code of growth" });

        yield* play.type(editor, "growth = 0.5");
        yield* play.click(HtmlLocator.role("combobox", { name: "View: Notebook" }));
        yield* play.click(HtmlLocator.role("option", { name: /^Runs/ }));
        yield* play.expect(editor).toBeAbsent();
        yield* play.click(HtmlLocator.role("combobox", { name: "View: Runs" }));
        yield* play.click(HtmlLocator.role("option", { name: /^Notebook/ }));

        yield* play.expect(editor).toHaveValue("growth = 0.5");
      }),
    );
  },
);

const source = "v1.host.path.file";
const editor = HtmlLocator.role("textbox", { name: "Code of growth" });
const status = (text: string) =>
  Locator.inside(
    HtmlLocator.role("navigation", { name: "Document" }),
    Locator.text(text),
  );

/**
 * The app on a document whose host the test stops and starts, with what the gateway
 * answers for the document's locator.
 */
const restarting = () => {
  const live = forecast(["current", "current", "current"]);
  const served = host(`/source/${source}?panes=notebook`);
  const answers = {
    link: { host: "py", notebook: "n1", source },
    up: true,
    listed: true,
  };
  const streams = new Map<
    string,
    Queue.Queue<Snapshot.Snapshot, Notebook.Disconnected>
  >();
  const layer = Layer.provideMerge(
    editing,
    Layer.merge(
      served.layer,
      Layer.mergeAll(
        Gateway.ResolveNotebook.toLayer(() =>
          Effect.gen(function* () {
            if (!answers.up) {
              return yield* new Gateway.HostAway({
                message: "The host is not running.",
              });
            }
            if (!answers.listed) {
              return yield* new Gateway.Rejected({ message: "The file is gone." });
            }
            return answers.link;
          }),
        ),
        Notebook.Live.toLayer((target) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const queue = yield* Queue.make<
                Snapshot.Snapshot,
                Notebook.Disconnected
              >();
              yield* Queue.offer(queue, live);
              streams.set(target.host, queue);
              return Stream.fromQueue(queue);
            }),
          ),
        ),
      ),
    ),
  );
  const stream = (name: string) => {
    const queue = streams.get(name);
    if (queue === undefined) {
      throw new Error(`Nothing follows a notebook of ${name}`);
    }
    return queue;
  };

  return {
    answers,
    layer,
    followed: () => [...streams.keys()],
    lose: Effect.suspend(() =>
      Queue.offer(stream("py"), { ...live, phase: "replay", connection: "connecting" }),
    ),
    find: Effect.suspend(() => Queue.offer(stream("py"), live)),
    end: (error: Notebook.Disconnected) =>
      Effect.suspend(() => Queue.fail(stream("py"), error)),
  };
};

const restarted = restarting();
it.layer(restarted.layer, { buildPerTest: true })("A host that restarts", (it) => {
  it.effect("keeps the document on screen, then opens it where it is now", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(DraftingWeb, props);
      yield* play.type(editor, "growth = 0.5");

      restarted.answers.up = false;
      yield* restarted.lose;
      yield* play.expect(status("Reconnecting…")).toExist();
      yield* TestClock.adjust("2 seconds");
      yield* play
        .expect(status("Host stopped, waiting for it to start again"))
        .toExist();
      yield* play.expect(editor).toHaveValue("growth = 0.5");
      yield* play.type(editor, "growth = 0.55");

      restarted.answers.up = true;
      restarted.answers.link = { host: "py2", notebook: "n7", source };
      yield* TestClock.adjust("2 seconds");
      yield* play.expect(status("Live · 3 cells")).toExist();
      yield* play.expect(editor).toHaveValue("growth = 0.55");
      yield* play.expect(Locator.text("edited here")).toExist();
      assert.deepStrictEqual(restarted.followed(), ["py", "py2"]);
      assert.include(yield* currentUrl, `/source/${source}`);
    }),
  );
});

const blinking = restarting();
it.layer(blinking.layer, { buildPerTest: true })("A connection that drops", (it) => {
  it.effect("goes on with the document once its stream is back", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(DraftingWeb, props);
      yield* blinking.lose;
      yield* play.expect(status("Reconnecting…")).toExist();
      yield* blinking.find;
      yield* play.expect(status("Live · 3 cells")).toExist();

      blinking.answers.listed = false;
      yield* TestClock.adjust("10 seconds");
      yield* play.expect(status("Live · 3 cells")).toExist();
      assert.deepStrictEqual(blinking.followed(), ["py"]);
    }),
  );
});

const missing = restarting();
it.layer(missing.layer, { buildPerTest: true })(
  "A host back without the file",
  (it) => {
    it.effect("says why the document is unavailable and shows its unsent code", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(DraftingWeb, props);
        yield* play.type(editor, "growth = 0.5");
        missing.answers.listed = false;
        yield* missing.lose;
        yield* play.expect(status("Reconnecting…")).toExist();
        yield* TestClock.adjust("2 seconds");

        yield* play.expect(Locator.text("The file is gone.")).toExist();
        yield* play
          .expect(
            Locator.inside(
              HtmlLocator.role("region", { name: "Code you have not sent" }),
              Locator.text("growth = 0.5"),
            ),
          )
          .toExist();
      }),
    );
  },
);

const deleted = restarting();
it.layer(deleted.layer, { buildPerTest: true })("A deleted document", (it) => {
  it.effect("shows the code nobody sent, to copy", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(DraftingWeb, props);
      yield* play.type(editor, "growth = 0.5");
      yield* deleted.end(
        new Notebook.Disconnected({
          reason: "removed",
          message: "This document was deleted from its host.",
        }),
      );

      yield* play
        .expect(Locator.text("This document was deleted from its host."))
        .toExist();
      yield* play.expect(status("No longer on its host")).toExist();
      yield* play.expect(Locator.text("growth = 0.5")).toExist();
      yield* play
        .expect(HtmlLocator.role("button", { name: "Copy the code of growth" }))
        .toExist();
      // Nothing looks for a document its host says is gone.
      yield* TestClock.adjust("10 seconds");
      yield* play.expect(Locator.text("growth = 0.5")).toExist();
    }),
  );
});

const composite = host("/h/py/n/n1?panes=graph,variables,runs", tier());

it.layer(composite.layer, { buildPerTest: true })("Composite workspace", (it) => {
  it.effect(
    "selects a producer in Variables and highlights it in the Graph and Runs panes",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Web, props);

        yield* play.click(HtmlLocator.role("button", { name: /^tier, JavaScript/ }));
        const selected = region("Selected cell");
        yield* play
          .expect(Locator.inside(selected, Locator.text("update 3")))
          .toExist();
        yield* play.click(
          Locator.inside(selected, HtmlLocator.role("button", { name: "threshold" })),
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

const nudged = host("/h/py/n/n1?panes=graph");

it.layer(nudged.layer, { buildPerTest: true })("App nudges", (it) => {
  it.effect("runs the accepted parameter revision from the hint", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Web, props);

      yield* play.click(HtmlLocator.role("button", { name: "Increase growth" }));
      yield* play
        .expect(HtmlLocator.role("button", { name: "Increase growth" }))
        .toBeDisabled();
      assert.equal(nudged.sent[0], "edit growth = 0.088");
      assert.sameMembers(nudged.sent.slice(1), ["run growth@etag-2", "save doc-2"]);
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
          .expect(HtmlLocator.role("button", { name: /^Run (document|stale)/ }))
          .toBeDisabled();
        assert.deepStrictEqual(streaming.sent, []);
      }),
    );
  },
);

const holding = (): Snapshot.Snapshot => {
  const notebook = forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.09");
  const [growth, held, summary] = notebook.cells;
  return {
    ...notebook,
    cells: [growth, { ...held, manual: true }, { ...summary, waitsFor: "forecast" }],
  };
};

const held = host("/h/py/n/n1?panes=graph,runs", holding());

it.layer(held.layer, { buildPerTest: true })("App with a manual cell", (it) => {
  it.effect(
    "runs stale cells from the header and leaves the cells a manual cell holds",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Web, props);

        yield* play
          .expect(
            Locator.inside(
              region("Runs view"),
              Locator.text("Waits for a cell you run", { exact: false }),
            ),
          )
          .toExist();
        yield* play.click(HtmlLocator.role("button", { name: /^Run stale/ }));
        assert.deepStrictEqual(held.sent, ["run growth@etag-growth = 0.09"]);
      }),
  );
});

const unsavedIdle = (): Snapshot.Snapshot => ({
  ...forecast(["current", "current", "current"]),
  runtime: { id: "rt1", status: "ready", message: null, failed: false },
  document: {
    etag: "doc-3",
    version: 3,
    order: ["growth", "forecast", "summary"],
    orderEtag: "order-1",
    savedEtag: "doc-1",
    saved: false,
  },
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
    version: 3,
    order: ["growth", "forecast", "summary"],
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
