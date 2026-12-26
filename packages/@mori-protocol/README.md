# @mori/protocol

`@mori/protocol` defines the HTTP operations and stream records mori's hosts and clients share.

```ts
import * as Client from "@mori/protocol/Client";
import { Schemas } from "@mori/protocol/Schemas";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";

const catalog = Effect.gen(function* () {
  const client = yield* Client.make("http://127.0.0.1:2718/api/marimo/v1", "secret");
  return yield* client["mori.sql"].catalog({
    params: { notebookId: Schemas.NotebookId.make("nb-orders") },
  });
}).pipe(Effect.provide(FetchHttpClient.layer));
```

`Client.make` takes the API URL and token a host publishes in its discovery record. The
client has one group for each part of the contract: `Host` and `Notebook` for marimo's
[host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md),
and one for each extension, such as `client["mori.relation"].query` or
`client["marimo.breakpoints"].replaceBreakpoints`. An operation on a whole project is in
the extension's `.projects` group, such as `client["mori.sql.projects"].join`.
[@mori/clients](../@mori-clients/README.md) builds on it with sessions that follow the
streams.

## Extensions

Everything mori adds to marimo's protocol is a host API extension named `mori.<name>`. Its
schemas are in `src/extensions`, and its spec, examples, and conformance tests in
`extensions/<name>`. The [mori protocol guide](../../docs/protocol/guide.md) introduces
them with examples and says how to add one.

| Extension        | Module      | Spec                                                                       |
| ---------------- | ----------- | -------------------------------------------------------------------------- |
| `mori.value`     | `Values`    | [Read a variable at a revision](extensions/values/spec.md)                 |
| `mori.relation`  | `Relations` | [Query and export the table an output shows](extensions/relations/spec.md) |
| `mori.output`    | `Output`    | [Read the full text behind a capped output](extensions/output/spec.md)     |
| `mori.binding`   | `Bindings`  | [Change a value of a running engine](extensions/bindings/spec.md)          |
| `mori.cell`      | `Trials`    | [Try a cell's code while it is typed](extensions/cells/spec.md)            |
| `mori.result`    | `Results`   | [Find the input that gives a result](extensions/results/spec.md)           |
| `mori.notebook`  | `Config`    | [Change a notebook's app config](extensions/config/spec.md)                |
| `mori.guide`     | `Guide`     | [Guide agents through a host's notebooks](extensions/guide/spec.md)        |
| `mori.syntax`    | `Syntax`    | [Read and rewrite a cell's source](extensions/syntax/spec.md)              |
| `mori.composite` | `Composite` | [Follow engines, links, and segments](extensions/composite/spec.md)        |
| `mori.sql`       | `Sql`       | [Inspect a database, preview, select, and join](extensions/sql/spec.md)    |
| `mori.files`     | `Files`     | [Import a data file](extensions/files/spec.md)                             |
| `mori.http`      | `Http`      | [Describe the request behind an output](extensions/http/spec.md)           |

Every mori host serves `Api`. The host that offers `mori.sql` or `mori.files` mounts
`SqlApi` or `FilesApi` beside it. `ClientApi` combines them with marimo's own extensions
and is what a client is built from. [Canvas](config/canvas/spec.md) defines the canvas
clients keep in the app config.

## Newer hosts

A client keeps working with a host newer than itself. Problem types it does not know
decode into `UnknownProblem` with their `type`, `title`, `status`, `detail`, and other
members, and `UnknownStreamEvent` keeps an unknown event's name and JSON payload.
`eventNames` lists the events an object definition declares, and `kindOf` reads the kind
back from an event name. `allowlist` in `@mori/protocol/Proxy` derives the headers and
media types a gateway forwards from `ClientApi`.

## The recorded contract

```sh
bun run --cwd packages/@mori-protocol openapi
bun run --cwd packages/@mori-protocol openapi --mori
```

The first command prints the OpenAPI document of everything a mori host serves, with
routes under `/api/marimo/v1`. The second prints the part mori adds to marimo's protocol:
the extension routes, the stream records, and every schema they are made of.
[openapi.json](openapi.json) records that part, and a test fails when the contract
differs from it. Record a deliberate change from the repository root:

```sh
bun run --cwd packages/@mori-protocol openapi --mori > packages/@mori-protocol/openapi.json
```
