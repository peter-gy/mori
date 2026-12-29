# @mori/compose

Serve composite documents, whose cells run in different engines and form one reactive graph, to any marimo host client. [Host protocol](../../vendor/host-protocol/README.md) · [Serving a document](../@mori-core/README.md) · [Design](../../docs/compose/DESIGN.md)

```ts
import * as FileHost from "@mori/core/FileHost";
import * as Http from "@mori/core/Http";
import { ComposeHost, Engines, examples } from "@mori/compose";

await FileHost.examples("notebooks", examples);
const app = Http.toWebHandler(
  ComposeHost.layer({
    root: "notebooks",
    engines: Engines.engines,
    python: { checkout: "../marimo" },
  }),
  { token: "secret" },
);
```

Mount the handler with `Http.nodeListener` or `Bun.serve` and call `dispose()` when the server closes. `FileHost.examples` creates the directory and, while it holds no files, writes nine documents. `fireflies.mori` integrates coupled oscillators in JavaScript, measures the runs in DuckDB, and draws them in Lua. `coffee.mori` models a café's day in Malloy over a DuckDB menu and the cups JavaScript simulates, draws it in Lua, and links the regulars a Malloy document queries. `deliveries.mori` finds the shortest round through the stops of a DuckDB table in C++ and draws it in Lua. `rides.mori`, `members.mori`, and `checkout.mori` link documents on other hosts. `conference.mori` weighs an in-person conference against an online one across DuckDB, JavaScript, Malloy, Python, and Lua, linking `research_graph.sqlite` and `carbon_budget.py`. `marimo.mori` fetches marimo's releases and the commits to its host protocol with `%%hurl` under a live release count, forecasts the next protocol change, links a document on every other host (as [Linked documents](#linked-documents) shows), and holds two requests that publish the forecast to the JavaScript host. `python` names a [marimo](https://github.com/marimo-team/marimo) checkout whose `marimo edit` runs `%%python` cells with [uv](https://docs.astral.sh/uv/), so leave it out on a machine without one.

Serve roots whose parent directories and contents you and trusted local processes control.

## Engines

`Engines.engines` lists every engine mori serves, each declared by its own package as an `Engine` from [`@mori/core/Engine`](../@mori-core/README.md#write-an-engine). The composite host runs the cells of each engine it is given in a private host of that engine, and leaves out an engine whose program, such as `Rscript`, is not installed. A cell of that engine then fails with `engine-unavailable` and says how to install the program. The cell markers it accepts, the guide it publishes for each kind of cell, and how it describes cells to clients all come from the declarations, and so do the `mori serve` commands and the names and logos the web app shows. `@mori/compose/Engines` loads only declarations, so a browser may import it. Adding an engine to mori is one line in [Engines.ts](src/Engines.ts). [Write an engine](../../docs/engines/guide.md)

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

`%%sql` cells are `@mori/sql` cells evaluated by DuckDB, `%%js` cells are `@mori/js` cells evaluated in a worker, `%%cpp` cells are [`@mori/cpp`](../@mori-cpp/README.md) cells compiled into one program, `%%mojo` cells are [`@mori/mojo`](../@mori-mojo/README.md) cells compiled and run in a persistent Mojo worker process, `%%lua` cells are [`@mori/lua`](../@mori-lua/README.md) cells evaluated in a Lua state, `%%malloy` cells are [`@mori/malloy`](../@mori-malloy/README.md) cells whose queries run in DuckDB, `%%hurl` cells are [`@mori/hurl`](../@mori-hurl/README.md) HTTP requests, `%%r` cells are [`@mori/r`](../@mori-r/README.md) cells evaluated in a persistent `Rscript` process, `%%python` cells are marimo cells, and `%%md` cells render their Markdown. A cell without a marker is Python, so the same code computes the same thing on every composite host, and it fails with `engine-unavailable` on a host without a Python engine. A marker the host does not know fails with `unknown-engine`. A Python cell that calls `input()` publishes an input that any client answers with `input.reply`.

SQL, JavaScript, C++, Mojo, Lua, Malloy, and R table results support paging, filtering, sorting, and column profiles through the composite document. Each result keeps the snapshot from the child execution that produced it. A SQL or Malloy result also exports as Parquet, and a SQL result as the query that selects its rows again. The descriptor of each table lists what it exports as. Python outputs that carry inline records or a typed [Data Resource](https://specs.frictionlessdata.io/data-resource/) can use the same table viewer.

A composite document has one namespace. Its analysis gives each cell the `parents` its own engine reports, with names another engine defines resolved to the cell that defines them, so a client draws one graph across engines. A name that two engines, two links, or a link and an engine define is a `multiple-definitions` error on each of the cells, and a cycle across engines is `cycle-dependencies`. Lua cells keep the names of Lua's standard library and helpers, so `math` in a `%%lua` cell stays Lua's module when a Python cell runs `import math`. Malloy reserves its function names and time units, so a value another engine names `floor` or `day` stays out of `%%malloy` cells. Give it another name to read it in Malloy. R cells keep the `mori` prelude, such as `theme_mori`, and base names such as `c`, `T`, and `letters`, and a call such as `n()` resolves only to an R function, so a value another engine names `n` reaches R only where a cell reads it as a value. Cells with such an error fail without running, and the cells that read them skip.

## Inputs

The composite publishes `mori.syntax` with each cell read by its engine's own parser, after the marker line: a `%%sql` body as the SQL host reads it, a `%%js` body as the JavaScript host reads it, a `%%mojo` body as the Mojo host reads it, a `%%lua` body as the Lua host reads it, a `%%malloy` body as the Malloy host reads it, a `%%hurl` body as the Hurl host reads it, a `%%r` body as the R host reads it, and Python by the marimo convention. A `%%hurl` cell that sends a POST, PUT, PATCH, DELETE, or GraphQL mutation is manual: the composite runs it only when a run names it, never as a dependent or a stale ancestor, and skips a cell that needs it with the reason `manual`. In this document, `threshold` and `speed` are source parameters, and `%%sql` cells open in the SQL editor:

```text
%%sql
threshold = 500
```

```text
%%js
const speed = 3;
```

A runtime declares the runtime bindings of its engines when it becomes ready, such as a `%%js` cell's `const rate = mori.live(0.5, { min: 0, max: 1, step: 0.1 })` or a `%%lua` cell's `local gravity = mori.live(240, { min = 40, max = 800, step = 10 })`. An engine whose cells declare a binding starts with every cell of its kind, so its runtime sees each declaration. A commit reaches the engine at its own runtime and revision, then the composite runs the cells that read the binding across engines, without running the declaring cell. When a live value leaves its engine, because its cell was deleted or other code binds the name, the composite withdraws the binding and a later commit to it answers `404`. A cell deleted during a run keeps its binding until the run ends. A live value declared again binds its source value and becomes adjustable once the runtime restarts. [Live values](../@mori-js/README.md#live-values)

## Runs and values

A run plans against the document it was accepted in and publishes one execution per cell under the composite's own ids. Each engine runs its cells in turn. SQL, C++, and Lua cells reach nothing but the names they read, so they run beside the cells of other engines that share no value with them. Cells of the other engines can share a file or a service that no name tells, so they run in document order as far as the names allow. Running a cell also runs the cells that read from it, across engines, and every ancestor whose result is not current. Pass `onCellChange: "lazy"` to run only the requested cells and those ancestors.

The composite reads a value from the engine that holds it when a cell of another engine needs it. Adding a reader therefore leaves the cell that made the value as it ran. The first read fixes the bytes of a revision, every later cell gets a fresh copy of them, and each records the public revision it read in `depends_on`. A cell runs again for its readers when those bytes are gone, as after the disk lost them. A value that cannot cross, such as a function, fails its reader with `transfer` and the reason. Scalars cross as JSON. Tables cross as [Apache Arrow IPC streams](https://arrow.apache.org/docs/format/Columnar.html#ipc-streaming-format). A SQL bridge exposes a table as a relation. A JavaScript bridge reads an array of records, a Lua bridge reads a list of records whose columns keep their order, with `null` fields left out, a Malloy bridge reads a table as a source of the same name and a scalar as a given that cells read as `$name`, and a Hurl bridge passes a scalar as a variable that templates read as `{{name}}` and a table as its JSON text. A Python bridge reads a list of dictionaries and accepts up to 100,000 rows within the spool's JSON byte limit (16 MiB by default). An integer outside JavaScript's safe range or a decimal must be cast to a suitable type before conversion to records. A `DOUBLE` of any finite size crosses as it is.

DuckDB, JavaScript, C++, Lua, and Malloy run in the composite host's process, each runtime with `%%mojo` cells has a Mojo worker process, and Python runs in a `marimo edit` process the host starts when a notebook first needs it, with a host record no client discovers. Each engine keeps private notebooks of its own that no client sees, and a runtime starts the engines its notebook's cells name before it reports `ready`. The host submits each request to marimo once, so a lost answer, a request that takes longer than 30 seconds, or a stream that breaks ends the marimo process: the runtime ends `failed`, naming the Python engine, and the next runtime starts a fresh process. Run code in a cell of the appropriate engine. Every engine runs in UTC, so a clock time without a zone is the same moment in each, whatever the server's time zone is.

Use `mori.value.read` with the name and revision reported by the notebook. A value that a cell of another engine read, or that a link committed, returns its held snapshot. Every other value returns a live sample from its engine. Stock marimo has no operation that reads a value, so the composite runs a few lines of scratch code in its private marimo process, which takes about 10 ms. Check `Mori-Capture` for the capture mode.

## Linked documents

```text
%%link js:../js/pricing.js
growth = growth
```

A link resolves its path against the composite project root. The optional qualifier matches the grant’s `engine`. Custom hosts can supply any identifier beginning with a letter and containing letters, digits, underscores, periods, or hyphens. Prefix a relative filename containing a literal colon with `./`. Each assignment binds the local name on the left to the source name on the right. Start the source runtime and run the cells that bind the names before running the link. The document in the example must appear in a host grant with the `mori.value.read` operation. `mori demo` grants the composite host `pricing.js`, which `members.mori` links this way, and the tables of `city_bikes.duckdb` and `ecommerce_analytics.duckdb` that `rides.mori`, `members.mori`, and `checkout.mori` link.

```ts
const grants = [
  {
    name: "mori-js",
    engine: "js" as const,
    url: source.api,
    token: source.token,
    paths: [pricingPath],
    operations: ["mori.value.read" as const],
  },
];
const host = ComposeHost.layer({
  root,
  engines: [Engines.sql, Engines.js],
  grants,
});
```

Here `source` is the JavaScript listener and `pricingPath` is the absolute notebook path in its catalog. Readers of the composite can read imported values. Links sharing a granted source notebook share a stream attachment.

`marimo.mori` in `examples/compose` links one document of each kind. Its link cells, each a cell of its own below, read a table from a SQLite database on the SQL host, values from a JavaScript, a Lua, a Malloy, and a Hurl document, a query result from another composite, and a stock marimo notebook's variable:

```text
%%link sql:../sql/research_graph.sqlite
venues = venues

%%link js:../js/pricing.js
arpu = arpu

%%link lua:../lua/automata.lua
rule = rule

%%link malloy:../malloy/shop.malloynb
region = region

%%link hurl:../hurl/protocol.hurl
sentence = sentence

%%link ./coffee.mori
hourly = hourly

%%link python:../python/carbon_budget.py
budgets = budgets
```

A SQLite table arrives as a table in every engine, like a DuckDB one. `rule` is a Lua live value: dragging it in `automata.lua` advances its revision and reruns any composite cell that reads it. The demo grants each of these paths and runs the cells that bind them, including the `hourly` query of `coffee.mori` on the composite host itself.

The link publishes a sample when its source revision changes. While a source cell reruns, the link keeps the previous sample. An unbound name leaves the local namespace. A disconnected source or an ended runtime leaves the sample available with its status. Under autorun, a changed sample queues the cells that read it behind previously accepted runs. A link reads the document at its path, also after somebody put another one there, and what that document computes arrives as a new sample. Each sample names the source revision it was read at.

### Composite and stock marimo sources

A link can read another composite document. Composite documents on one host link each other without a grant, and a grant with `engine: "compose"` admits the documents of another composite host. `checkout.mori` in `examples/compose` links `members.mori` this way:

```text
%%link ./members.mori
plan = plan
```

When a composite on the same host does not bind a linked name yet, the link starts its runtime and runs the cells that bind the name, then reads it, so `checkout.mori` runs even when nobody has run `members.mori`. A source with a run in progress may be about to bind the name, so the link waits for that run first. Two composites that link each other can each need the other to run first. The link that finds this fails at once, and the error says which document waits for which and what to run first:

```text
right.mori waits for x from left.mori, and left.mori waits for y from right.mori, so none of them can finish. Run the cell that binds x in left.mori first.
```

Each wait of a link on its source ends after `linkTimeout`, five minutes by default, and the link then fails, naming the source and what it had not done. Other links of the document keep following their sources meanwhile. A link that reads a name while its source binds it again reads the newer value once the source's run ends. A name the source still does not bind fails the link cell with a message naming the source. Under autorun, the link runs again once that source binds the name.

Each sample in `mori.links` carries its `ancestry`, the source bindings its revision derives from across every composite it passed through, and its `depth`, the number of links it crossed. The composite traces ancestry from the execution that bound the revision through the revisions it recorded in `depends_on`, so two names imported through one link cell keep separate ancestry. An ancestor names its binding by host instance, notebook id, cell id, and variable name, with the resolved path for display. A sample that derives from this link's own binding of the name, or from a cell that reads it, would feed the document its own output, so the link refuses it: the link cell fails with `link-cycle`, the link reports `cyclic` with a `message` naming the cell, and the previous sample stays. Two composites may still import independent values from each other. A sample deeper than `linkDepth`, 8 by default, is refused the same way. A composite source's value reports `outdated` freshness when a linked revision it derives from is outdated in its own source, so staleness travels down a chain of composites.

A link belongs to the code its cell ran. Editing the cell ends the link, and `mori.links` reports it `unresolved` until the cell runs again. A sample a retained result read, or that a name still holds, stays in `mori.links` when the link runs again or is edited, so a chain of composites can still trace the results that read it.

A stock marimo notebook has no value endpoint. A grant with `engine: "python"` and `operations: ["runtime.execute"]` lets a `python:` link sample one:

```text
%%link python:../python/queueing.py
today = summary
```

The composite reads a value through a scratch run on the source, which the source's clients see in its runs, and reads the result from its spool, so the source must run on the same machine as the same user. It keeps the sample only when the source still holds the revision its stream showed when the scratch run started, and records the sample with that revision, its digest, and the time the scratch run started. Each scratch run writes into a file of its own, which goes when the sample succeeds, fails, or is cancelled. The grant lets the composite run code inside that document, so give it only for documents you own.

## Notebook files

A document is any file under the root whose first line is `# mori-compose notebook v1`, whatever its extension. The file stores each cell's exact code with its id, name, and settings, so a document reads back as it was saved. The host reads a document only as a regular file inside the root, so a symbolic link, or a directory that leads outside the root, is refused. It skips hidden and `node_modules` directories, and reports the project `partial` with the reason when it stops scanning at 16 levels or 10,000 files or refuses or cannot read a file. Saving writes the new text to a hidden file beside the document and exchanges it with the notebook file in one step, so the path names a whole document at every instant. The save asks the client to reload or overwrite the file when it changed since the host read or wrote it. When another program writes the file during the save, the save yields: their version stays at the path, and a version they wrote into the host's file while it was installed stays beside the document as `<file>.<random>.conflict`, which discovery passes over. A host stopped during a save can leave a hidden `.<file>.<random>.tmp` file, which may hold the only copy of a version another program wrote at that moment, and nothing removes it. A write through a descriptor another program opened before the save, landing after the save last read the file it removes, is lost with that file, as with any save that replaces a file. Saving needs a file system that can exchange two names atomically, which macOS and Linux local file systems can. On a volume that cannot, such as FAT or some network shares, a save fails with a message that says so and leaves the file as it was.

The host keeps its captured values and its engines' files in a directory of its own under `$XDG_STATE_HOME/mori/compose`, or the `state` option, and removes it when it closes. A host that starts removes the directories of earlier hosts whose process has exited.

## Composite state

A notebook stream names the engine of each cell in `mori.syntax`, and the catalog stream lists a document's engines in `mori.composite` for a launcher. An `engine` of null marks a cell whose marker names no engine this host has.

A notebook stream carries the `mori.links` object, in which each link cell reports its source, its status, and the samples of every name it binds, and `host_id` names this host's instance in ancestry. When a runtime stops or fails, its links are reported `unresolved` with no samples. The [composite extension spec](../@mori-protocol/extensions/composite/spec.md) defines how long each object lives and what a client rebuilds after a reset.

A notebook stream carries one `mori.segment` object per step of each run's plan, published when the run plans and again when a value it reads was staged or loaded. How far a step is, how long it took, and how it ended follow from its executions, which `@mori/view` works out. A segment names its engine (`sql`, `js`, `cpp`, `mojo`, `lua`, `malloy`, `hurl`, `r`, `python`, `link`, or `md`), or null for cells that nothing can run, and the public executions it evaluated. Its `inputs` list each value the step read from another engine, with the composite revision, digest, encoding, and size of the bytes, and how long reading it and loading it took. A segment travels with its run, so a stream filtered by `run_id` carries it, a snapshot rebuilds it, and `mori.segment.removed` follows when the host releases the run.
