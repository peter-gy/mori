# @mori/core

Serve notebooks over the marimo host protocol from your own storage and engine.

## Serve a notebook

A backend runs cells and reports what happened. This one shows each cell's source as
its output.

```ts
import { Effect, Layer } from "effect";
import * as Backend from "@mori/core/Backend";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Ids from "@mori/core/Ids";
import { Problems, Schemas } from "@mori/core/Protocol";

const echo: Backend.Make = ({ report }) =>
  Effect.succeed({
    prepare: () => Effect.void,
    start: (runtimeId) => report(Backend.Event.Running({ runtimeId })),
    stop: (runtimeId) => report(Backend.Event.Stopped({ runtimeId })),
    runCells: ({ runId, document, cellIds }) =>
      Effect.gen(function* () {
        const cells = cellIds.flatMap((id) => document.cells.get(id) ?? []);
        const planned = cells.map((cell) => ({
          id: Ids.execution(),
          cellId: cell.id,
          codeFingerprint: cell.code_fingerprint,
        }));
        yield* report(Backend.Event.Planned({ runId, executions: planned }));
        for (const [index, { id: executionId }] of planned.entries()) {
          const media = { mimetype: "text/plain", data: cells[index]!.code };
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

const projectId = Schemas.ProjectId.make("scratch");
const catalog = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* Host.Service;
    yield* host.addProject(
      {
        id: projectId,
        name: "Scratch",
        root: null,
        status: "indexed",
        message: null,
        operations: ["notebook.create"],
      },
      { backend: echo },
    );
    yield* host.registerNotebook({
      projectId,
      name: "Hello",
      cells: [{ id: Schemas.CellId.make("c1"), code: "hello" }],
      backend: echo,
    });
  }),
);

const app = Http.toWebHandler(Layer.provideMerge(catalog, Host.layer()), {
  token: "secret",
});

Bun.serve({
  hostname: "127.0.0.1",
  port: 2718,
  idleTimeout: 0,
  fetch: (request, server) =>
    app.handler(request, {
      remoteAddress: server.requestIP(request)?.address,
      localPort: server.port,
    }),
});
```

Read the catalog with the token:

```sh
curl -N -H "Authorization: Bearer secret" http://127.0.0.1:2718/api/marimo/v1/events
```

The stream sends the host, the project, and the notebook, then `ready`, and stays
open for changes. `idleTimeout: 0` keeps Bun from closing streams between the
host's pings. The host builds when it receives its first request. Under Node, build the
host in a scope of yours with `Host.make` or `Host.build`, and
`Http.serve({ host, token: "secret" })` listens until that scope closes. `Http.listen`
does so for any other request listener.

The handler runs apart from the program that makes it, so its logs go to standard
output and its spans nowhere. Pass that program's context, from
`yield* Effect.context<never>()`, as `context` for the host to log and trace where the
program does.

## Evaluate a chain of cells

An application whose documents always have the same cells in the same order needs no
backend of its own. `Steps` evaluates each cell with a function, and runs the cells from
the first to the last one a run names.

```ts
import * as Steps from "@mori/core/Steps";

const { backend } = Steps.make(openSandbox)
  .step("query", {
    binds: "rows",
    run: ({ resource, cells }) => resource.query(cells.query.code),
  })
  .step("chart", {
    run: ({ resource, cells, values }) => resource.draw(cells.chart.code, values.rows),
    media: (data) => ({ mimetype: "image/svg+xml", data }),
  });
```

Register such a notebook with `structure: "fixed"`, so that clients can replace the code
of its cells and change nothing else about them. The [guide of the
package](../../docs/package.md#evaluate-a-chain-of-cells) explains what a step receives.

## Write an engine

An engine teaches mori a language, and its package declares it once as an `Engine`
from `@mori/core/Engine`: its kind, name, language, file extensions, logos, guides,
and a `load` that imports the code that runs it on a server. A browser reads the
declaration without loading that code.

An engine whose documents are files and whose cells share one namespace per runtime
builds its host with `Cells.implement`, which takes the format of the files, how one
cell reads, how a runtime evaluates it, and how a composite host writes its import
cells. Core supplies the rest: `CellFile` is the format of files of marked cells,
`FileHost` serves a directory of them as a project, `Graph` joins the cells into the
dependency graph, and the run loop plans and evaluates runs. `Worker` runs a session
in a worker thread that a busy cell cannot keep from stopping.

```ts
import * as CellFile from "@mori/core/CellFile";
import * as Cells from "@mori/core/Cells";
import * as Http from "@mori/core/Http";
import { Effect } from "effect";

const implementation = Cells.implement(engine, {
  formats: [CellFile.make("#")],
  parse,
  open: () => Effect.succeed({ launch }),
  forms,
});
const app = Http.toWebHandler(implementation.host({ root: "documents" }), {
  token: "secret",
});
```

[Write an engine](../../docs/engines/guide.md) builds a complete engine. An engine of
another shape implements `Engine.Implementation` with a backend of its own, as the
next sections describe.

## What the engine provides

The notebook owns the protocol state, so a backend only runs work. A runtime starts
in two steps: `prepare` acquires what it needs before anything is public and may
fail with `DecisionRequiredProblem` to ask the client, then `start` adopts the
preparation once the runtime is published. A restart prepares its replacement with
the decisions the old runtime started with. A stop interrupts `prepare`, so an engine
that never finishes starting can still be stopped and its notebook deleted. Runs reach
`runCells` one at a time in the order the host accepted them, with the document
as it was when each was accepted. Cancelling a run the backend has not received,
or interrupting while runs wait, completes them without calling the backend.
Reports apply in order, after the command that caused them. A backend that loses
the values a ready runtime held, as an engine does when it terminates a worker that
ignored an interrupt, reports `Reset` with the reason. The notebook ends that runtime
`failed`, so no result it produced reads current, and calls `start` for a replacement
without a `stop`.

Some commands are optional, and a notebook lists the operation that needs one only when
its backend has it: `runtime.execute` with `execute`, `mori.value.read` with
`readValue`, `mori.binding.commit` with `commitBinding`, `mori.cell.try` with `rehearse`, `mori.result.solve` with `solve`, `mori.relation.query` with
`queryRelation`, and `mori.relation.export` with `exportRelation`. Give the host the same
answer with `operations: Host.operationsOf(["execute", "queryRelation"])`, so that a
client reads there what its notebooks can do. Add `analyze` to publish each cell's definitions,
references, and parents, `syntax` to declare the document's engine and each cell's language, source
parameters, and SQL span as `mori.syntax`, and `save` to write revisions to a store.

A `save` that wrote the revision in another form answers `rewritten` with the content for
the notebook to adopt. One that found another program's version and was told to take it
answers `reloaded` with that content and an `adopted` effect. The notebook runs the
effect when it adopts the content, and only then may the store build the next save on
it. When the document changed during the save, the notebook keeps its edits, the save
fails with `PreconditionFailedProblem`, and the next save asks again.

A backend reports `VariableUpdated` when a value changes without a run, which outdates
the results that read it.

A command that throws, dies, or fails ends its runtime `failed`, naming the
command. The notebook publishes an input `answered` once `replyInput` returns, and a
reply that cannot be delivered ends its input's run. `replyInput` fails with a
problem when the engine refuses the answer, which answers the reply and leaves the
input pending. Variable updates and unbinds name their runtime, and the notebook
drops one whose runtime has ended. Report each variable change before the end of
the runtime whose namespace changed. A backend may report as fast as it can: the notebook
applies reports in turns, between which edits and other commands go ahead. A cell keeps
the first 1 MiB of its console text in at most 10,000 entries, and one last entry says
that later text was dropped. An engine's tests check that with `EngineContract.suite`
from `@mori/core/testing/EngineContract`. Removing a notebook, or closing its host, waits
for the backend calls in flight before the backend's scope closes.

## Publish the host for local clients

```ts
import * as Discovery from "@mori/core/Discovery";

yield *
  Discovery.publish({ url: "http://127.0.0.1:2718/api/marimo/v1", token: "secret" });
```

The record stays in `~/.local/state/marimo/hosts-v1` while the scope is open, so
marimo's discovery and clients built on it can find the host.

A backend with `readValue` serves `mori.value.read`. The host
checks the notebook's permission before resolving the name. Core checks its
revision before sampling and again before returning the bytes. Backends also
check the requested revision at the point where they read the binding.

## Follow the streams

`host.events` opens the catalog stream or a notebook's stream. Each stream keeps the
current record of every object it carries, and a snapshot is those records. A client that
reconnects with its last cursor is sent the records written since, each once, with the
removals and custom events in between, so the view it resumes is the view a new client
gets. A stream keeps its last 1,000 removals and custom events, which `history` changes.
A cursor from before the oldest of them is answered with `reset` and a snapshot. Work in
one notebook expires no cursor of another.

A host that stops ends all its streams first, then releases its notebooks, and answers
`503` over HTTP to what it did not serve. `host.stopping()` says so to code in its process.

The stream of a removed notebook sends `notebook.removed` and ends. A reader that falls
1,000 events behind, or `backlog`, keeps its stream. It is sent what it missed as a client
that reconnects is, each record once, or `reset` and a snapshot, and then `ready` again.

Code in the host's process follows a notebook with `host.follow(notebookId, deliver)`,
which calls `deliver` with each event as it is written. `host.journal(notebookId, store)`
runs the `store` effect for one event after the other, and a scope that closes waits until
every event written by then is stored.

A project whose root holds an `AGENTS.md` publishes its text as a guide on the catalog
stream and follows the file. When the file cannot be read, the last guide stays and the
host logs why.

## Display an executing cell

During a rerun, the notebook stream carries both the unfinished execution and the
previous completed result. The old result gives up its variable bindings before the
successor is queued. A client can keep showing its output until the successor
displays or clears its own output. A queued attempt skipped as `superseded` leaves
the previous result available for the following attempt.

Include `execution` in stream filters that retain outputs, console entries, prompts
or variables. An `execution.removed` discards the execution and its items together.
On reset, rebuild the view at `ready`, resolving item references in either arrival
order. [Upstream stream contract](https://github.com/marimo-team/marimo/blob/0daeb3a54395f6cc4841ddf96460097daf1cbf15/protocols/host/spec.md#following-state)

To display a table, report `Backend.Event.OutputDisplayed({ executionId, relation })`
with a revision, column names and types, and row count. The engine retains the table
by execution and revision, serves it through `Backend.queryRelation`, and releases
it when core calls `forget` for its run. Set `media` on the same report to provide a
display for clients that render the base output.

A backend that keeps its rows in memory can use `Retained.make()` from
`@mori/core/Retained`, which holds up to 256 MiB per notebook and says below an output
when a table found no room.

The host advertises `mori.relation.query` for notebooks with a table reader when
the operation is permitted. In-process callers can use
`host.queryRelation(notebookId, executionId, revision, query)` for the same
permission and revision checks as HTTP.

## Expose a live runtime input

An engine can declare writable inputs in the first `Backend.Event.Running` for a
runtime. For example, `bindings: [{ id: "gravity", value: 9.8, control: { kind:
"number", min: 0, max: 20, step: 0.1 } }]` lets a client discover the current
gravity and its bounds. The backend initializes its own state to the same value and
implements `commitBinding(id, value, requestId)` to apply a change. Returning success
acknowledges the submitted value. Reject an inadmissible change with
`InvalidRequestProblem` before modifying engine state.

Core checks the generation, revision and control domain and serializes commits with
other backend commands. Report `Backend.Event.BindingRemoved({ runtimeId, id })` when a
value stops being writable while its runtime goes on, as when its cell was deleted. Core
then withdraws the binding, and a commit to it answers `404`. Core publishes the accepted value
and answers retries. A backend whose commit changes a bound variable of the same name
reports `Backend.Event.VariableUpdated` before it returns. It can use `schedule` to request a dependent evaluation.
It names `requestId` as the `cause` of that update and among the requests of the run, so
clients find both by the key of the commit. A change that nobody asked for has no `cause`. The
[wire contract](../@mori-protocol/extensions/bindings/spec.md) describes the
operations a client sees.

## Serve a feature beside the core routes

Core serves the routes in `Protocol.Api`, the core protocol with the extensions every
mori host serves. A host package that offers a host API extension, such as `mori.sql`, or a
route of its own supplies its handlers as a `Feature` and passes it to `Host.make` or
`Host.layer`, and `Http` mounts it beside the core routes behind the same token,
loopback, and permission checks. A host that mounts no handler for a route answers
`404` for it.

```ts
import { Context, Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import * as Feature from "@mori/core/Feature";
import * as Host from "@mori/core/Host";

const greeting = Feature.make(GreetApi, {
  handlers: HttpApiBuilder.group(GreetApi, "Greet", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return handlers.handle("greet", ({ params }) =>
        Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
          notebook.use(Greeter, (greeter) => greeter.greet),
        ),
      );
    }),
  ),
  operations: {
    "example.greet": (services) => Option.isSome(Context.getOption(services, Greeter)),
  },
});

const host = Host.layer({
  operations: [...Host.operations, "example.greet"],
  features: [greeting],
});
```

A backend offers the feature its engine services in `Backend.services`, here
`Context.make(Greeter, { greet })`. `notebook.use` calls a service as one backend
command, so a notebook's teardown waits for it, and a failure the handler did not
expect answers `500`. A notebook lists one of the feature's `operations` only when
its engine serves it. `notebook.relation` runs a read against an execution's table
with the revision checks of `mori.relation.query`. A project offers services to its
features in `ProjectOptions.services`, which handlers read with `host.project`, and
`host.mutate` gives a feature's mutations the core receipts. `@mori/sql` serves the
`mori.sql` and `mori.files` extensions this way.
