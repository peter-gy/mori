/**
 * The app's services on a host with one notebook, for plays of the whole app.
 *
 * @module
 */
import { Router } from "effect/ui";
import { Html } from "effect/ui/html";
import { TestHost } from "effect/ui/testing";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import { Effect, Layer, Stream } from "effect";
import * as Agent from "../src/agent/Agent.ts";
import * as App from "../src/App.ts";
import { AppRoute } from "../src/routes.ts";
import { tab } from "./browser.ts";
import { forecast } from "./notebooks.ts";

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
export const host = (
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
        sent.push(`edit ${changes.map((change) => change.kind).join()}`);

        return { document: "doc-2", version: 2, cells: [] };
      }),
    ),
    Notebook.Write.toLayer(({ cell }) =>
      Effect.sync(() => {
        sent.push(`edit ${cell.code}`);

        return {
          document: "doc-2",
          version: 2,
          cells: [{ id: cell.id, etag: "etag-2", version: 2 }],
        };
      }),
    ),
    Notebook.Settle.toLayer(({ cells, document }) =>
      Effect.sync(() => {
        if (cells.length > 0) {
          sent.push(`run ${cells.map((cell) => `${cell.id}@${cell.etag}`).join()}`);
        }
        if (document !== null) {
          sent.push(`save ${document}`);
        }

        return { run: null, save: null };
      }),
    ),
    Notebook.CommitBinding.toLayer(() => Effect.die("This test changes no input")),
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
    tab(),
    // Node has no WebMCP, so the agent registers no tools and reaches no gateway.
    Agent.layer.pipe(Layer.provide(Gateway.layer({ origin: "http://127.0.0.1:9" }))),
  ).pipe(
    Layer.provideMerge(Router.memory({ routes: AppRoute, url })),
    Layer.provideMerge(TestHost.layer()),
  );

  return { sent, opened, layer };
};

/** The app's props at the router's address. */
export const props = Effect.map(Router.currentRoute(AppRoute), (route) => ({
  route,
  initialLaunchKey: null,
}));
