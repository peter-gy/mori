# @mori/compose

Serve composite notebooks, whose cells run in different engines and form one reactive graph, to any marimo host client. [Host protocol](../../vendor/host-protocol/README.md) · [Serving a notebook](../@mori-core/README.md)

```ts
import * as Http from "@mori/core/Http";
import { ComposeHost, Engines, writeExamples } from "@mori/compose";

await writeExamples("notebooks");
const app = Http.toWebHandler(
  ComposeHost.layer({ root: "notebooks", engines: [Engines.sql(), Engines.js()] }),
  { token: "secret" },
);
```

Mount the handler with `Http.nodeListener` or `Bun.serve` and call `dispose()` when the server closes. `writeExamples` creates the directory when it is missing and writes `tier.mori`, where a JavaScript cell reads a threshold that a DuckDB cell holds.

## Cells and engines

Each cell names its engine on its first line, and the rest of the cell is that engine's own code:

```text
%%sql
threshold = 500
```

```text
%%js
const tier = threshold > 400 ? "premium" : "standard";
```

`%%sql` cells are `@mori/sql` cells evaluated by DuckDB, `%%js` cells are `@mori/js` cells evaluated in a worker, and `%%md` cells render their Markdown. A cell without a marker is Python, so the same code computes the same thing on every composite host, and it fails with `engine-unavailable` on a host without a Python engine. A marker the host does not know fails with `unknown-engine`.

A composite notebook has one namespace. Its analysis gives each cell the `parents` its own engine reports, with names another engine defines resolved to the cell that defines them, so a client draws one graph across engines. A name two engines define is a `multiple-definitions` error on both cells, and a cycle across engines is `cycle-dependencies`. Cells with such an error fail without running, and the cells that read them skip.

## Runs and values

A run plans against the document it was accepted in, runs one engine at a time, and publishes one execution per cell under the composite's own ids. Running a cell also runs the cells that read from it, across engines, and every ancestor whose result is not current. Pass `onCellChange: "lazy"` to run only the requested cells and those ancestors.

A value crosses engines as immutable JSON bytes. The run captures it in the producer's engine and materializes a fresh copy in each consumer's run, and the consumer's execution records the composite revision it read in `depends_on`. So editing a SQL cell outdates the JavaScript results that read it, by the protocol's own freshness rules, and running the SQL cell again makes them current. Values cross only when they read back as the same value, so objects are plain, integers stay within ±(2⁵³ − 1), and SQL cells read scalars. A value the contract refuses fails the reading cell with a `transfer` error that names the value's path and how to convert it, and so does a value an engine cannot read, such as a list a SQL cell expects as a scalar. When the stored bytes of a value are lost or damaged, the reading cell fails the same way and the next run of a reader runs the producer again. A run in which any cell fails ends `failed`.

Each engine runs in the composite host's process, with private notebooks of its own that no client sees. Composite notebooks offer every notebook operation except `runtime.execute`, so scratch code answers `501`.

## Notebook files

A notebook is any file under the root whose first line is `# mori-compose notebook v1`, whatever its extension. The file stores each cell's exact code with its id, name, and settings, so a notebook reads back as it was saved. The host reads a notebook only as a regular file inside the root, so a symbolic link, or a directory that leads outside the root, is refused. It skips hidden and `node_modules` directories, and reports the project `partial` with the reason when it stops scanning at 16 levels or 10,000 files or refuses or cannot read a file. Saving writes a temporary file beside the notebook and renames it into place, and asks the client to reload or overwrite the file when it changed since the host read or wrote it.

The host keeps its captured values and its engines' files in a directory of its own under `$XDG_STATE_HOME/mori/compose`, or the `state` option, and removes it when it closes. A host that starts removes the directories of earlier hosts whose process has exited.

A catalog or notebook stream carries the `mori.composite` object. Its
`document_etag` identifies the document whose markers select the engines.
Each engine reports its status and its runtime version when available.
