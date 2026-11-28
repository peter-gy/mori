# @mori/clients

Follow and drive any marimo host from a terminal, a browser, or an agent through the host protocol.

```ts
import * as AsciiGraph from "@mori/clients/AsciiGraph";
import * as Freshness from "@mori/clients/Freshness";
import * as Session from "@mori/clients/Session";

const client = Session.connect({
  url: "http://127.0.0.1:2718/api/marimo/v1",
  token,
  attachment: { kind: "cli", name: "my-tool" },
});
const session = new Session.NotebookSession(client.notebook("n1"));
const state = await session.ready;

console.log(AsciiGraph.render(state));
for (const [cellId, cell] of Freshness.compute(state)) {
  console.log(cellId, Freshness.glyph(cell), Freshness.describe(cell));
}
session.close();
```

A session talks to its host through the Effect client derived from `@mori/protocol`, so the same code works with a mori host, a stock marimo server, or any other host. It folds the notebook stream into one immutable state with the client's reducers and calls subscribers after every event, which is how `mori watch`, the web app, and the auditor agent share one view of the notebook. The stream delivers a cell before the document that orders it, so wait on `document` when an edit's order matters. `Session.analysis` returns the analysis only while it describes the current document.

`Freshness.compute` applies the protocol's rules for result freshness, including outdated upstream results, and `Graph.build` lays the analysis out in layers with labelled edges and cycles. `SqlDisplay` shows `mo.sql` and `mo.md` cells as SQL and Markdown and writes edits back in the layout marimo's editor uses.

`AuditorAgent.auditAndPatch` attaches as an agent, runs stale cells, writes a summary cell guarded by the etags it audited, and publishes a `mori.audit.completed` event. When another client edits the same part of the document first, the host answers `412 precondition-failed` and the auditor rebases its edit onto the document the problem carries.
