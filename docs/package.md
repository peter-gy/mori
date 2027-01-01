# mori

Serve reactive documents from your own Node.js program, and follow and change them from any client, over the [marimo host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md).

A reactive document is a set of cells together with the results of running them. The protocol and this API call it a notebook. A host owns the notebooks and serves them over HTTP, a backend runs their cells, and a client reads their state from an event stream and asks for changes with operations. [Principles](https://github.com/peter-gy/mori/blob/main/docs/principles.md) explains this model.

## Install

Pin a commit of the [`package`](https://github.com/peter-gy/mori/commits/package) branch, whose commits each hold the compiled package. The other branches hold the sources of the workspace, which cannot be installed as a dependency.

```json
{
  "type": "module",
  "dependencies": {
    "effect": "4.2.1",
    "mori": "github:peter-gy/mori#<package commit>"
  }
}
```

[Effect](https://effect.website) is the TypeScript library that hosts and backends are written with. The message of a `package` commit names the source commit it was built from. The branch only grows, so a pinned commit stays available. Installing the package runs no script, so pnpm needs no `allowBuilds` entry for it.

The package contains ES modules for Node.js 24.16 or later in version 24, and 26 or later. TypeScript needs `moduleResolution` set to `NodeNext` or `Bundler`, and `@types/node` for the modules under `mori/core`.

## Serve a notebook

Save this program as `host.ts`. Each cell of its document is a list of numbers and ids of earlier cells, and its value is their sum. The first half is the backend, and the second half serves one notebook that uses it.

```ts
import { once } from "node:events";
import { Effect, Result, Schema } from "effect";
import * as Backend from "mori/core/Backend";
import * as Host from "mori/core/Host";
import * as Http from "mori/core/Http";
import * as Ids from "mori/core/Ids";
import { Schemas } from "mori/core/Protocol";
import type * as Protocol from "mori/core/Protocol";
import * as Runner from "mori/core/Runner";

class CellError extends Schema.TaggedError<CellError>()("CellError", {
  message: Schema.String,
}) {}

/** The value of a cell, and the revision under which clients know it. */
interface Bound {
  readonly value: number;
  readonly revision: Protocol.Revision;
}

const isNumber = (word: string) => !Number.isNaN(Number(word));

const add = (words: ReadonlyArray<string>, bound: ReadonlyMap<string, Bound>) =>
  Effect.forEach(words, (word) => {
    const value = isNumber(word) ? Number(word) : bound.get(word)?.value;
    return value === undefined
      ? Effect.fail(new CellError({ message: `${word} has no value` }))
      : Effect.succeed(value);
  }).pipe(Effect.map((values) => values.reduce((sum, value) => sum + value, 0)));

const backend: Backend.Make = Effect.fnUntraced(function* ({ report }) {
  const runner = yield* Runner.make({ report });

  const evaluate = Effect.fnUntraced(function* (run: Backend.CellRun) {
    const cells = [...run.document.cells.values()];
    const last = cells.findLastIndex(({ id }) => run.cellIds.includes(id));
    const planned = cells
      .slice(0, last + 1)
      .map((cell) => ({ cell, executionId: Ids.execution() }));
    yield* report(
      Backend.Event.Planned({
        runId: run.runId,
        executions: planned.map(({ cell, executionId }) => ({
          id: executionId,
          cellId: cell.id,
          codeFingerprint: cell.code_fingerprint,
        })),
      }),
    );

    const bound = new Map<string, Bound>();
    let outcome: Runner.Outcome = "succeeded";
    for (const { cell, executionId } of planned) {
      const words = cell.code.split(/\s+/);
      const dependsOn = Object.fromEntries(
        words
          .filter((word) => !isNumber(word))
          .map((name) => [name, bound.get(name)?.revision ?? null]),
      );
      const complete = (ended: Protocol.ExecutionOutcome) =>
        report(Backend.Event.Completed({ executionId, outcome: ended, dependsOn }));

      yield* report(Backend.Event.Started({ executionId }));
      const result = yield* Effect.result(add(words, bound));
      if (Result.isFailure(result)) {
        outcome = "failed";
        yield* complete({
          kind: "failed",
          error: {
            kind: "exception",
            name: result.failure.name,
            message: result.failure.message,
            severity: "error",
            source: null,
            range: null,
            traceback: null,
            related: [],
          },
        });
        continue;
      }
      const value = result.success;
      const media = { mimetype: "text/plain", data: String(value) };
      yield* report(Backend.Event.OutputDisplayed({ executionId, media }));
      yield* report(Backend.Event.VariableBound({ executionId, name: cell.id }));
      bound.set(cell.id, {
        value,
        revision: { execution_id: executionId, update: 0 },
      });
      yield* complete({ kind: "succeeded" });
    }
    return outcome;
  });

  return {
    prepare: () => Effect.void,
    start: (runtimeId) => report(Backend.Event.Running({ runtimeId })),
    stop: (runtimeId) =>
      Effect.andThen(runner.halt, report(Backend.Event.Stopped({ runtimeId }))),
    runCells: (run) => runner.accept(run.runId, () => evaluate(run)),
    cancel: (runId) =>
      Effect.suspend(() =>
        runner.active()?.runId === runId ? runner.halt : Effect.void,
      ),
    interrupt: runner.halt,
    forget: () => Effect.void,
  };
});

const open = Effect.gen(function* () {
  const host = yield* Host.make({
    operations: ["notebook.edit", "runtime.run", "runtime.interrupt", "runtime.cancel"],
  });
  const projectId = Schemas.ProjectId.make("sums");
  yield* host.addProject(
    {
      id: projectId,
      name: "Sums",
      root: null,
      status: "indexed",
      message: null,
      operations: [],
    },
    { backend },
  );
  const notebook = yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make("draft"),
    name: "Draft",
    cells: [
      { id: Schemas.CellId.make("prices"), code: "1 2 3" },
      { id: Schemas.CellId.make("total"), code: "prices 5" },
    ],
    backend,
  });
  return { host, notebook };
});

const serve = Effect.gen(function* () {
  const { host, notebook } = yield* open;
  const { runtime } = yield* notebook.start(null);
  yield* notebook.awaitRuntime(runtime.id);
  yield* Http.serve({ host, token: "secret", port: 2718 });
  yield* Effect.promise(() => once(process, "SIGINT"));
});

await Effect.runPromise(Effect.scoped(serve));
```

Start it with `node host.ts`, and replace `secret` with a random token before you run code you care about. The host answers requests that arrive over loopback, name its loopback address, and carry the token, so its clients run on the same machine. `Http.serve` listens until its scope closes, and then ends the connections of its clients. It fails with `ListenError` when the port is taken, and without `port` it takes a free one and answers the `url`.

Ctrl+C ends `serve`, which closes the scope. That stops the server first, then ends the run at work, and releases the notebook.

### Write a backend

The host builds one backend for each notebook and hands it one run at a time. The backend describes its work through `report`, and the host turns the reports into the records that clients see. Reporting never waits for a client.

| Report            | What the backend says with it                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `Running`         | The runtime is ready. The host refuses runs until then.                                                                                         |
| `Planned`         | The cells this run evaluates, each under a new execution id and with the fingerprint of the code it has in the run. Clients see them as queued. |
| `Started`         | The execution is at work. The host drops an output or console text that is reported before it.                                                  |
| `OutputDisplayed` | What the cell shows. Another report for the same execution replaces it.                                                                         |
| `ConsoleAppended` | Text that the cell printed, which clients can show while it works.                                                                              |
| `VariableBound`   | The execution bound a name that other cells can read. Report it before `Completed`.                                                             |
| `Completed`       | How the execution ended, and in `dependsOn` the revision of each name it read, or null for a name without a value.                              |
| `RunDone`         | The run has ended. The runner reports it.                                                                                                       |

Clients compare `dependsOn` with the current revision of each name. When `prices` runs again alone, its value has a new revision, and clients see that the `total` they have is outdated. They see the same after an edit of `prices`.

The example decides in `evaluate` which cells a run covers. It evaluates the document from the first cell to the last one the run names and keeps no value between runs. A backend that keeps values in its runtime can plan fewer cells, and then reports the revisions of the values it kept.

`total` fails with `prices has no value` when `prices` has failed. The run goes on with the next cell after a failure, and ends as `failed`.

The host waits for a command such as `runCells` to return before it sends the next one, including an interrupt. `runner.accept` therefore returns at once and does the work in the background. The runner reports `RunDone` once for each run it accepted, with the outcome that `evaluate` answers, with `cancelled` when `halt` interrupted the work, or with `failed` and a message when the work threw. Executions that were unfinished when the run ended become `cancelled`.

Put your own work in the place of `add`. `halt` interrupts that effect and waits for its finalizers, so end a process or a request outside this program in a finalizer. What `prepare` acquires, such as a container, reaches `start` as its second argument and is released when the runtime ends. Removing the notebook releases it without waiting for the run at work. So after you acquire something that runs use, call `Effect.addFinalizer(() => runner.halt)` in `prepare`, which ends the work first.

The [core guide](https://github.com/peter-gy/mori/blob/main/packages/@mori-core/README.md) covers the optional commands of a backend, such as those for tables and live inputs.

## Follow and change it

Save this client as `client.ts`, and run it with `node client.ts` while the host is up. The modules it imports work with any host of the protocol.

```ts
import { Effect } from "effect";
import * as Client from "mori/clients/Client";
import * as Edit from "mori/clients/Edit";
import * as Session from "mori/clients/Session";

const client = Session.connect({
  url: "http://127.0.0.1:2718/api/marimo/v1",
  token: "secret",
});

const program = Effect.gen(function* () {
  const session = yield* Session.follow(client.notebook("draft"));
  yield* Edit.apply(session, [
    { kind: "replace_cell", cell: { id: "prices", code: "4 5 6" } },
  ]);

  const cells = Session.revisions(session.state, ["prices", "total"]);
  const { id } = yield* Client.answer((signal) =>
    session.client.run({ cells, signal }),
  );
  yield* Effect.promise(() => session.settled(id));
  for (const output of session.state.outputs.values()) {
    console.log(output.media?.data);
  }
});

await Effect.runPromise(Effect.scoped(program));
```

It prints `15` for `prices` and `20` for `total`. `Session.follow` keeps `session.state` current until the scope closes. `Edit.apply` names the revision of each cell that the session shows, and the host refuses the edit when somebody else changed one since. It succeeds once the session shows the edited document. `session.settled` answers the run with its outcome, and the error of a failed cell is in the outcome of its execution in `session.state.executions`.

`Client.answer` turns any request of a client into an effect. It fails with `RequestRefused`, which carries the `status` and the `problem` the host gave, such as `412` for a cell that changed. It fails with `RequestUnanswered` when no answer came, and the host may or may not have done the work. `session.client.interrupt()` ends every run that is queued or at work, and `session.client.cancel({ runId })` ends one.

## Restrict what clients may do

Every operation has a name, such as `notebook.edit`, and `Host.operations` lists the ones a host offers by default. The host checks each request against these settings.

| Setting                                 | Applies to                                                       | Refusal |
| --------------------------------------- | ---------------------------------------------------------------- | ------- |
| `operations` of `Host.make`             | Every notebook and project of the host                           | `501`   |
| `operations` of `host.registerNotebook` | One notebook, which gets every operation of the host by default  | `403`   |
| `operations` of `host.addProject`       | One project, whose clients create notebooks by `notebook.create` | `403`   |

Allowing `notebook.edit` lets clients create, delete, and move cells, and replace the code, name, and settings of each one. To accept only some of these changes, add this to `host.ts` and pass `limited(host)` as the `host` of `Http.serve`. It is the same host, with an `edit` that checks each request first.

```ts
import { Problems } from "mori/core/Protocol";

const limited = (host: Host.Interface): Host.Interface => ({
  ...host,
  edit: (call) =>
    call.body.changes.every(({ kind }) => kind === "replace_cell")
      ? host.edit(call)
      : Effect.fail(
          new Problems.ForbiddenProblem({ detail: "Clients may only replace cells" }),
        ),
});
```

An edit with one change of another kind is refused as a whole with `403`. A `replace_cell` carries the code, name, and settings of the cell, so compare its `cell` with `yield* notebook.document` to refuse a new name as well. The operations `mori.cell.try` and `mori.notebook.configure` also change a document, and the example offers neither.

An operation has to be allowed at the host and at the notebook or project it addresses. A notebook that a client creates takes the `operations` that the project's `create` option returns, or else every notebook operation of the host. Offering `runtime.run` also lets clients interrupt the runtime and cancel runs. List `runtime.interrupt` and `runtime.cancel` along with it for a backend that can end its work early, because clients read from the list what they may do.

The event streams are open to every client. Whoever holds the token can follow the catalog and every notebook, including the code of its cells.

Code in the host's process is trusted. The methods of the notebook that `host.registerNotebook` and `host.notebook(id)` return do not check these settings, which is how the example starts a runtime that its clients can neither start nor stop. The host's methods named after operations, such as `host.edit` and `host.run`, check them as they do for a request, so call those on behalf of somebody else.

## What a run evaluates

A run evaluates the document as it was when the host accepted the run. The backend receives that document with the run, and an edit made while the run waits leaves it as it is. Runs of one notebook reach its backend one at a time, in the order the host accepted them.

To make sure that a run evaluates the code you read, name every cell that the backend reads for it, each with its `etag`. The host answers `412` when one of them has changed. `Session.revisions` lists cells that way, as in the client above. The example backend evaluates every cell before the one you want, so name those too.

After an edit, `mori/clients/Freshness` tells which results are outdated.

## What the stream promises

A stream begins with the current records and then sends `ready`. From there a client that keeps up receives each change. `session.ready` waits for that point, and `session.state.phase` is `live` while the state is complete and current.

The stream carries the current state. A client that reconnects or falls behind is sent each record that changed once, as it is now, so it can miss an output that was replaced in the meantime. When the host cannot tell what a client missed, as after a restart, it sends `reset` and all current records. `Session` handles both. Running a cell again replaces its earlier result, and the host keeps its state in memory.

An output travels in one event, and the client reads events of up to 64 Mi characters, so an image of up to about 48 MB fits. A larger event ends the session with `EventUnreadable`.

### Keep a durable record

An application that needs a record of every step stores it itself. Choose the place by what a client may see.

- The backend writes a step to storage before it reports it. No client then sees a step that was not stored. The record holds what the backend does, and edits are not part of it.
- The host hands your code every event of a notebook through `host.follow`, edits included, whether or not a client is connected. Clients can see an event before it is stored.

`host.follow` calls its function inside the write, before the event goes to the notebook's stream, and in the order of the writes. The function has to return at once, so let it put the event into a queue and store the events from there. Add this to `host.ts`, which appends one line of JSON for each event.

```ts
import * as NodeFs from "node:fs/promises";
import { Fiber, Queue, Stream } from "effect";
import type { Cause } from "effect";
import type * as Records from "mori/core/Records";

const append = ({ id, event, data }: Records.Written) =>
  Effect.tryPromise(() =>
    NodeFs.appendFile("draft.jsonl", `${JSON.stringify({ id, event, data })}\n`, {
      flush: true,
    }),
  );

const record = Effect.fnUntraced(function* (host: Host.Interface, notebookId: string) {
  const queue = yield* Queue.unbounded<Records.Written, Cause.Done>();
  yield* host.follow(notebookId, (written) => {
    Queue.offerUnsafe(queue, written);
  });
  const storing = yield* Stream.fromQueue(queue).pipe(
    Stream.runForEach(append),
    Effect.forkScoped,
  );
  yield* Effect.addFinalizer(() =>
    Effect.andThen(Queue.end(queue), Fiber.await(storing)),
  );
  return storing;
});
```

Then `serve` records the notebook from before its runtime starts until after it has stopped.

```ts
const serve = Effect.gen(function* () {
  const { host, notebook } = yield* open;
  const storing = yield* record(host, "draft");
  yield* Effect.addFinalizer(() => Effect.ignore(notebook.stop(null)));

  const { runtime } = yield* notebook.start(null);
  yield* notebook.awaitRuntime(runtime.id);
  yield* Http.serve({ host, token: "secret", port: 2718 });
  yield* Effect.raceFirst(
    Effect.promise(() => once(process, "SIGINT")),
    Fiber.join(storing),
  );
});
```

The record begins with the first event after `host.follow` has returned. Call it before `notebook.start` and `Http.serve`, and store the cells the notebook began with yourself, from `yield* notebook.document`.

A scope closes what was added last first. On Ctrl+C the server stops, `notebook.stop` ends the run at work, and the queue then takes no more events. The scope waits until the queued ones are stored, so the record holds how the last run ended. A store that never answers holds up the shutdown, so give `append` a timeout if yours can hang.

When `append` fails, nothing more is stored. `Fiber.join` passes the error on, which closes the scope, and the program ends with it. Events that were queued by then are lost, as they are when the process is killed. The queue has no limit, so a store that is slower than the notebook lets it grow in memory.

## Use a client in a browser

The modules under `mori/clients` and `mori/protocol` import nothing from Node.js, so a bundler can include them in a page. A page served from another origin than the host needs that origin in the options of `Http.serve`.

```ts
yield *
  Http.serve({
    host,
    token: "secret",
    port: 2718,
    origins: ["http://localhost:5173"],
  });
```

The page has to send the token, so everything that runs in the page can do what the host allows its clients.

## Where to start in the API

Module names follow the workspace, so `@mori/core/Host` in its documentation is `mori/core/Host` here. The editor shows the documentation of every module and symbol.

- To write a host, start with `mori/core/Host` and `mori/core/Http`. To run cells, continue with `mori/core/Backend` and `mori/core/Runner`. The [core guide](https://github.com/peter-gy/mori/blob/main/packages/@mori-core/README.md) explains what a backend reports and when.
- To write a client, start with `mori/clients/Session`, and make edits with `mori/clients/Edit`. The [client guide](https://github.com/peter-gy/mori/blob/main/packages/@mori-clients/README.md) covers retries, lost connections, and outdated results.
- To validate records of the protocol, use the Effect schemas in `mori/protocol/Schemas`.

These guides also describe modules that the package leaves out, such as those for files, discovery, language engines, and tables. They run from a [checkout of the repository](https://github.com/peter-gy/mori#getting-started).
