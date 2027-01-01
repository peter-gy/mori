# @mori/clients

Follow and drive any marimo host from a terminal, a browser, or an agent through the host protocol.

```ts
import * as AsciiGraph from "@mori/clients/AsciiGraph";
import * as Freshness from "@mori/clients/Freshness";
import * as Session from "@mori/clients/Session";
import * as Words from "@mori/clients/Words";

const client = Session.connect({
  url: "http://127.0.0.1:2718/api/marimo/v1",
  token,
  attachment: { kind: "cli", name: "my-tool" },
});
const session = new Session.NotebookSession(client.notebook("n1"));
const state = await session.ready;

console.log(AsciiGraph.render(state));
for (const [cellId, cell] of Freshness.compute(state)) {
  console.log(cellId, Words.glyph(cell), Words.describe(cell));
}
session.close();
```

A session talks to its host through the Effect client derived from `@mori/protocol`, so the same code works with a mori host, a stock marimo server, or any other host. It folds the notebook stream into one immutable state with the client's reducers and calls subscribers after every event, which is how `mori watch`, the web app, and `mori audit` share one view of the notebook. A live edit publishes its cell records and ends with the document. The session exposes those cells together with the document revision that orders them. On a fresh attachment, wait for `session.ready` before reading the snapshot. `state.phase` is `live` while the state is complete and current. After a lost connection or a `reset`, it is `replay` until the stream is `ready` again, and the session goes on showing the state it had, so a view stays up while the notebook catches up. Act on a state only in the `live` phase. `Session.analysis` returns the analysis only while it describes the current document.

An Effect program follows a notebook with `Session.follow`, which closes the session with the scope. `Edit.apply` makes changes to what the session shows and succeeds once it shows the result. `Client.answer` turns any other request into an effect that fails with `RequestRefused` when the host answered with a problem, and with `RequestUnanswered` when no answer came.

```ts
import * as Client from "@mori/clients/Client";
import * as Edit from "@mori/clients/Edit";
import * as Session from "@mori/clients/Session";

const session = yield * Session.follow(client.notebook("n1"));
yield *
  Edit.apply(session, [
    { kind: "replace_cell", cell: { id: "growth", code: "growth = 0.09" } },
  ]);
const cells = Session.revisions(session.state, ["growth"]);
const { id } = yield * Client.answer((signal) => session.client.run({ cells, signal }));
```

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

## Requests that lose their answer

A `Client` makes the `Idempotency-Key` of every mutation. When no answer arrives within 20 seconds, the answer breaks off, or it is a 5xx other than 501, the host may or may not have done the work, so the client sends the request again with the same key, up to three times within a minute. After that the promise rejects, or answers the 5xx, and the outcome is unknown. The client keeps the key for four minutes and gives it to the next identical request, one with the same operation, target and payload, so trying again never does the work twice. Any other answer settles the request and retires its key. Share one `Client` for each host, since another one knows nothing of its keys. A caller that outlives its client, such as a page that loads again, passes `key` to `edit`, `run`, `save`, `configure` or `commitBinding` and sends the same request with the same key later. An identical request that got no answer still gives its key to the next one, so keep the key that `onKey` reports before the request leaves. Those keys lack the client's `sessionId`, so `isOwnRequest` does not recognize them.

The key goes to an identical request only while nothing shows that it would ask for something new. It retires once a stream of the same client shows a record with it as `request_id`, and once the host accepts a later request from the same client that replaces or ends what the first one did. An edit, a save or a configuration does so for earlier changes and runs of the notebook, a rename for earlier renames, an interrupt for runs, and a stop or a restart for runs and starts. Changing a cell back and then making the change again therefore makes it, and running a cell again after an interrupt runs it again. A custom event or an answer to an input happens once whatever else the notebook does. Each `interrupt`, `stop`, `restart` and `cancel` acts on what runs at that moment, so it always gets a key of its own.

When an earlier try may have reached the host, only the host's own answer settles the request. A `401`, `403`, `408`, `425` or `429`, or a gateway's `404 host-unavailable`, then leaves the outcome unknown, and the promise rejects.

A host answers a request that comes again with its first answer. When the change behind that answer no longer stands, as when another client took it back, a mori host marks the answer with `Mori-Replay: superseded`, and the client sends the request once more with a key of its own, so the change is made. With a host that has no such header, such as `marimo edit`, the client goes by what its streams have shown. A change that another client took back is then made again once a stream of the client showed that it was gone, and until then it stays taken back.

An edit or a configuration that is stale because the document already holds what it asks for succeeds, whoever put it there. An edit whose answer was lost is therefore not reported as refused by a host that restarted and forgot it. A `412` says that the document holds something else.

```ts
const run = () => client.notebook("n1").run({ cells: [{ id: "growth" }] });

const first = await run().catch(() => undefined);
// Joins the first run if the host accepted it and no stream showed it yet.
const reply = first ?? (await run());
```

Keys start with the client's `sessionId`, so `client.isOwnRequest` and `session.isOwnEvent` recognize the events a client's own requests caused. `state.requests` gives the run of each request by its key, also when several commits share one that waited. `mayHaveRun` from `@mori/clients/Mutations` says whether an answer's status leaves open that the host did the work.

## Streams that end

A stream reconnects after a lost connection, waiting 250 milliseconds at first and up to five seconds as failures repeat. A host that stays silent for 45 seconds counts as a lost connection. A request for a notebook's stream that gets no answer is given up after ten seconds, and each one after it in a row waits twice as long, up to 45 seconds, so a busy host is still reached. The stream waits the same way, for as long as it takes, for a host that a proxy answers for with `502`, `503` or `504`, or that a gateway answers for with `404 host-unavailable`. Meanwhile `state.status` is `connecting`, and a session goes on showing the notebook as it last was. It ends for good in three cases, which a session reports in `session.error`:

- `NotebookRemoved`, once the host removed the notebook and ended its stream.
- `StreamRefused`, when the host refuses the stream, such as with a `401`, or answers `408`, `429` or `500` a fourth time in a row. Its `reason` is the problem type or the gateway's code.
- `EventUnreadable`, when an event this version knows by name does not have its declared shape, which the error names, or when an event is larger than 64 Mi characters. An output travels in one event, so an image of up to about 48 MB fits.

`session.settled(runId)` waits until a run completes. It rejects with `RunLost` once the stream shows that the host no longer keeps the run, as after a restart, and with `SessionTimeout` when nothing is known in time. When the stream shows nothing of the run for a second, the session asks the host for it on a stream of that run alone. A caller with a condition of its own takes `session.dropped(runId)` when the host accepts the run, and asks it at each state.

A client works with hosts newer than itself. An event name it does not know arrives as an `UnknownEvent`, and a kind of run origin or execution outcome it does not know as `{ kind: "unknown", name }`. `Events.kindOf` gives the name to show. Sessions fold `marimo.breakpoints` and `marimo.configuration` records into `NotebookState`.

## Freshness

`Freshness.compute` applies the protocol's rules for result freshness, including outdated upstream results, and gives an outdated result's reason: `replaced`, `updated`, or `edited`. A notebook keeps its results across a runtime restart, so a result stays current after its runtime stops. `Freshness.residency` says whether the live runtime holds each result's values: `live`, `ended` after a stop or a restart, and `restored` while the notebook has no runtime, such as when a host opened it with a session cache's results. `Judgments.of` computes freshness, residency and syntax together, and which cells need a run. `Stale.read` decides that for the whole notebook: a cell needs a run when it never ran, is outdated, or lost its values, and also when what kept it from running is gone. `needs.stale` lists the cells to run, without manual cells and the cells that wait for one. A cell that failed on its own code stays out until someone names it, and so do a disabled cell and the cells below it. `Graph.build` lays the analysis out in layers with labelled edges and cycles. `MarimoSyntax` reads marimo's Python cells for hosts that publish no syntax, and writes SQL and Markdown cells with a private marimo import.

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
