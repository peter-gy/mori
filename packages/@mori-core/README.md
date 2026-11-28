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
    replyInput: (inputId) =>
      Effect.fail(new Problems.NotFoundProblem({ detail: `No input ${inputId}` })),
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

const app = Http.toWebHandler(
  Layer.provideMerge(
    catalog,
    Host.layer({
      operations: Host.operations.filter(
        (operation) => operation !== "runtime.execute",
      ),
    }),
  ),
  { token: "secret" },
);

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
host's pings. The host builds when it receives its first request. Under Node, pass
`Http.nodeListener(app)` to `http.createServer`.

## What the engine provides

The notebook owns the protocol state, so a backend only runs work. A runtime starts
in two steps: `prepare` acquires what it needs before anything is public and may
fail with `DecisionRequiredProblem` to ask the client, then `start` adopts the
preparation once the runtime is published. A restart prepares its replacement with
the decisions the old runtime started with. Runs reach
`runCells` one at a time in the order the host accepted them, with the document
as it was when each was accepted. Cancelling a run the backend has not received,
or interrupting while runs wait, completes them without calling the backend.
Reports apply in order, after the command that caused them.

Omit `execute` and leave `runtime.execute` out of the host's operations when the
engine has no scratch execution. Add `analyze` to publish each cell's definitions,
references, and parents, and `save` to write revisions to a store. A backend
reports `DocumentChanged` when the store changes outside the host, and
`VariableUpdated` when a value changes without a run, which outdates the results
that read it.

A command that throws, dies, or fails ends its runtime `failed`, naming the
command. The notebook publishes an input `answered` once `replyInput` returns, and a
reply that cannot be delivered ends its input's run. `replyInput` fails with a
problem when the engine refuses the answer, which answers the reply and leaves the
input pending. Variable updates and unbinds name their runtime, and the notebook
drops one whose runtime has ended. Report each variable change before the end of
the runtime whose namespace changed. An
engine's tests check that with `EngineContract.suite` from
`@mori/core/testing/EngineContract`. Removing a notebook, or closing its host, waits
for the backend calls in flight before the backend's scope closes.

## Publish the host for local clients

```ts
import * as Discovery from "@mori/core/Discovery";

yield *
  Discovery.publish({ url: "http://127.0.0.1:2718/api/marimo/v1", token: "secret" });
```

The record stays in `~/.local/state/marimo/hosts-v1` while the scope is open, so
marimo's discovery and clients built on it can find the host.

A host that offers `mori.value.read` supplies `Backend.readValue`. The host
checks the notebook's permission before resolving the name. Core checks its
revision before sampling and again before returning the bytes. Backends also
check the requested revision at the point where they read the binding.
