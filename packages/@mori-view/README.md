# @mori/view

Live notebook models and the view contract for mori's custom clients, built on [`effect/ui`](https://github.com/Effect-TS/effect/tree/main/ai-docs/src/90_ui).

A view is an `effect/ui` component that takes `View.Props`, reads the notebook from the `Notebook.Live` query, and emits `View.Events.Selected` when the user picks a cell. The app gives every pane the same props, so all views of a notebook follow one stream and highlight one selection.

```ts
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Notebook from "@mori/view/Notebook";
import * as View from "@mori/view/View";

const OutlineMessage = UiSchema.TaggedEnum({ ClickedCell: { cell: Schema.String } });

const Outline = Html.component({
  name: "Outline",
  props: View.Props,
  model: Schema.Struct({}),
  message: OutlineMessage,
  events: View.Events,
  queries: {
    notebook: { query: Notebook.Live, args: ({ props }) => View.target(props) },
  },
}).make({
  init: () => ({}),
  update: {
    ClickedCell: ($, { cell }) => $.emit(View.Events.Selected({ cell })),
  },
  view: (h) =>
    AsyncResult.isSuccess(h.queries.notebook)
      ? h.ol.children(
          h.queries.notebook.value.cells.map((cell) =>
            h.li
              .key(cell.id)
              .attr("data-status", cell.status)
              .on("click", OutlineMessage.ClickedCell({ cell: cell.id }))
              .children(cell.label),
          ),
        )
      : h.p("Connecting…"),
});

export const outline = View.define({
  id: "outline",
  title: "Outline",
  description: "Cell labels in document order.",
  icon: "notebook",
  component: Outline,
});
```

A view that shows a cell in a form another view tells better can emit `View.Events.Opened({ cell, view: "notebook" })`. The workspace selects the cell and shows it in a pane of that view, opening one beside the asking pane when none shows it. A phone, which has room for one view, goes to that view.

The workspace puts a view into a pane that scrolls and that is a CSS container named `pane`. Style a narrow pane with `@container pane (max-width: 560px)`, which matches on a phone and beside another pane on a desktop. On a phone the header and the bar of views lie over the pane, whose padding keeps content, `height: 100%` and `position: sticky` clear of them. A view that covers its pane with `position: absolute` keeps its controls clear with `var(--pane-top, 0px)` and `var(--pane-bottom, 0px)`.

A view with a place of its own, such as a table that opens from a list, emits `View.Events.Placed({ place })` and shows the place its `place` prop names. The app keeps it in the address, so a reload and the browser's Back find it. Emit `null` to return to the start of the view.

Register `outline` with the built-in views in the web app's [main.ts](../../apps/@mori-web/src/main.ts). Its id appears in workspace URLs, such as `?panes=outline,graph`, and `icon` names an icon from [`@mori/design`](../@mori-design/README.md).

Declare `readOperations: ["mori.sql.catalog"]` when a view needs to read the database catalog. The app uses a notebook's advertised operations to offer the view in its catalog and pane menus. A direct link keeps its requested pane and explains when the notebook cannot supply the required data. Check write permissions separately with `View.permits(snapshot, operation)` before starting an action.

Set `defaultPane: { slot: "companion", priority: 10 }` to make a view a companion candidate when a workspace URL leaves out `panes`. Higher priority wins among available views in a slot. A `when` list can condition the preference on an advertised operation or retained bindings or prompts.

## The snapshot

`Notebook.Live` is a stream query keyed by `{ host, notebook }`. It follows the notebook's event stream through [`@mori/clients`](../@mori-clients/README.md) and folds each state into a `Snapshot.Snapshot`: cells in document order with their dependency layer, parents and children, the freshness of their latest result (`current`, `outdated` with a `reason` and a `detail` sentence, `queued`, `running`, `failed`, `skipped`, `cancelled`, or `unexecuted`), output media, console entries, and the language, source parameters, and SQL span the host declares in `mori.syntax`, or that the marimo convention gives a host that declares none. The snapshot also holds the 50 most recent runs with their executions, variables with revisions, attachments, the runtime, and the 30 most recent custom events. Timestamps are epoch milliseconds.

Every component that watches the same notebook shares one stream, and the host lists the page as attached while it is open. The stream closes three seconds after the last watcher leaves. Successive snapshots share every part that did not change, so a view can compare a cell by identity to know whether to draw it again. Helpers in [Snapshot.ts](src/Snapshot.ts) answer common view questions: `stale`, `upstream`, `downstream`, `results` and `ran` for which cells just got a new result, `withParameter`, `step`, and `featured` for rewriting a declared literal such as `growth = 0.08`, and `sqlFrame` and `sqlSpan` for finding a cell's SQL in its source or in a draft that keeps the code around it. `results` and `ran` return a `Map` by cell id, and a view that keeps per-cell state keys it the same way, since a host may name a cell `constructor` or `__proto__`.

A cell also carries its `config` (column, disabled, hidden code, expanded output) and the `inputs` its latest execution asked for, such as Python's `input()`, in the same `seq` order as its `console`. `document.saved` says whether the current document has reached storage, and `document.savedEtag` names the document that last did.

`Notebook.ready(result)` returns the snapshot of a `Live` result once its stream has sent the whole snapshot and is connected, and undefined before that or while the query switches to another notebook. Cells arrive before their results, so a command chosen from the cells, such as running every stale one, waits for `ready`. While the stream catches up after a lost connection or a reset, the snapshot keeps the notebook as it last was, in the `replay` phase. Keep showing it and let people go on typing, and disable what would reach the host until `ready` answers again.

While the host cannot be reached, `Live` keeps retrying and the snapshot's `connection` is `connecting`. A host that starts again has a new gateway id and gives its notebooks new ids, so ask `Gateway.ResolveNotebook` where the notebook's source locator leads now and follow that target. It fails with `HostAway` while the host is stopped, and with `SessionRequired` once the gateway itself started again and wants a new launch link. `Live` waits for that session as it does for a host.

A `Live` result fails once its stream ends for good. `Notebook.stopped(failure)` gives the sentence to show in its place, with the reason `removed` when the host says it has no such notebook.

## Commands

The notebook's operations are `Command.Service`s whose results a component maps with `Command.match`:

```ts
import { Command } from "effect/ui";
import * as Notebook from "@mori/view/Notebook";

// In an update:
$.run(
  Notebook.Run.make({ target, cells: [{ id: cell.id, etag: cell.etag }] }).pipe(
    Command.match({
      onSuccess: (run) => Message.SucceededRun({ run }),
      onFailure: (error) => Message.FailedOperation({ error }),
    }),
  ),
);
```

`Edit` takes the etags the page showed, as `Snapshot.read` gives them, and `Edit.Change` values from `@mori/clients/Edit`, plans them against the notebook's session, applies them atomically, and succeeds with `Accepted`, the etags the host gave the document and each touched cell, and the `version` of each. An etag names content, so a change that someone takes back at once brings the earlier etag back. Compare versions to tell whether the stream shows an edit: it does once `document.version`, or the `version` of the cell the edit wrote, has caught up. A cell another client changed first fails with an `OperationFailed` whose `status` is `412` and whose `current` is the cell's etag now. A draft names the etag it started from as the change's `base_etag`, so a change made while it was typed fails and the draft stays as it was. A change the planner refuses, such as new settings for a cell whose code the host withholds, fails with status `400` before it reaches the host.

`Run` takes an optional etag for each cell and runs that cell only if it still has that revision. Pass the etag `Accepted` gave an edit to run exactly what the edit wrote. `Run` starts the runtime when the host reports `no-runtime`, then retries while the host answers `409` for a runtime that is still starting. `Write` puts a whole cell in place of the revision its `base` names, so a view can change a cell again before the stream shows the last change, and `Settle` runs cells and then saves the document. Closing the component that asked ends its wait for an `Edit`, `Run` or `Save` and not the work, so an edit the host took also reaches the file. `Write`, `Settle`, `Configure` and `CommitBinding` take a `key` that names the request. A page that loads again sends the same request with the same `key`, and the host does its work once. `Save` writes the document to storage with `If-Match`, so a document that changed since the view read its etag fails with `412` and `current` set to the document's etag. `Reply` answers a pending input with a `Redacted` value. `Control` starts, stops, restarts, or interrupts the runtime, answering any start decision with the first option the host offers. `Cancel` ends one run.

A view can edit a live runtime input when the notebook advertises `mori.binding.commit`. Read the controls in `snapshot.bindings` and capture the binding’s `runtime_id` and `revision` when the edit begins. Submit its new JSON value with `Notebook.CommitBinding`. The receipt carries the accepted value, and each attached client sees the new revision on its notebook stream. A changed revision or replaced runtime rejects the stale edit.

An `OperationFailed` with status `0` means that the host never confirmed the operation, so it may already be done. The page's client for a host has by then sent the request several times under one `Idempotency-Key`, and it decides whether the same command sent again asks for that work or for more, so commands take no keys. [Requests that lose their answer](../@mori-clients/README.md#requests-that-lose-their-answer)

## Gateway and hosts

The models reach hosts through a [`@mori/gateway`](../@mori-gateway/src/Gateway.ts), which serves the page and adds each host's token. Provide `Gateway.layerBrowser` in the entry module and `Notebook.layer`, `Host.Notebooks.layer`, and the `Gateway` queries in the component that owns their lifetime:

```ts
import { Component } from "effect/ui";
import { BrowserHost } from "effect/ui/html";
import { Layer } from "effect";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import * as Notebook from "@mori/view/Notebook";

const Root = RootNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(Notebook.layer, Host.Notebooks.layer, Gateway.Hosts.layer),
  ),
);

BrowserHost.mount(Root, props, element).pipe(Layer.provide(Gateway.layerBrowser()));
```

`Gateway.authenticate` trades the key from a launch link for a session token, and every later request of the page, its notebook streams included, sends it as `Authorization: Bearer <token>`. `Gateway.layerBrowser` keeps the token in the tab's `sessionStorage`, or in memory when the browser blocks storage, so a reload keeps the session. `Gateway.Hosts` lists the hosts and refetches every four seconds to find new ones. `Host.Notebooks` reads one host's catalog, which the gateway folds from the host's stream, and refetches it every five seconds while the page is visible. All panes and runtime commands for an open notebook share one attachment. Browsers allow six connections to one origin over HTTP/1.1, and each open event stream holds one, so a page keeps a stream open only for the notebook it shows.

The catalog projects each project’s `operations`. Use `Host.creatable(catalog)` to find projects whose host and project grant `notebook.create`. `Manage.ManageNotebook` runs standard notebook operations and invalidates the catalog for the affected host.

The catalog model exposes each composite notebook’s `engines` list. Its entries come from the notebook’s `mori.composite` record and follow each document revision.

A cell exposes its source in `code`, and in a composite document the kind of its engine in `engine`, which is null when the host knows no engine for it. Each analysis diagnostic retains its source, kind, severity, and range. A featured parameter requires edit permission and ranks ahead of parameters with fewer downstream cells.
