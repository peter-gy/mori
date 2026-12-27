# Composite documents

A composite document is one reactive document whose cells run in different engines. `@mori/compose` is the host that serves it. This page explains how that host works and why it is built this way, for somebody who is about to change it.

[Principles](../principles.md) defines host, client, runtime, and document. The [package README](../../packages/@mori-compose/README.md) shows how to serve composite documents, and the [extension spec](../../packages/@mori-protocol/extensions/composite/spec.md) defines what clients read of them. The code writes _notebook_ where this page writes _document_, as the host protocol does.

## What it does

Each cell names its engine on its first line. The rest of the cell is that engine's own code.

```text
%%sql
threshold = 500
```

```text
%%js
const tier = threshold > 400 ? "premium" : "standard";
```

DuckDB evaluates `threshold` and a JavaScript worker evaluates `tier`. A client sees one document with one runtime and one dependency graph. The execution of `tier` records which revision of `threshold` it read, although another engine bound it:

```json
{
  "id": "exec-5q2m",
  "cell_id": "tier",
  "state": {
    "status": "completed",
    "outcome": { "kind": "succeeded" },
    "depends_on": { "threshold": { "execution_id": "exec-9k4d", "update": 0 } }
  }
}
```

From that record a client works out by the protocol's own rules that `tier` is outdated once somebody edits `threshold`. A client that knows nothing about composites gets the same answer. The whole design serves this property: every engine keeps its own way of running cells, and the public record reads as if there were one.

The composite host does this without an engine of its own. It is a client of other hosts. For every engine that a document uses, it keeps private **child notebooks** on that engine's host, puts the document's cells of that engine into them, runs them there, and translates what the children report into the document's own executions, outputs, and variables.

## The parts

The backend of a composite document is a `Backend` as [`@mori/core`](../../packages/@mori-core/src/Backend.ts) defines it. Core owns the cells, the queue of runs, and the streams. The modules below are in [`packages/@mori-compose/src`](../../packages/@mori-compose/src).

| Module                                                             | What it owns                                                                        |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `ComposeHost.ts`                                                   | The host: its directory of documents, its engines, its spool                        |
| `Engines.ts`, `internal/engines.ts`                                | The list of engines, and how the composite starts and calls each one                |
| `Grammar.ts`, `Syntax.ts`                                          | What a marker means, and how clients read a cell's body                             |
| `Analysis.ts`                                                      | The dependency graph of one document revision, merged from the engines              |
| `Plan.ts`                                                          | Which cells a run evaluates, and in which steps                                     |
| `Coordinator.ts`, `Run.ts`                                         | Runs, cancellation, the composite runtime, and reading values between engines       |
| `Mirror.ts`                                                        | Translating a child's records into public ones                                      |
| `Results.ts`                                                       | The public results: each execution, each name's revision, and which bytes were kept |
| `Projection.ts`, `Child.ts`                                        | The child notebooks, and the order in which their records are applied               |
| `Spool.ts`                                                         | The bytes of values that crossed between engines                                    |
| `Links.ts`, `Sources.ts`, `internal/waits.ts`, `internal/rerun.ts` | Cells that read other documents                                                     |
| `Marimo.ts`, `Python.ts`, `Scratch.ts`                             | Python through a private `marimo edit` process                                      |

The code has short names for things that this page describes in words. A **bridge** is an import cell, a **segment** is a step of a run as clients see it, an **attempt** is the child run of one step, a **capture** is the kept bytes of one revision, and a file is **staged** while a step may load it. [Write an engine](../engines/guide.md) shows what a new engine has to supply.

The rules that depend on timing are checked as models in [`specs`](../../packages/@mori-compose/specs). A `*.tla.ts` file there names the functions it covers, and `node scripts/verify.ts` checks it. This page names the model behind a rule where it describes one.

## Cells and names

`%%` and the engine's kind make up the marker, such as `%%lua`. Two kinds need no engine. `%%md` renders Markdown, and `%%link` reads names from another document. A cell without a marker is Python. That default belongs to the format, so the same code computes the same thing on every composite host. A host without Python fails such a cell instead of guessing another engine.

The engine is written in the code because the code is the one place every client can write to. A client that creates a cell sends its id, code, name, and settings, and a host refuses a request with members it does not know. With the engine in a setting or in a record of its own, a client that knows only the host protocol could not create a `%%lua` cell. `%%` cannot begin a statement in the languages mori runs, so a marker is never mistaken for code.

A document has one namespace. A name belongs to one defining cell, whichever engine it runs in. [`Analysis.ts`](../../packages/@mori-compose/src/Analysis.ts) works out the graph in two rounds, because an engine resolves a name only against cells of its own notebook:

1. Each engine analyzes the document's cells of its kind and says what they define.
2. Each engine analyzes them again beside a placeholder cell for every name that other engines and links define. It then says what each cell reads.

The merge keeps the `parents` that each engine reports, because an engine can know an edge that no name tells. marimo orders a Python cell that deletes `x` after the cells that read `x`, for example. A parent that is a placeholder becomes the cell that defines the name.

The composite adds the errors that no engine can see. Two engines that define one name make `multiple-definitions`, and a cycle through several engines makes `cycle-dependencies`. A marker that names no engine is `unknown-engine`, an engine this host does not run is `engine-unavailable`, and a link cell that does not parse is `invalid-link`. A cell with an error fails when it runs, and the cells that read from it skip.

A name that an engine cannot use, such as `day` in Malloy, gets no placeholder there. The cell that mentions it then means the engine's own `day`.

Analyses are computed one revision at a time and kept while a run needs them. A run is planned for the document it was accepted with, so an edit that arrives a moment later cannot take its analysis away. An engine is asked again only when its own cells or its placeholders changed.

## Child notebooks

The document's cells of one engine are its **projection**. Each document has two child notebooks for each engine it uses, both opened on first use:

- The **analysis child** holds whatever revision is being analyzed. It never runs a cell.
- The **execution child** holds the cells of one accepted document while a run evaluates them.

One child for both would let the analysis of a new edit change the notebook that a run is about to use. Restoring it before each run would make analysis wait for execution. The price is a second notebook for each engine, and one more analysis of its cells.

A run writes the engine's whole projection, not only the cells it needs. An ancestor that the engine evaluates by itself then runs the code of the accepted document too.

Engines run lazily in the child: they evaluate the cells the composite names and the ancestors that are out of date, and never start work on their own. Otherwise an engine would run the readers of a cell before the composite gave them the values of other engines.

The composite is the only writer of a child, and `ChildDocument.tla.ts` checks that a run and the removal of deleted cells do not cross. No client sees the child notebooks, and no permission leads to them. For the same reason a composite document does not offer `runtime.execute`. Scratch code would run in a child, see the private cells, and change what the composite believes about it.

### Two kinds of engine hosts

Every engine except Python has its host inside the composite's process, also those that start workers or programs of their own, such as JavaScript and R. The composite calls that host's functions directly, so a call answers with its result or with the problem that refused it, and nothing can get lost between the two. Python is a separate `marimo edit` process, reached over HTTP, where an answer can get lost. [Python](#python) describes what follows from that.

### Records arrive in order

The composite learns what a child did from the child's log. The child's host hands over each record as it appends it, and [`Child.ts`](../../packages/@mori-compose/src/Child.ts) keeps them until the coordinator applies them, in order and under its lock. A child is followed from its creation, so nothing has to be reconstructed from a snapshot.

A child holds at most 16 MiB of records that were not applied yet. Past that, the composite gives the child up, because its account of it is incomplete. When the child runs cells, that ends the composite runtime. Guessing what the dropped records said could show a cell as running that ended, or the other way round.

## Ids, and what stands for what

Public execution ids are minted by the composite, as any backend mints its own. Child ids never reach a client. The ids of the private cells say what they are: `c-` before the hex of a public cell id, and `b-` before the hex of a name for an import cell. So a public cell cannot collide with a private one, whatever its author called it, and no table of ids has to be kept.

[`Mirror.ts`](../../packages/@mori-compose/src/Mirror.ts) translates everything else:

| In the child                                 | In the document                                                                  |
| -------------------------------------------- | -------------------------------------------------------------------------------- |
| An execution of a cell that the run planned  | The execution that was published when the run was planned                        |
| An execution that the plan did not have      | A new execution of that cell in the same run                                     |
| An execution of an import cell               | None. It stands for the revision whose bytes it loaded                           |
| A revision, in `depends_on` or of a variable | The revision that the same value has in the document                             |
| The times of an execution                    | The same times, so an execution published late keeps the duration it had         |
| The cells an error points at                 | The public cells, with an import cell replaced by the cell that defines the name |

Execution ids that spell the run and the cell, such as `run-1/a#2`, were rejected. `a#2` is a legal cell id, so the second execution of `a` could collide with the first one of `a#2`.

A cell can change a value after it completed, as a Python thread that calls a `mo.state` setter does. The child publishes the new revision, and after it the completed execution again with the revision advanced. The composite publishes both in that order and does not wait for the second before it shows the first. In between, the cell shows as outdated, as it does in marimo itself.

## Runs

Runs wait in core's queue and start in the order they were accepted. A run keeps the document it was accepted with, whatever is edited while it waits or works.

### What a run evaluates

[`Plan.ts`](../../packages/@mori-compose/src/Plan.ts) starts from the cells that were asked for. With `autorun`, the default, it adds the cells that read from them, across engines. It then adds each ancestor whose result does not hold any more, and leaves the others as they are. `Graph.currency` in [`@mori/core/Graph`](../../packages/@mori-core/src/Graph.ts) decides that for the composite and for the engines on core's shared loop, so a document is planned the same way in one language and in several. A manual cell, such as an HTTP POST, runs only when somebody names it.

Two more rules exist only because values cross between engines:

- **The bytes are gone.** A cell whose result holds runs again when a cell of another engine needs its value and the bytes that earlier readers got are lost, as after the disk lost a file. [How a value crosses](#how-a-value-crosses) says why the value is not simply read again.
- **A value is loaded anew.** An engine that loads a new revision of a name outdates every cell of its own that read the name, directly or through others. When a planned cell depends on such a cell, that cell joins the plan. The composite knows this before the run, so it publishes the executions it will need and no result changes behind its back.

### In which order

The plan is cut into **steps**. A step holds cells of one engine that can run together, and clients see each one as a `mori.segment`. A step waits for the step before it on the same engine, and for every step with a cell that it reads from. Steps that nothing orders run side by side.

Two cells can also share something that no name tells: a file that Python writes and R reads, or a service that a POST changes. So the steps of engines that reach outside the document run one after the other, and link cells count among them. An engine whose cells reach nothing but the names they read sets `contained` in its [declaration](../../packages/@mori-core/src/Engine.ts), which is off by default. SQL, C++, and Lua do. `RunSteps.tla.ts` checks that a step waits for what it needs.

The plan stays with one engine as long as it can, because each change of engine costs a child run. A Python cell can therefore run before an R cell that stands above it when no name connects the two. Cells that depend on each other through a file need a name that says so.

Before each step, cells that cannot run are completed without the engine. A disabled cell and everything below it skip, and so does what reads from a cell that failed. A cell with an error in its analysis fails with that error.

### One step

For each step of an engine the coordinator

1. starts the engine's child runtime, unless it runs already,
2. writes the engine's cells into the execution child, with an import cell for each name they read from elsewhere,
3. admits the child run under its lock, and
4. mirrors what the child reports until the child run ends.

The coordinator reads values at two moments. Before the first step it reads what the run needs from cells that the run leaves alone. After each step, and before the next one of that engine, it reads what later cells of other engines need. The engine evaluates nothing then, so no cell changes a value while it is read. When a commit or a Python thread changes one all the same, the coordinator reads the newer revision.

A run fails when one of its executions failed. The results of the steps that worked stay. There is no transaction across engines.

## How a value crosses

A value crosses in three stages. The coordinator reads it from the engine that holds it, keeps the bytes, and has the reading engine load them.

### The first read counts

A value is read when a cell of another engine needs it, and not before. It is read at the revision its name holds, through the same operation that serves [`mori.value.read`](../../packages/@mori-protocol/extensions/values/spec.md) to clients. Adding a cell that reads an old result therefore leaves that result alone, however long the cell that made it took.

The first read for a cell of another engine decides what a revision is from then on. The bytes are kept, and every later reader in another engine gets the same ones. This has to be so, because some values answer differently each time. A SQL view over `random()` is evaluated anew by each read, and two cells that claim to have read the same revision would show different numbers. It is also why lost bytes make the producer run again: a second read could contradict what earlier readers saw.

A refusal counts as well, for all readers of that run. A cell that needs a value which cannot cross starts, fails with the kind `transfer`, and names the reason and the cell that defines the value:

```text
fn cannot cross to another engine: $ is function, which JSON cannot hold
```

A client can commit a live value while a run works. The cells of that run get what was read for them, record that revision, and show as outdated. With `autorun` they run again. `make.take` in `Coordinator.ts` is the one place that reads for all engines.

An **export cell** beside the producer, which writes the value out as part of the producer's run, was rejected. It can run only when the producer does. A new reader would make the producer run again and get another value, and every engine would need syntax and a serializer for it.

### The spool

The [spool](../../packages/@mori-compose/src/Spool.ts) is a directory of files named by the SHA-256 of their content. It belongs to one host process and goes away with it. A file stays while something pins it: a revision that a name holds or a kept execution can still name, or a step that is about to load it. The last pin that goes takes the file along. `SpoolPins.tla.ts` checks this.

A JSON value may take 16 MiB, a table 256 MiB, and the spool 2 GiB in all. A value past a limit fails its readers with the limit in the message. Python takes a table as a list, which may have 100,000 rows and 16 MiB.

Everything that changes the files takes turns. A caller that is interrupted leaves at once. A turn that had begun finishes without it, and cleaning up is never skipped, so a disk that hangs cannot hold up a stop. `TransferStop.tla.ts` checks that. A step that reads nothing from other engines takes no turn.

One store shared by all composite processes was rejected. Each process would hold pins that the others cannot see, and could delete what another one is about to load.

### Import cells

The reading engine gets a value from an **import cell**, a private cell in its execution child that defines the name. In JavaScript it is `const threshold = await mori.load("sha256-9f3c….json");`, and every engine has a form of its own. The analysis child holds an import cell that names no file, such as `await mori.load(null)`. It is the placeholder that lets the engine resolve the name, and it never runs.

The engine recognizes the form before it evaluates anything, so a cell of the document that defines a `mori` of its own does not change it. Python is the exception. marimo knows no such form, so the import there is ordinary generated code that opens the file, and mori recognizes it by its first line. A cell that is written like one fails with `private-form`.

An import cell runs again only when its engine does not hold the revision yet. While it does, the cells that read the name keep their results.

It would look simpler to hand a child run its values together with its cells, and to have no import cells. Three things speak against it. Stock marimo resolves a name only when some cell defines it, so Python would need the hidden cells anyway, with their ids, failures, and order. C++, Malloy, and SQL use the import as a cell of their own program, where C++ takes the type of the value from it. And the composite would still have to know which revision each engine holds, because the plan depends on it. The change would move the import cells into every engine without removing one.

### What the bytes mean

Scalars, lists, and objects cross as JSON. Tables cross as an [Arrow stream](https://arrow.apache.org/docs/format/Columnar.html#ipc-streaming-format), and so does a JavaScript array of records. Python sends lists and dictionaries as JSON and refuses a data frame. SQL reads only scalars from JSON, so a list of dictionaries from Python cannot reach a `%%sql` cell. An engine with tables of its own, such as DuckDB, loads one as a table, and the others get a list of records. [`@mori/core/Transfer`](../../packages/@mori-core/src/Transfer.ts) and [`@mori/core/Table`](../../packages/@mori-core/src/Table.ts) hold the rules, and the generated code in `Python.ts` follows the same ones.

The rules refuse a value that would arrive as another one, apart from the three cases listed after this paragraph. A tuple would come back as a list, `NaN` has no spelling in JSON, and an integer beyond ±(2⁵³ − 1) would lose digits in JavaScript. A refusal says where in the value the problem is, and mostly how to convert it. So a document can fail where a looser conversion would have run.

Three rules are easy to miss:

- A large whole number of a floating-point type is written with an exponent, such as `1e+17`, so that no engine takes it for an integer.
- An engine that reads a table as records gets its dates and timestamps as text. The engines that compute with times run in UTC, so a clock time without a zone means the same moment in each of them.
- JavaScript records with different fields become one table, and a field that a record lacks reads as null.

Parquet was rejected for tables because it cannot be written as a stream, and JavaScript would need a WebAssembly decoder to read it. Values inside protocol records were rejected because every snapshot would carry every value.

## Freshness

A client decides whether a result is outdated by comparing what the execution read with what the names hold now. Inside a document the composite only has to record the right revisions in `depends_on`, and it adds no rule of its own.

A link crosses into another document, where that comparison ends. A value can be outdated in the document it came from while the link still holds it. The host protocol has no way to say that in `depends_on`, so the cells that read the link stay current by its rules. `mori.links` publishes the freshness of the source next to each name, and mori's clients show it.

Nothing flows the other way. The document that a link reads sees a reader, and nothing of what the reader does with the value.

## Links

A link cell names a document and the names it takes from it:

```text
%%link js:../js/pricing.js
growth = growth
```

After its cell ran, a link follows its source. Each new revision of a linked name is read as a new **sample**. When its bytes differ from the last one, the local name gets a new revision, and with `autorun` the cells that read it run again. `LinkRerun.tla.ts` checks that they run once for each sample. The link behaves like an input that another document sets.

### Who may read what

The host needs a **grant** to read another host. A grant names the host, the documents, and whether the link may read values or also run scratch code. Discovery finds hosts and grants nothing. Whoever may read the composite document can read the values that its links brought in, so granting a source publishes those values to them.

The composite documents of one host need no grant between them, because every client of that host can read them all.

A link reads its source and never edits or stops it. A link to a composite on its own host goes further. When the source does not bind a name yet, the link starts its runtime and runs the cells that bind it, except manual ones.

### A path names whatever is there

A link follows its path. When the source's host restarts, or somebody puts another document at the path, the link finds the document that is there now, and what it computes arrives as an ordinary new sample. `SourceWatchers.tla.ts` checks that a link finds its source again. A sample says which revision of which document it was read from.

Asking a person to confirm a source whose code changed was rejected. While the host keeps running, the same change is an ordinary update, so the question would come only after restarts. To ask it, the host would have to note in the document what the link read, which makes running a link an edit.

### Samples that belong together

The names of one link come from one state of the source. When a link cell runs and the source binds a name again between two reads, the link reads all of them again, twice at most, and then fails. While a link follows its source and the source still computes one of the names, the link waits and then takes all that changed, so the cells that read them run once. `LinkCommit.tla.ts` checks the link that follows.

A name can also turn into something that the link cannot take, such as a function. A link that follows a mori host then keeps the older sample of that name and goes on with the others. A link to stock marimo stops at such a name and takes none of the changes. A link cell that runs fails as a whole, because it binds all of its names or none.

A source takes a variable away when its cell starts to run again, before the new value exists. A link must not treat that as the name being gone, or each run of the source would take the value away from the cells that read it. It keeps its sample as `pending` until the source settles. Only then does a name that did not come back become unbound.

While the runtime lives and the link cell exists, a sample stays published as long as a kept result read it, also after the cell ran again. `LinkSamples.tla.ts` checks this for a link that follows its source. A composite that links this document traces its own values through these records.

### Waits and cycles

A link can wait for a source to finish a run or to answer a read. Such a wait ends after `linkTimeout`, five minutes by default, with an error that says what the source had not done. A source has less time for what should be quick: 10 seconds to list its documents and to send the state of one, and 30 seconds to start its runtime. Links that follow their sources wait independently, so a slow source does not hold up the others. Link cells of one run go one after the other. A source that is gone is asked again after waits that grow from one second to 30.

Two composites can link each other. That is allowed as long as no value feeds back into itself, so `a` can give `x` to `b` and take `y` from it. Three checks keep it safe:

- **Waiting.** The documents of one host share a list of who waits for whom. A link that would close a circle fails at once with `link`, and says which document to run first. `LinkWaits.tla.ts` checks that no set of links waits forever, and `SourceRuns.tla.ts` that two links do not run the same source twice.
- **Origin.** Each sample carries its `ancestry`, the bindings its value derives from across all the documents it came through. A sample that derives from the link's own readers would feed the document its own output, so the link refuses it. A link cell that runs fails with `link-cycle`. A link that was only following its source turns `cyclic` and keeps the sample it had.
- **Depth.** A value may cross eight links by default, and one more is refused in the same way. This stops a loop between documents whose records reach each other too late for the ancestry to show it.

Ancestry follows revisions and not cells, which is why two values that cross one link cell together stay apart.

### Sources in stock marimo

marimo has no operation that reads a value. With a grant for `runtime.execute`, a link submits a few lines of scratch code to the source, which write the value into a file of the spool. The people who use that document see these runs in its queue. The code runs with the rights of the document, so such a grant is for sources that you trust, and both processes have to share a disk.

marimo runs one thing at a time. The revision that the source shows when the scratch run starts is therefore the one the code reads. The link discards the sample when the name holds another revision at the end.

## Live values, tries, and searches

Some abilities belong to an engine, and the composite passes them on.

- **Live values.** A cell can declare a value that clients set, such as a slider. The child runtime that declared it owns it. A commit goes to that child. With `autorun` the composite then runs the cells of all engines that read it. Finding those cells takes an analysis, which can be slow, so the commit does not wait for it. `LiveReaders.tla.ts` checks that the readers run once more after the last commit.
- **Tries.** A client can run a cell while somebody types it. The composite tries it in the child when that cell is all that has to run and the child already holds every value it reads. Otherwise the edit is accepted untried, as for an engine without tries.
- **Searches.** The question which input gives a wanted result goes to the child that runs the cell. A value that came through another engine cannot be searched through.

## Python

Python cells run in a stock `marimo edit` that the composite starts when a document first needs it. mori changes nothing in marimo, so everything here works through marimo's host API. Three consequences are worth knowing.

**An answer can get lost.** If the composite submits a run and never hears back, it cannot know whether marimo runs it. Asking again could run a cell twice. So the composite does not try to find out. It treats the process as one **generation** and ends it at the first doubt: a lost answer, a request that takes longer than 30 seconds, a stream that breaks, or an exit. One process serves all documents of the host, so the runtime of each document that uses Python fails, and the next one starts a fresh process. `PythonProcess.tla.ts` checks this. Every request is sent once.

**Reading a value is a run.** The composite reads a Python value with the same scratch code that a link uses, in its own process. That takes about 10 ms, most of it in marimo.

**`input()` needs a session.** marimo answers `input()` only for a run that names the session of the runtime. A new process first has to pass a test cell that writes a file and asks for a line, which proves both the shared disk and the session. A process that fails it never serves a document.

The process isolates nothing. It runs as the same user as the host, and its record is kept out of discovery only so that clients do not list it.

## Starting, stopping, and what gets lost

A composite runtime stands for the child runtimes it started. It starts the engines that the document names before it reports `ready`, and fails when one of them cannot start. An engine that a later edit brings in starts with the first run that needs it.

### Cancelling

Cancelling, interrupting, and stopping all begin by setting the run's **fence**. A step checks the fence and admits its child run in one step under the coordinator's lock, and a cancellation takes the same lock. So either the child run was admitted and its id is known, or it never will be. An interrupt can therefore not hit a run that was accepted after it.

The fence also wakes whatever the run waits for: an engine that is slow to start, a read, a turn on the spool. None of them can hold up a cancellation. Before the cancellation answers, the coordinator applies everything the children reported, so a run that the answer shows as queued never starts. `CompositeRuntime.tla.ts` checks the races between runs, cancellations, stops, and faults.

The composite sets no deadline for a cell, because ending a runtime whose work would have succeeded is worse than waiting. An engine may set its own, as Hurl does for a request. The composite's deadlines are for what should be quick. An engine has 30 seconds to analyze, to stop, or to answer a cancellation.

A cell that does not stop is the engine's to deal with. When a JavaScript worker, a Lua worker, or an R process has not stopped soon after it was asked to, its engine ends it. The values go with it, which ends the composite runtime. A Python run is cancelled again every second until it ends, because marimo's kernel can miss a signal that comes as a run starts.

### What is lost when

The composite relies on what its children hold. When one of them loses its values, no honest answer is left for the cells that read from it, so the whole composite runtime ends.

| What happens                                                                                  | What is lost                                                                                                    | What remains                                                 |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| A cell fails                                                                                  | Its value, also the one from before, and those of the cells below it that the run had planned, which skip       | Every other result                                           |
| A run is cancelled                                                                            | The earlier values of all cells that it had planned, and executions that did not finish                         | What finished before, and values that were already read      |
| An engine's runtime ends by itself, or an engine does not answer a cancellation in 30 seconds | The values of all engines and the samples of links. Running cells fail `indeterminate`                          | The results on show, until their cells run again             |
| The Python process stops answering                                                            | The same, in every document that uses Python                                                                    | The same                                                     |
| Somebody stops the runtime                                                                    | The values of all engines and the samples of links                                                              | The results on show                                          |
| An engine refuses to stop, or takes more than 30 seconds                                      | Its child notebook, with the tables that its results show. For Python the whole process, as in the row about it | The composite runtime stops all the same                     |
| The disk loses the bytes of a value                                                           | The value for readers in other engines                                                                          | The producer, which runs again when the next reader needs it |
| A linked document goes away                                                                   | Nothing at first. The link says `disconnected`                                                                  | Its last samples, and the cells that read them               |
| The host stops                                                                                | All values and results, and the spool                                                                           | The documents that were saved                                |

`indeterminate` means that nobody can say how the cell ended. Core cancels the cells that had not started.

## What to rely on, and known limits

Cells can rely on this:

- All cells that read one revision from another engine got the same bytes.
- `depends_on` names the revision that the cell read, whichever engine bound it.
- A cell runs again for a reader in another engine only when its result does not hold or its bytes are gone.
- An engine works on one step at a time.

These limits are known:

- **Changes in place.** A cell that appends to a list of another cell changes the value without a new revision, in JavaScript and in Python. The first reader in another engine gets what the list holds then, and all later readers get the same. No engine tracks such changes, and the composite cannot see them either.
- **Two sources.** The names of one link belong together, apart from one that the link cannot take. Those of two links do not, and a source can change more often than a link samples it.
- **Names that a marimo source cannot send.** One such name holds up the others of its link, unlike with a mori host.
- **Two links with one name.** Two link cells that bind the same name are not reported as `multiple-definitions`, unlike two engines. The name then belongs to neither, and a cell that reads it finds nothing.
- **Order that no name tells.** Cells of one engine are grouped, so two cells that share a file across engines need a name between them.
- **One process.** The hosts of all engines but Python share one process, and a crash there takes every document along.
- **No scratch code.** A composite document cannot run code outside a cell. It would need its own idea of which engine's values the code sees.
- **Twice the notebooks.** Two child notebooks for each engine cost memory, and an engine analyzes an edited cell up to three times before it runs.
- **marimo's habits.** Python depends on behavior that the host protocol does not promise: the session rule, and that marimo drops names no cell defines. The test cell at the start and the suites that run against the pinned marimo catch a change.

## Alternatives that were rejected

The sections above give the reasons for the choices they describe. These concern the design as a whole.

**A view over existing documents.** A composite could show the cells of documents that already exist and add edges between them. Those documents stay shared, so another client could start a run in one while a composite run works in it, and an edit across two of them could not be applied as one. The composite would report values that it does not own.

**Imports in the engine's own code**, such as `segments = mori.ref("segments")` in a Python cell. The engine's analyzer would not see the edge, user code would need a token for the host, and nobody could tell which revision it read.

**Calling the embedded engines over HTTP.** The composite could talk to all engines the way it talks to marimo. Each answer could then be lost or arrive after a cancellation, and the composite would have to rebuild what an ordinary function call tells it.

**Rebuilding a child's state from a snapshot.** A snapshot that was taken before a run was admitted can arrive after it. The composite would then take the run for one that ended.

**Letting a link start runs itself.** A link asks core for a run of its readers, and that run waits in the queue like those of clients. A run that the runtime announces by itself would go ahead of runs that people had already asked for.
