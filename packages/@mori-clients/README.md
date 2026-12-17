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

A session talks to its host through the Effect client derived from `@mori/protocol`, so the same code works with a mori host, a stock marimo server, or any other host. It folds the notebook stream into one immutable state with the client's reducers and calls subscribers after every event, which is how `mori watch`, the web app, and the auditor agent share one view of the notebook. A live edit publishes its cell records and ends with the document. The session exposes those cells together with the document revision that orders them. On a fresh attachment, wait for `session.ready` before reading the snapshot. `Session.analysis` returns the analysis only while it describes the current document.

`Edit.plan` turns an edit into one request. A caller passes the state it holds, the etags it observed as an `Edit.Read`, and its intent as `Edit.Change` values that name cells by id, and gets back the changes with a `base_etag` on each, or an `InvalidEditError` whose `reason` says why it refused, such as `unread` for a cell the read does not name. The host applies the group atomically or answers `412 precondition-failed` with the document and the cell as they are now. The caller then plans again from a new read, or keeps its change as a draft beside the host's record.

```ts
import * as Edit from "@mori/clients/Edit";
import { Result } from "effect";

const state = await session.ready;
const planned = Edit.plan(state, Edit.read(state), [
  { kind: "replace_cell", cell: { id: "growth", code: "growth = 0.09" } },
]);
if (Result.isSuccess(planned)) {
  const edited = await session.client.edit(planned.success.changes);
  if (!edited.ok && edited.problem._tag === "PreconditionFailedProblem") {
    console.log("changed elsewhere:", edited.problem.cell?.code);
  }
}
```

Each `Client` tags generated `Idempotency-Key` headers with its `sessionId` prefix so `client.isOwnRequest` and `session.isOwnEvent` attribute echoed stream events in O(1) without tracking a set of pending keys. `isDefinitiveRejection` distinguishes 4xx protocol rejections (including `UnknownProblem`) that retire a request key from 5xx or transport failures that remain safe to retry. Event streams enforce a 45-second heartbeat timeout, preserve unknown event names as `UnknownEvent`, and fold `marimo.breakpoints` and `marimo.configuration` records into `NotebookState`.

`Freshness.compute` applies the protocol's rules for result freshness, including outdated upstream results, and gives an outdated result's reason: `replaced`, `updated`, or `edited`. A notebook keeps its results across a runtime restart, so a result stays current after its runtime stops. `Freshness.residency` says whether the live runtime holds each result's values: `live`, `ended` after a stop or a restart, and `restored` while the notebook has no runtime, such as when a host opened it with a session cache's results. `Freshness.needsRun` combines the two. `Freshness.stale` picks the cells a run of the stale cells runs, over `Session.dependents`: those that need a run, other than manual cells and the cells waiting for one. A failed cell whose result is current stays out until someone names it. `Graph.build` lays the analysis out in layers with labelled edges and cycles. `MarimoSyntax` reads marimo's Python cells for hosts that publish no syntax, and writes SQL and Markdown cells with a private marimo import.

`AuditorAgent.auditAndPatch` runs stale cells and publishes a `mori.audit.completed` event when permitted. On marimo, Python, SQL and composite documents it also writes a Markdown report to `mori_audit`. Pass `patch: false` to leave the document unchanged. The auditor retries insertion if another client changes the order. If another client edits, creates or deletes the summary during the audit, the auditor leaves that change intact and returns the report with `summary: null`.

## Read a published value

Run a cell that binds `price`, such as `const price = 17;` in a JavaScript
notebook. Use its host API URL, bearer token, and notebook ID to read the value
at the revision published in the notebook stream.

```ts
import * as Session from "@mori/clients/Session";
import { Effect } from "effect";

export async function readPrice(url: string, token: string, notebookId: string) {
  const client = Session.connect({ url, token });
  const session = new Session.NotebookSession(client.notebook(notebookId));

  try {
    const state = await session.ready;
    const price = [...state.variables.values()].find((v) => v.name === "price");
    if (!price) {
      throw new Error("Run the cell that binds price first.");
    }

    const response = await Effect.runPromise(
      session.client.readValue(price.name, price.revision, "application/json"),
    );
    if (!response.ok) {
      throw new Error(`Could not read price (HTTP ${response.status})`);
    }

    return {
      value: await response.json(),
      capture: response.headers.get("mori-capture"),
      digest: response.headers.get("mori-digest"),
      capturedAt: response.headers.get("mori-captured-at"),
    };
  } finally {
    session.close();
  }
}
```

With `const price = 17;`, `value` is the number `17` and `capture` is
`"sample"`. The other headers give the SHA-256 digest of the response bytes
and the capture timestamp. The host and notebook must both offer
`mori.value.read`.

For a table binding, request `application/vnd.apache.arrow.stream` and pass
the response bytes from `await response.arrayBuffer()` to an
[Apache Arrow IPC reader](https://arrow.apache.org/docs/js/). A `406` problem
lists the available encodings in `encodings`. A `412` means the requested
revision was replaced or unbound. Wait for the session to reflect the change
before choosing whether to read its new revision.
