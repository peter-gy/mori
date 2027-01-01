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

Save this host as `host.ts`. Its document has two cells. The first lists numbers, and the second says what to compute from them.

```ts
import { Effect, Schema } from "effect";
import * as Host from "mori/core/Host";
import * as Http from "mori/core/Http";
import { Schemas } from "mori/core/Protocol";
import * as Steps from "mori/core/Steps";

class InvalidCell extends Schema.TaggedError<InvalidCell>()("InvalidCell", {
  message: Schema.String,
}) {}

const parse = (code: string) =>
  Effect.forEach(code.split(" "), (word) =>
    Number.isFinite(Number(word))
      ? Effect.succeed(Number(word))
      : Effect.fail(new InvalidCell({ message: `${word} is not a number` })),
  );

const compute = (code: string, numbers: ReadonlyArray<number>) =>
  code === "sum"
    ? Effect.succeed(numbers.reduce((total, number) => total + number, 0))
    : Effect.fail(new InvalidCell({ message: `Unknown function ${code}` }));

const { backend } = Steps.make(Effect.void)
  .step("numbers", {
    binds: "numbers",
    run: ({ cells }) => parse(cells.numbers.code),
  })
  .step("result", {
    run: ({ cells, values }) => compute(cells.result.code, values.numbers),
    media: (result) => ({ mimetype: "text/plain", data: String(result) }),
  });

const serve = Effect.gen(function* () {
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
    structure: "fixed",
    cells: [
      { id: Schemas.CellId.make("numbers"), code: "1 2 3" },
      { id: Schemas.CellId.make("result"), code: "sum" },
    ],
    backend,
  });
  const { runtime } = yield* notebook.start(null);
  yield* notebook.awaitRuntime(runtime.id);

  yield* Http.serve({ host, token: "secret", port: 2718 });
  return yield* Effect.never;
});

Effect.runFork(Effect.scoped(serve));
```

Start it with `node host.ts`, and replace `secret` with a random token before you run code you care about. The host answers requests that arrive over loopback, name its loopback address, and carry the token, so its clients run on the same machine. `Http.serve` listens until its scope closes, and then ends the connections of its clients. It fails with `ListenError` when the port is taken, and without `port` it takes a free one and answers the `url`.

### Evaluate a chain of cells

`Steps` is for documents whose cells always are the same ones in the same order. Each step evaluates one cell with an effect of yours and can use what the earlier steps of the run bound.

A run evaluates the cells from the first to the last one it names. A run of `numbers` never does the work of `result`, and a run of `result` evaluates both. When `numbers` has run again alone, clients see that the `result` they have is outdated.

| A step receives | Meaning                                                                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `cells`         | Its own cell and the earlier ones, each with `code` and `etag`, as they were when the host accepted the run                             |
| `values`        | What the earlier steps answered, by the names they bind                                                                                 |
| `resource`      | What `Steps.make` acquired for the runtime, such as a container. It is released when the runtime stops, restarts, or ends with its host |
| `runId`         | The id of the run, for your own records                                                                                                 |
| `print`         | An effect that shows console text with the cell while the step works                                                                    |

An error fails the cell with its `name` and `message`, and the cells after it are skipped. Cancelling a run interrupts the step at work, and clients learn that the run has ended once the step's finalizers are done. A sandbox that runs outside this process therefore has to end in a finalizer of the effect that waits for it. An error while `Steps.make` acquires the resource ends the runtime as `failed`.

### Write a backend

Documents with other cells need a backend of their own. A backend describes its work through `report`, and the host turns the reports into the records that clients see. The host waits for `runCells` to return before it sends the backend another run or an interrupt. Hand each run to a runner from `mori/core/Runner`, which returns at once and does the work in the background. In this backend, `evaluate` stands for your own function that takes a run, reports its executions, and answers `"succeeded"` or `"failed"`. The runner reports `RunDone` with that answer, or with `cancelled` when `halt` interrupts the work.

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

The [core guide](https://github.com/peter-gy/mori/blob/main/packages/@mori-core/README.md) shows a whole backend and explains what it reports and when.

## Follow and change it

Save this client as `client.ts`, and run it with `node client.ts` while the host is up. It works with any host of the protocol.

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
    { kind: "replace_cell", cell: { id: "numbers", code: "4 5 6" } },
  ]);

  const cells = Session.revisions(session.state, ["numbers", "result"]);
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

It prints `15`. `Session.follow` keeps `session.state` current until the scope closes. `Edit.apply` names the revision of each cell that the session shows, and the host refuses the edit when somebody else changed one since. It succeeds once the session shows the result.

`Client.answer` turns any request of a client into an effect. It fails with `RequestRefused`, which carries the `status` and the `problem` the host gave, such as `412` for a cell that changed. It fails with `RequestUnanswered` when no answer came, and the host may or may not have done the work. `session.client.interrupt()` ends every run that is queued or at work, and `session.client.cancel({ runId })` ends one.

## Restrict what clients may do

Every operation has a name, such as `notebook.edit`, and `Host.operations` lists the ones a host offers by default. The host checks each request against these settings.

| Setting                                 | Applies to                                                       | Refusal |
| --------------------------------------- | ---------------------------------------------------------------- | ------- |
| `operations` of `Host.layer`            | Every notebook and project of the host                           | `501`   |
| `operations` of `host.registerNotebook` | One notebook, which gets every operation of the host by default  | `403`   |
| `operations` of `host.addProject`       | One project, whose clients create notebooks by `notebook.create` | `403`   |

Allowing `notebook.edit` lets clients change everything in the document. Register the notebook with `structure: "fixed"` to let them replace only the code of its cells. The host then refuses a whole edit with `403` when it adds, deletes, moves, renames or configures a cell. Notebooks that clients create are always open.

An operation has to be allowed at the host and at the notebook or project it addresses. A notebook that a client creates takes the `operations` that the project's `create` option returns, or else every notebook operation of the host. Offering `runtime.run` also lets clients interrupt the runtime and cancel runs. List `runtime.interrupt` and `runtime.cancel` along with it for a backend that can end its work early, because clients read from the list what they may do.

The event streams are open to every client. Whoever holds the token can follow the catalog and every notebook, including the code of its cells.

Code in the host's process is trusted. The methods of the notebook that `host.registerNotebook` and `host.notebook(id)` return do not check these settings, which is how the example starts a runtime that its clients can neither start nor stop. The host's methods named after operations, such as `host.edit` and `host.run`, check them as they do for a request, so call those on behalf of somebody else.

## What a run evaluates

A run evaluates the document as it was when the host accepted the run. The backend receives that document with the run, and an edit made while the run waits leaves it as it is. Runs of one notebook reach its backend one at a time, in the order the host accepted them.

To make sure that a run evaluates the code you read, name every cell that the backend reads for it, each with its `etag`. The host answers `412` when one of them has changed. `Session.revisions` lists cells that way, as in the client above. For a chain of steps, name the earlier cells along with the one you want.

After an edit, `mori/clients/Freshness` tells which results are outdated.

## What the stream promises

A stream begins with the current records and then sends `ready`. From there a client that keeps up receives each change. `session.ready` waits for that point, and `session.state.phase` is `live` while the state is complete and current.

The stream carries the current state. A client that reconnects or falls behind is sent each record that changed once, as it is now, so it can miss an output that was replaced in the meantime. When the host cannot tell what a client missed, as after a restart, it sends `reset` and all current records. `Session` handles both. Running a cell again replaces its earlier result, and the host keeps its state in memory.

An output travels in one event, and the client reads events of up to 64 Mi characters, so an image of up to about 48 MB fits. A larger event ends the session with `EventUnreadable`.

An application that needs a durable record of every step stores it itself, in one of two places.

- The backend can write a step to storage before it reports it, so no client sees a step that was not stored.
- `host.journal` hands your code every later event of one notebook, edits included, in the order the host writes them and whether or not a client is connected.

In this program, `append` stands for your own function that stores one event.

```ts
const recorded = Effect.gen(function* () {
  const storing = yield* host.journal("draft", append);
  yield* Effect.addFinalizer(() => Effect.ignore(notebook.stop(null)));
  yield* notebook.start(null);
  // Serve the notebook here, as in the example above.
  return yield* Fiber.join(storing);
});
```

`journal` delivers what changes once it has returned, so call it before `notebook.start` and before the server listens, and store the cells the notebook began with yourself, from `yield* notebook.document`. It calls `append` for one event at a time. When the scope closes, it stores the events that are still queued, and the scope waits for that. Scopes close what was added last first, so the finalizer here stops the runtime before the journal ends, and the record holds how the last run ended.

The fiber fails when `append` does. Wait for it in place of `Effect.never`, so the host does not go on without its record. Events that are still queued are lost when the process is killed.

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

- To write a host, start with `mori/core/Host`, `mori/core/Http` and `mori/core/Steps`, or with `mori/core/Backend` for cells of your own kind. The [core guide](https://github.com/peter-gy/mori/blob/main/packages/@mori-core/README.md) explains what a backend reports and when.
- To write a client, start with `mori/clients/Session`, and make edits with `mori/clients/Edit`. The [client guide](https://github.com/peter-gy/mori/blob/main/packages/@mori-clients/README.md) covers retries, lost connections, and outdated results.
- To validate records of the protocol, use the Effect schemas in `mori/protocol/Schemas`.

These guides also describe modules that the package leaves out, such as those for files, discovery, language engines, and tables. They run from a [checkout of the repository](https://github.com/peter-gy/mori#getting-started).
