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

Save this host as `host.ts`. Its backend counts the words of each cell, and its clients may edit cells and run them.

```ts
import { createServer } from "node:http";
import { Effect, Layer } from "effect";
import * as Backend from "mori/core/Backend";
import * as Host from "mori/core/Host";
import * as Http from "mori/core/Http";
import * as Ids from "mori/core/Ids";
import { Schemas } from "mori/core/Protocol";

const wordCount: Backend.Make = ({ report }) =>
  Effect.succeed({
    prepare: () => Effect.void,
    start: (runtimeId) => report(Backend.Event.Running({ runtimeId })),
    stop: (runtimeId) => report(Backend.Event.Stopped({ runtimeId })),
    runCells: ({ runId, document, cellIds }) =>
      Effect.gen(function* () {
        const planned = cellIds
          .flatMap((id) => document.cells.get(id) ?? [])
          .map((cell) => ({ cell, executionId: Ids.execution() }));
        yield* report(
          Backend.Event.Planned({
            runId,
            executions: planned.map(({ cell, executionId }) => ({
              id: executionId,
              cellId: cell.id,
              codeFingerprint: cell.code_fingerprint,
            })),
          }),
        );
        for (const { cell, executionId } of planned) {
          const words = cell.code.split(/\s+/).filter(Boolean).length;
          const media = { mimetype: "text/plain", data: `${words} words` };
          yield* report(Backend.Event.Started({ executionId }));
          yield* report(Backend.Event.OutputDisplayed({ executionId, media }));
          yield* report(
            Backend.Event.Completed({ executionId, outcome: { kind: "succeeded" } }),
          );
        }
        yield* report(Backend.Event.RunDone({ runId, outcome: "succeeded" }));
      }),
    cancel: () => Effect.void,
    interrupt: Effect.void,
    forget: () => Effect.void,
  });

const serve = Effect.gen(function* () {
  const host = yield* Host.build(
    Host.layer({ operations: ["notebook.edit", "runtime.run"] }),
  );
  const projectId = Schemas.ProjectId.make("essays");
  yield* host.addProject(
    {
      id: projectId,
      name: "Essays",
      root: null,
      status: "indexed",
      message: null,
      operations: [],
    },
    { backend: wordCount },
  );
  const notebook = yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make("draft"),
    name: "Draft",
    cells: [{ id: Schemas.CellId.make("intro"), code: "A short draft." }],
    backend: wordCount,
  });
  const { runtime } = yield* notebook.start(null);
  yield* notebook.awaitRuntime(runtime.id);

  const app = Http.toWebHandler(Layer.succeed(Host.Service, host), {
    token: "secret",
  });
  createServer(Http.nodeListener(app)).listen(2718, "127.0.0.1");
  return yield* Effect.never;
});

Effect.runFork(Effect.scoped(serve));
```

Start it with `node host.ts`, and replace `secret` with a random token before you run code you care about. The host answers requests that arrive over loopback, name its loopback address, and carry the token, so its clients run on the same machine.

A backend describes its work through `report`, and the host turns the reports into the records that clients see. The host waits for `runCells` to return before it sends the backend another run or an interrupt. This backend finishes its work inside the call.

A backend with longer work hands each run to a runner from `mori/core/Runner`, which returns at once and does the work in the background. In this one, `evaluate` stands for your own function that takes a run, reports its executions as above, and answers `"succeeded"` or `"failed"`. The runner reports `RunDone` with that answer, or with `cancelled` when `halt` interrupts the work.

```ts
import { Effect } from "effect";
import * as Backend from "mori/core/Backend";
import * as Runner from "mori/core/Runner";

const make = (
  evaluate: (
    run: Backend.CellRun,
    report: Backend.Context["report"],
  ) => Effect.Effect<Runner.Outcome>,
): Backend.Make =>
  Effect.fnUntraced(function* ({ report }) {
    const runner = yield* Runner.make({ report });
    return {
      prepare: () => Effect.void,
      start: (runtimeId) => report(Backend.Event.Running({ runtimeId })),
      stop: (runtimeId) =>
        Effect.andThen(runner.halt, report(Backend.Event.Stopped({ runtimeId }))),
      runCells: (run) => runner.accept(run.runId, () => evaluate(run, report)),
      cancel: (runId) =>
        Effect.suspend(() =>
          runner.active()?.runId === runId ? runner.halt : Effect.void,
        ),
      interrupt: runner.halt,
      forget: () => Effect.void,
    };
  });
```

`halt` interrupts `evaluate`, so a sandbox that runs outside this process has to end in a finalizer of the effect that waits for it.

## Follow and change it

Save this client as `client.ts`, and run it with `node client.ts` while the host is up. It works with any host of the protocol.

```ts
import { Result } from "effect";
import * as Edit from "mori/clients/Edit";
import * as Session from "mori/clients/Session";

const client = Session.connect({
  url: "http://127.0.0.1:2718/api/marimo/v1",
  token: "secret",
});
const session = new Session.NotebookSession(client.notebook("draft"));

const state = await session.ready;
const planned = Edit.plan(state, Edit.read(state), [
  { kind: "replace_cell", cell: { id: "intro", code: "A longer draft of the essay." } },
]);
if (Result.isFailure(planned)) {
  throw planned.failure;
}
const edited = await session.client.edit(planned.success.changes);
if (!edited.ok) {
  throw new Error(`The host refused the edit with ${edited.status}`);
}

const accepted = await session.client.run({ cells: [{ id: "intro" }] });
if (!accepted.ok) {
  throw new Error(`The host refused the run with ${accepted.status}`);
}
await session.settled(accepted.data.id);
for (const output of session.state.outputs.values()) {
  console.log(output.media?.data);
}
session.close();
```

It prints `6 words`. The edit names the revision of the cell that the client read, and the host refuses it with `412` when somebody else changed the cell since. A mutation returns its answer, and what it changed arrives on the stream, which `session.state` reflects.

## Restrict what clients may do

Every operation has a name, such as `notebook.edit`, and `Host.operations` lists the ones a host offers by default. The host checks each request against these settings.

| Setting                                 | Applies to                                                       | Refusal |
| --------------------------------------- | ---------------------------------------------------------------- | ------- |
| `operations` of `Host.layer`            | Every notebook and project of the host                           | `501`   |
| `operations` of `host.registerNotebook` | One notebook, which gets every operation of the host by default  | `403`   |
| `operations` of `host.addProject`       | One project, whose clients create notebooks by `notebook.create` | `403`   |

An operation has to be allowed at the host and at the notebook or project it addresses. A notebook that a client creates takes the `operations` that the project's `create` option returns, or else every notebook operation of the host. Offering `runtime.run` also lets clients interrupt the runtime and cancel runs. List `runtime.interrupt` and `runtime.cancel` along with it for a backend that can end its work early, because clients read from the list what they may do.

The event streams are open to every client. Whoever holds the token can follow the catalog and every notebook, including the code of its cells.

Code in the host's process is trusted. The methods of the notebook that `host.registerNotebook` and `host.notebook(id)` return do not check these settings, which is how the example starts a runtime that its clients can neither start nor stop. The host's methods named after operations, such as `host.edit` and `host.run`, check them as they do for a request, so call those on behalf of somebody else.

## What a run evaluates

A run evaluates the document as it was when the host accepted the run. The backend receives that document with the run, and an edit made while the run waits leaves it as it is. Runs of one notebook reach its backend one at a time, in the order the host accepted them.

To make sure that a run evaluates the code you read, name every cell that the backend reads for it, each with its `etag`. The host answers `412` when one of them has changed.

```ts
const accepted = await session.client.run({
  cells: Session.cells(session.state).map(({ id, etag }) => ({ id, etag })),
});
```

After an edit, `mori/clients/Freshness` tells which results are outdated.

## What the stream promises

A stream begins with the current records and then sends `ready`. From there a client that keeps up receives each change. `session.ready` waits for that point, and `session.state.phase` is `live` while the state is complete and current.

The stream carries the current state. A client that reconnects or falls behind is sent each record that changed once, as it is now, so it can miss an output that was replaced in the meantime. When the host cannot tell what a client missed, as after a restart, it sends `reset` and all current records. `Session` handles both. Running a cell again replaces its earlier result, and the host keeps its state in memory.

An output travels in one event, and the client reads events of up to 64 Mi characters, so an image of up to about 48 MB fits. A larger event ends the session with `EventUnreadable`.

An application that needs a durable record of every step stores it itself, in one of two places.

- The backend can write a step to storage before it reports it, so no client sees a step that was not stored.
- `host.follow` hands your code every later event of one notebook, edits included, in the order the host writes them and whether or not a client is connected.

The function given to `host.follow` runs while the notebook is locked, so it only puts the event in a queue, and another fiber stores it. In this `record`, `append` stands for your own function that stores one event.

```ts
import type { Cause } from "effect";
import { Effect, Fiber, Queue, Stream } from "effect";
import type * as Host from "mori/core/Host";
import type * as Records from "mori/core/Records";

const record = Effect.fnUntraced(function* <E>(
  host: Host.Interface,
  notebookId: string,
  append: (event: Records.Written) => Effect.Effect<void, E>,
) {
  const events = yield* Queue.unbounded<Records.Written, Cause.Done>();
  const storing = yield* Stream.fromQueue(events).pipe(
    Stream.runForEach(append),
    Effect.forkScoped,
  );
  yield* Effect.addFinalizer(() =>
    Effect.andThen(Queue.end(events), Fiber.await(storing)),
  );
  yield* host.follow(notebookId, (event) => {
    Queue.offerUnsafe(events, event);
  });
  return Fiber.join(storing);
});
```

Run it before `notebook.start` and before the server listens. It delivers what changes from then on, so store the cells the notebook began with yourself, from `yield* notebook.document`. When the scope closes, `record` stops following and stores what is still queued. Stop the runtime before that with `yield* notebook.stop(null)` if the end of its last run belongs in the record.

`record` answers an effect that fails when `append` does. Wait for it in place of `Effect.never`, so the host does not go on without its record. Events that are still queued are lost when the process is killed.

```ts
const recorded = Effect.gen(function* () {
  const stored = yield* record(host, "draft", append);
  yield* notebook.start(null);
  // Serve the notebook here, as in the example above.
  return yield* stored;
});
```

## Use a client in a browser

The modules under `mori/clients` and `mori/protocol` import nothing from Node.js, so a bundler can include them in a page. A page served from another origin than the host needs that origin in the options of the host's HTTP handler.

```ts
const app = Http.toWebHandler(Layer.succeed(Host.Service, host), {
  token: "secret",
  origins: ["http://localhost:5173"],
});
```

The page has to send the token, so everything that runs in the page can do what the host allows its clients.

## Where to start in the API

Module names follow the workspace, so `@mori/core/Host` in its documentation is `mori/core/Host` here. The editor shows the documentation of every module and symbol.

- To write a host, start with `mori/core/Host` and `mori/core/Backend`. The [core guide](https://github.com/peter-gy/mori/blob/main/packages/@mori-core/README.md) explains what a backend reports and when.
- To write a client, start with `mori/clients/Session`, and plan edits with `mori/clients/Edit`. The [client guide](https://github.com/peter-gy/mori/blob/main/packages/@mori-clients/README.md) covers retries, lost connections, and outdated results.
- To validate records of the protocol, use the Effect schemas in `mori/protocol/Schemas`.

These guides also describe modules that the package leaves out, such as those for files, discovery, language engines, and tables. They run from a [checkout of the repository](https://github.com/peter-gy/mori#getting-started).
