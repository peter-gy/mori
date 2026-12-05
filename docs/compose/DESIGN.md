# Composite notebooks

This document is the design of `@mori/compose`, the host that serves composite notebooks:
the cell model, execution and freshness across engines, how values cross between engines,
the protocol surface, the packages it touches, and the tests that hold it to the contract.
It describes the mori workspace of 2026-11-28 and the marimo revision mori vendors,
`748136961`. The [marimo host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md)
as marimo ships it, and stock marimo itself, stay fixed, so everything composite is built on
the protocol's stable records or on features mori defines.

The design is delivered in slices, each a working product ([11](#11-increments)), and
[12](#12-status-and-open-work) says which have shipped and what remains open. Numbers such as
#11416 are marimo pull requests, where the protocol's reasoning is recorded. The appendix
summarizes how the design was reviewed.

## Summary

A **composite notebook** is a notebook whose cells run in different engines and form one
reactive graph. `@mori/compose` serves composite notebooks. It is a host built on
`@mori/core` whose backend drives other hosts. Each cell names its engine on its
first line. The first slice proves the central claim with two cells:

```text
%%sql
threshold = 500
```

```text
%%js
const tier = threshold > 400 ? "premium" : "standard";
```

The composite evaluates each engine's cells in private **engine notebooks** on that engine's
host: DuckDB through `@mori/sql`, JavaScript through `@mori/js`, and Python through a
`marimo edit` process the composite owns. A value crosses engines as immutable bytes. A
private **export cell** captures it in the same child run as the cell that produced it, and a
private **bridge cell** materializes it in the consuming engine. Over the marimo host
protocol, the composite's document, analysis, runs, executions, and variables are those of a
single notebook, and a composite execution records in `depends_on` the revision it read,
whichever engine bound it. Fields that play no part are left out of this excerpt.

```json
{
  "execution": {
    "id": "ex-5q2m",
    "cell_id": "tier",
    "state": {
      "status": "completed",
      "outcome": { "kind": "succeeded" },
      "depends_on": { "threshold": { "execution_id": "ex-9k4d", "update": 0 } }
    }
  }
}
```

Editing `threshold` outdates `ex-9k4d` because its cell's fingerprint changed, and `ex-5q2m`
because the execution that bound `threshold` is outdated. A stock client derives both with
the protocol's freshness rules, and running `threshold` again under `autorun` makes both
current. Nothing in that sequence tells the client that one cell ran in DuckDB and the other
in a JavaScript worker.

Later slices add owned Python, **link cells** that import sampled values from notebooks on
other hosts under an explicit grant, Arrow tables, and two mori-defined experimental
features: `values`, which reads a variable's value at a revision, and `composite`, which
publishes the state of a composite notebook's engines, links, and transfers.

## Decisions

| Question                             | Decision                                                                                                                                                                                                                       | Section                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| What a composite notebook is         | A notebook with its own document, whose cells name an engine on their first line, plus link cells that import variables from other notebooks                                                                                   | [2](#2-the-composite-model)                               |
| How cells reach other hosts          | Engine cells delegate to private engine notebooks. Link cells sample variables of granted source notebooks                                                                                                                     | [2.4](#24-engines-and-projections), [2.5](#25-link-cells) |
| How the coordinator controls engines | Direct calls on the embedded hosts' services, with admission, cancellation, interrupt, and stop ordered under one lock and records applied in log order. The private marimo is a process generation that any ambiguity retires | [3.6](#36-cancel-interrupt-stop-and-restart)              |
| Identity                             | Public ids minted by the composite. File path and variable name for anything durable, resolved per host session                                                                                                                | [2.7](#27-identity-and-addressing)                        |
| Runs and freshness                   | A run plans against its accepted document and the matching analysis, executes as engine segments in a run-owned scope, and stamps `depends_on` with composite revisions                                                        | [3](#3-execution-and-freshness)                           |
| Data plane                           | Export cells capture values inside the managed evaluation into a spool the composite process owns. Bridges materialize a fresh copy whenever the revision an engine reads changes. Links sample their sources                  | [4](#4-the-data-plane)                                    |
| Protocol surface                     | The stable protocol unchanged. `values` and `composite` are mori features, needed from slice 3                                                                                                                                 | [5](#5-protocol-surface)                                  |
| Packages                             | New `@mori/compose`, later `@mori/protocol`. The client stack moves in one atomic change when a mori client first needs a mori-defined operation                                                                               | [6](#6-packages-and-modules), [11](#11-increments)        |
| First release                        | One DuckDB scalar read by one JavaScript cell, judged by a stock client                                                                                                                                                        | [11](#11-increments)                                      |

## 1. Principles

The host protocol's design reasoning lives in its spec, its Effect contract, and the commit
messages that built them. Each row names a principle, where it is stated, and what it decides
here.

| Principle                                                                                                                                                  | Source                                                                       | Consequence for composites                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A small stable core. New surface goes behind `defineFeature` with its own spec, fixtures, and conformance, and CI fails on a change to the stable document | `protocols/host/README.md`, `experimental/README.md`, #11416, #12050, #11818 | Composite notebooks use the stable protocol unchanged. Value reads and composite state are mori features                                                                                        |
| Objects have ids and lifecycles that belong to the host                                                                                                    | #11179                                                                       | Engine notebooks, transfers, and links belong to the composite host, and every one has an owner that releases it                                                                                |
| At most one runtime per notebook. A fork with its own document or runtime is another notebook                                                              | spec, Runtimes and attachments                                               | One composite runtime made of private engine runtimes. A fork owns its own engine notebooks                                                                                                     |
| Capabilities are permissions, independent of transient state                                                                                               | spec, Capabilities, #11783                                                   | Each mori operation has its own permission, checked whatever the HTTP method                                                                                                                    |
| Idempotency keys name requests, and the retry window is separate from retention                                                                            | spec, Requests and decisions, #11188, #11189                                 | The coordinator calls the embedded hosts in process, once per operation and without a key, so their ledgers hold nothing for it. A submission to the private marimo carries a key and goes once |
| Etags identify content, versions order records, and a stale precondition fails with the current state                                                      | spec, Editing and saving, #11317, #11815                                     | A value read names its revision and fails with the variable as it now is, after the permission check                                                                                            |
| Freshness is a comparison a client makes from code fingerprints and revisions                                                                              | spec, Variables and result freshness, #11277, #11661, #11663                 | The composite stamps `depends_on` with the composite revisions each execution read                                                                                                              |
| A dependency graph can carry edges names cannot express                                                                                                    | `experimental/analysis/spec.md`                                              | Composite analysis preserves each engine's `parents`, including the edges that order a `del` after its readers                                                                                  |
| `reset` means the host cannot replay from the cursor, which history expiry alone can cause                                                                 | spec, Following state, #11360                                                | Embedded children are followed inside their hosts' logs, which never reset. A reset of the private marimo's stream retires its process generation                                               |
| Clients ignore what they do not know. Hosts reject unknown request members at any depth                                                                    | spec, Compatibility and conformance, #11826                                  | Composite state is a new object kind that stock clients skip                                                                                                                                    |
| A notebook's identity is independent of its storage                                                                                                        | spec, Projects and identity                                                  | Public ids are the composite's own. Links resolve paths to session ids                                                                                                                          |
| The contract is defined once and bindings derive from it                                                                                                   | #11816                                                                       | One Effect contract in `@mori/protocol` from slice 3                                                                                                                                            |
| Conformance is tested from a client's perspective                                                                                                          | #11210                                                                       | marimo's live suite runs against each slice with a published profile, and an independent consumer judges cross-engine freshness                                                                 |
| Reports name the runtime they concern, and a late report is ignored                                                                                        | #11206                                                                       | Name-only backend reports carry the runtime id, and the coordinator drops child reports from replaced child runtimes                                                                            |
| Work settles from the inside out                                                                                                                           | spec, Lifecycles, #11992                                                     | Child work settles before the composite executions that mirror it, those before their run, runs before the runtime                                                                              |
| The kernel takes code from runs only, and a run carries the document it was accepted in                                                                    | #11574, #11695                                                               | Each child run executes a whole projection generation of its composite run's accepted document                                                                                                  |
| Runs start in acceptance order, and cancellation names a run and never reaches its successor                                                               | #11645, #11646, #11649                                                       | Runtime-origin runs enter the same FIFO as client runs, and cancellation is fenced per composite run                                                                                            |
| A command's events are delivered after its backend call                                                                                                    | #11205                                                                       | `runCells` returns at once, and orchestration reports from its own scope                                                                                                                        |
| Names agree across objects on the wire                                                                                                                     | #12126                                                                       | Composite variable names equal the names in composite `defs` and `refs`                                                                                                                         |
| Outcomes are named for what the upstream cell did                                                                                                          | #11683                                                                       | Skips across engines use `upstream-failed`, `upstream-stopped`, `disabled`, or `superseded` as the cause warrants                                                                               |
| Execution policy is a runtime or per-run decision, and stays out of the document                                                                           | #11252                                                                       | `autorun` and `lazy` are a composite host option                                                                                                                                                |
| Custom events describe occurrences. Recoverable state must be an object                                                                                    | spec, Custom events, #11215                                                  | Link, engine, and transfer state are objects present in snapshots                                                                                                                               |
| Operations are calls independent of transport                                                                                                              | #11485, #11488                                                               | The coordinator calls the embedded engines' host services directly, the same operations their HTTP routes serve                                                                                 |

## 2. The composite model

### 2.1 Terms

- **Composite notebook**: a notebook that `@mori/compose` serves. Its document belongs to the
  composite and is stored in a composite document file.
- **Engine**: a kind of host that evaluates cells of one language: `sql` (`@mori/sql` on an
  in-memory DuckDB), `js` (`@mori/js`), `lua` (`@mori/lua`), and `python` (marimo).
- **Engine cell**: a cell whose code starts with `%%sql`, `%%js`, `%%lua`, or `%%python`, or that
  has no marker and is Python.
- **Projection**: a private notebook on an engine's host that holds one composite notebook's
  cells of that engine. Each composite notebook has an **analysis projection** and an
  **execution projection** per engine.
- **Foreign name**: a name a cell of another engine or a link defines.
- **Bridge cell**: a private cell that defines one foreign name from an immutable blob.
- **Export cell**: a private cell that captures one name's value into an immutable blob.
- **Spool**: the directory of immutable blobs one composite host process owns.
- **Link cell**: a cell that starts with `%%link <locator>` and binds local names to sampled
  values of a source notebook.
- **Source** and **grant**: the notebook a link reads, and the configuration that permits the
  composite to read it.
- **Child run**: a run the composite submits to an execution projection.

### 2.2 A composite notebook

The first slice's notebook has two cells. The demo of section [8](#8-the-demo) grows to this
document, where the engines meet through `segments`, `plan`, and `threshold`:

```text
cell         code
ltv          %%link ../sql/ecommerce_analytics.duckdb
             ltv = analytics.customer_ltv_segments
assumptions  %%link ../js/pricing.js
             growth = growth
             churn = churn
             months = months
threshold    %%sql
             threshold = 500
segments     %%sql
             segments = mo.sql(f"""SELECT … FROM ltv …""")
plan         %%python
             plan = {…}
customers    %%js
             const customers = Array.from(…)
margin       %%js  …
trend        %%js  …
summary      %%js  …
```

Its analysis publishes `parents` across engines: `segments` has `ltv` and `threshold`, `plan`
has `segments`, and `customers` has `plan` and `assumptions`. A client that draws the graph
from `parents`, as the graph explainer of moku, another client of the host protocol, does
(moku #43), draws one pipeline.

### 2.3 Cell grammar

```text
code    = [marker LF] body
marker  = "%%" kind [SP argument]
kind    = "sql" | "js" | "lua" | "python" | "link" | "md"
```

1. A cell without a marker is Python. The default is fixed by the format, so the same code
   computes the same thing in every composite document and on every host.
2. An unknown kind is an error diagnostic with `source: "mori"` and `kind: "unknown-engine"`,
   and the cell fails without running. A kind whose engine the host lacks is
   `engine-unavailable`, and the cell fails the same way.
3. The body is the engine's own cell format: an `@mori/sql` cell (`name = mo.sql(f"""…""")` or
   a literal parameter) for `sql`, an `@mori/js` cell for `js`, an `@mori/lua` cell for `lua`,
   and a marimo cell body for `python`.
4. `%%link` takes a locator. Each nonblank body line is `local = source_name`, and `#` starts a
   comment.
5. A `%%md` cell renders its body as Markdown into `text/html`. The composite renders it
   itself, so it needs no engine, defines and reads no names, and runs in any slice.
6. A cell's `code_fingerprint` is `@mori/core`'s `text-v1` digest of the exact code, marker
   included. A composite document has no setting that changes what unchanged code computes,
   so the text identifies the computation.
7. Ranges an engine reports are relative to the body. The composite adds one line to every
   range of a cell that has a marker.
8. A body that is exactly an engine's import or export form ([4.1](#41-export-and-bridge-cells))
   is an error diagnostic with `kind: "private-form"`, and the cell fails without running.
   The coordinator owns those forms in its projections, so a user cell cannot stand in for a
   bridge or capture a value outside a plan.

The marker is the whole first line, so `%%sql` followed by a newline and nothing else is an
empty SQL cell, and a first line that does not start with `%%` makes the whole code a Python
body. Kinds are case-sensitive.

The engine lives in the code because the code is the only field every client writes. Edits
carry `CellInput { id, code, name, config }`, and a host answers `invalid-request` to an
unknown member at any depth. marimo set the precedent: SQL and Markdown cells are code that
calls `mo.sql` or `mo.md`, and a client chooses the editor from the code. `%%` cannot start a
statement in Python, JavaScript, or SQL, so a marker never collides with a body.

### 2.4 Engines and projections

Engine hosts are private to the composite host process. Every engine runs lazily, so it
evaluates the cells the composite requests and the ancestors it considers stale, and never
schedules work on its own. The coordinator holds each embedded host's service and calls it
directly. It reaches the private marimo with `@marimo-team/client` over loopback.

| Engine   | Host                                                                                                                                            | Projections                                               | Reached through                                           |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------- |
| `sql`    | `createSqlHost` in the composite's process with `scratchEngine: "duckdb"`, `onCellChange: "lazy"`, and the spool                                | scratch notebooks created by name in its rootless project | its host service, called directly                         |
| `js`     | `JsHost.layer` in the composite's process, rooted in the instance directory, with `onCellChange: "lazy"` and the spool                          | files in that root                                        | its host service, called directly                         |
| `python` | `marimo edit <instance>/engines/python --headless`, spawned and stopped with the composite host's scope, with `XDG_STATE_HOME=<instance>/state` | files in that root                                        | loopback HTTP with the token from its private host record |

The Python root holds a `pyproject.toml` that marimo reads as its nearest project
configuration (`PyprojectConfigReader` in `marimo/_config/manager.py`):

```toml
[tool.marimo.runtime]
on_cell_change = "lazy"
auto_instantiate = false
```

Each composite notebook has two projections per engine it uses, created on the engine's
first use and removed with the composite notebook.

- The **analysis projection** holds the revision the coordinator is analyzing. The
  coordinator writes it only from the analysis step of [2.6](#26-names-and-analysis), one
  revision at a time, and reads its `analysis` records. It never starts a runtime.
- The **execution projection** holds one **projection generation** at a time: every cell of
  that engine at one accepted document, with configs and order, plus a bridge for every
  foreign name those cells read and the export cells one child run needs. Only the run
  orchestration writes it, one generation per child run, and it stays fixed from the edit
  through the child run's completion.

The composite is each projection's only writer. It reads the projection's document from the
host, writes a generation as one atomic edit whose every change names the etag it read, and
takes the etags the edit's answer returns. A `412 precondition-failed` means another writer
changed the projection, and fails the segment's cells with the engine's message.

Private cell ids are minted independently of public ids and mapped both ways
([2.7](#27-identity-and-addressing)), so no public cell id can collide with a bridge or an
export cell.

A private marimo is a second process running as the same OS user. Its host record stays out
of shared discovery, which hides it from clients. It isolates nothing from other code that
user runs.

### 2.5 Link cells

```text
%%link ../sql/ecommerce_analytics.duckdb
ltv = analytics.customer_ltv_segments
```

**Grants.** A composite reads sources only under grants configured on the composite host.
A grant names a host (by its discovery record name and URL, or a managed host the caller
passes), the notebooks it covers, and the operations the composite may use there:
`mori.value.read` for mori hosts, and separately `runtime.execute` for the stock marimo
sampler ([4.4](#44-sampling-sources)). Discovery locates hosts and never grants access.
Granting a source to a composite publishes the linked values to every client that may read
the composite notebook. The composite checks the grant again whenever a link's locator or
its source generation changes, and serves imported values only under the composite
notebook's own permissions.

**Locators.** A locator is `[<engine>:]<path>`. A relative path resolves against the composite
project's root, so moving a composite document inside its project keeps its links. The
composite resolves a locator by indexing the catalogs of granted hosts by absolute notebook
path, which is the project's `root` joined with the notebook's `path`. Notebooks with a null
root or path cannot be linked by path. A locator follows its path: after a restart it binds
to whatever notebook the path names. The composite persists, per link, the source host record
name and a digest of the source's cells and their code fingerprints at its last commit, and
reports `replaced` when a binding to another source notebook finds different code, so a user
can confirm the new binding. The notebook a link committed from in the current host session is
the same notebook whatever it computes now, and the digest leaves out settings and
`app_config`, so a composite source that records its own link expectations is not replaced.
Two hosts serving the path make the link `ambiguous` unless the engine qualifier and the grant
leave one.

**Sources.** A grant names a host that implements revision-addressed value reads, or a stock
marimo host (`python`) that permits the scratch sampler. A composite host's own composite notebooks are sources of each
other without a grant, reached through the host's API in process, since every client of the
host already reads both.

**Values.** A link cell's execution samples each source variable and binds the local names.
After that a link behaves like an input element whose value another notebook sets: a new
source revision becomes a new sample and a `VariableUpdated` for the local name. Section
[3.5](#35-links-as-inputs) defines the states and commit points.

**Authority.** A link never starts, stops, or edits its source, and a native link only reads
it with `mori.value.read`. The stock marimo sampler is the one exception that runs code
there: it submits scratch code to its source, visible in the source's run queue, and is
configured as a separate grant for trusted sources.

**Replacement.** A source that a restart finds replaced keeps the link's last sample and
reports `replaced`. The link binds the new notebook only after a `notebook.edit` rewrites the
link cell, so a person confirms the new binding with an ordinary edit. The composite keeps
each link's expected source, the host record name and the digest of the source's code, in the
document's `app_config` under `mori.links`, so the expectation survives restarts with the
document.

**Presence.** The composite attaches to each linked source notebook once per grant, with
`Marimo-Attachment-Kind: composite`, a display name such as `composite revenue` that stays
under the 256-character limit, and an opaque `Marimo-Attachment-Identity` minted per
composite notebook. Links to one source notebook under one grant share that watcher, which
closes when its last link or its notebook goes away.

### 2.6 Names and analysis

A composite notebook has one namespace. A name has one defining cell across all engines and
links. Two definers produce `multiple-definitions` on both cells, the kind marimo's analyzer
reports.

Composite analysis for a document revision `D` is computed in two phases on the analysis
projections.

1. **Definitions.** Each analysis projection holds `D`'s cells of its engine and no bridges.
   Its analysis gives each cell's `defs` and its syntax diagnostics. The composite derives
   every engine's foreign names from the definitions of the other engines and of links.
2. **References.** Each analysis projection gains one unstaged bridge per foreign name. Its
   analysis gives each cell's `refs`, `parents`, and remaining diagnostics. Bridges are needed
   because marimo resolves a reference only against cells of the same notebook and drops a
   name no cell defines (`resolve_cell_references` in `marimo/_runtime/dataflow/edges.py`).

The composite builds each engine cell's entry from the engine's own record. It keeps
`parents` as the engine reports them and replaces each bridge parent with the cell that
defines the foreign name. An edge an engine adds for reasons other than names, such as a
Python cell that deletes `x` following the cells that read `x` (`edges.py:297`), survives
intact. Link cells have `defs` set to their local names and no `refs` or `parents`. Markdown
cells have none.

Composite findings use `source: "mori"`: `unknown-engine`, `engine-unavailable`,
`private-form`, `untransferable`, `link-unresolved`, `link-ambiguous`, `link-replaced`, and
`link-cycle`. Cross-engine `multiple-definitions` and `cycle-dependencies` reuse marimo's
kinds. A name that two engines define gets no bridge in either, so each engine sees its own
definer and the composite reports the conflict.

**Analyses the coordinator owns.** Core asks the backend to analyze the current revision and
publishes the result only while that revision is current, and its queue keeps one pending
revision. A run accepted at `D` cannot depend on that publication, because an edit to `D+1`
before `D` finishes discards it. So the coordinator computes the composite analysis of any
revision it is asked about, and core's `Backend.analyze(D)` and a run accepted at `D` both
ask it for `D`:

1. Requests are served one revision at a time per notebook, because they share the analysis
   projections. A request for a revision already computed or in progress joins it.
2. A result is kept by document etag while it is the latest analysis core asked for or a
   queued or running run holds it, and is released when the last holder settles.
3. Each engine's phase results are reused when the engine's projected cells, and for phase 2
   its bridge names, are unchanged, so an edit re-analyzes only the engines it touches.
4. Waiting for a child's analysis is bounded. A phase that times out or fails fails the
   request with a message naming the engine. Core then logs and publishes nothing, and a run
   that needed the result completes `failed` with the message before planning anything.
5. A run cancelled while it waits stops waiting and completes `cancelled`, unstarted.

Core publishes the analysis of `D` with `document_etag` set to `D`'s etag, and only while `D`
is current.

### 2.7 Identity and addressing

| Object                       | Identity                                                       | Survives                                                  |
| ---------------------------- | -------------------------------------------------------------- | --------------------------------------------------------- |
| Composite notebook           | `@mori/core` notebook id while served, and the document's path | renames and moves while served, restarts through the path |
| Cell                         | the id stored in the document file                             | restarts                                                  |
| Variable                     | its name                                                       | restarts of its host, while a cell still binds the name   |
| Composite execution and item | ids `@mori/core` mints, such as `ex-5q2m`                      | the composite host session                                |
| Projection and private cell  | ids the coordinator mints                                      | the composite notebook's load                             |
| Child object                 | (child host instance, child notebook, child runtime, child id) | the child runtime                                         |
| Link source                  | the locator under its grant, resolved per host session         | restarts and port changes, by resolving again             |
| Ancestor of a linked value   | (composite host instance, notebook id, cell id, variable name) | the source host session                                   |

marimo mints notebook ids at random in each process (`mint` in `marimo/_core/ids.py`, called
from `marimo/_server/host/index.py`), and hosts take a free port on each start, so durable
references use the path and the variable name.

The coordinator keeps bidirectional maps between public and child objects: executions,
items, inputs, cells in `related` lists, and the execution named by `caused_by_id`. Entries
live as long as their owners, and an entry that a retained dependency or receipt still names
stays until that reference goes.

A **fork** is another composite notebook with its own document, runtime, projections, link
watchers, and spool pins. It shares immutable blobs with its origin through independent pins.
A fork has no path, so its relative locators resolve against its origin's project root, which
the fork records when it is created.

### 2.8 The catalog

The composite host serves one project per root directory, with `root` set to that directory.
A file under the root is a composite document when its first line is the signature
`# mori-compose notebook v1`, whatever its extension, so a document created at
`conformance-<hex>.py` is found again after a restart. Discovery opens each file without
following a link, as a regular file in a directory inside the root, and reads its first
line. Once the file is open, the path is resolved again and must still lead, inside the
root, to the opened file, so a directory swapped for a link that leads outside the root is
refused, and a file an editor replaced in place is opened again. A document's bytes come
from the handle that checked them and are registered as read. Discovery skips hidden directories and
`node_modules` as `@mori/js` does, and stops after 16 directory levels or 10,000 files. The
project reports `partial` when the scan stops early or a file cannot be read, naming the
file.

The host publishes its host record with the name `mori-compose`, which the gateway's existing
rule for `mori-<engine>` records lists under the engine `compose`. The host offers
`notebook.create` and the notebook operations, and its project permits `notebook.create`. A
composite notebook's `operations` are `notebook.edit`, `notebook.save`, `notebook.update`,
`notebook.delete`, `notebook.emit`, `runtime.start`, `runtime.stop`, `runtime.restart`,
`runtime.run`, `runtime.interrupt`, `runtime.cancel`, and `input.reply`, and from slice 3 also
`mori.value.read`. The host's own list omits `runtime.execute` and `notebook.open`, so both
answer `501` everywhere. `input.reply` stays offered with no pending input in slice 1, so a
reply names an unknown input and answers `404`. `runtime.execute` stays unadvertised, because stock marimo's scratch context
describes the child projection, exposes bridge and export cells, and can edit and run the
projection behind the coordinator (`get_context().run_cell` in `marimo/_code_mode/_context.py`).

### 2.9 The document file

A composite document file uses the length-prefixed encoding of `@mori/sql`'s scratch
documents (`internal/scratch.ts`), which `@mori/core` takes over as `DocumentFile` with a
signature per format:

```text
# mori-compose notebook v1
# {}
# %% {"id":"threshold","name":"threshold","config":{"column":null,"disabled":false,"hide_code":false,"expand_output":false},"length":21}
%%sql
threshold = 500
# %% {"id":"tier","name":"tier","config":{"column":null,"disabled":false,"hide_code":false,"expand_output":false},"length":59}
%%js
const tier = threshold > 400 ? "premium" : "standard";
```

- The second line is `app_config` as JSON. Each cell header carries its id, name, and every
  config field, and `length` counts the code's UTF-16 code units, followed by the exact code
  and a newline. Markers, whitespace, Markdown cells, and empty cells survive as written.
- Saving writes a temporary file in the same directory, syncs it, and exchanges it with the
  notebook file in one step, so the path always names a whole notebook.
  A document whose file changed on disk since the host read or wrote it answers
  `decision-required` with `reload` and `overwrite`, as `@mori/js` does. Edits accepted while
  a save writes stay unsaved, as `saved_etag` reports.
- Round trips are verified as edit, save, process restart, then snapshot, including a
  document created at the conformance suite's path.

A Markdown encoding would read well on GitHub. It becomes a candidate once it round-trips
every state in this list, marks executable fences the way marimo's Markdown format does, and
keeps ordinary fences inert.

### 2.10 Rejected alternatives

**A federation of existing notebooks.** The composite could present the cells of existing
notebooks as its own and add edges between them. Members stay shared, so another client can
start a run in a member while a composite run is active, against "Hosts that offer execution
MUST execute one run at a time". An edit across two members cannot apply atomically. A fork
needs a fork of every member. The composite would report state held by kernels it does not
own. A read-only federated view remains possible as a client.

**Imports written inside engine code**, such as `segments = mori.ref(…)` in a user's marimo
notebook. The edge would be invisible to the engine's analyzer, the helper would need a host
token in user code, and nobody could pin the revision it reads.

**The engine in a side table**, such as cell config or a feature object. Stock clients could
not create a cell of a given engine.

**One projection per engine for analysis and execution.** Background analysis would edit the
notebook a queued run is about to execute, and restoring a run's document before every child
run would serialize analysis behind execution.

**Deterministic composite ids**, such as `<run>/<cell>#2`. A legal public cell id `a#2`
collides with the second execution of cell `a`, and a user cell named like a bridge collides
with the bridge.

## 3. Execution and freshness

### 3.1 The composite runtime

The composite runtime is the set of execution-projection runtimes the document uses. Its id
is minted by `@mori/core` and changes on every start.

**Slice 1.** The embedded engines ask for no decisions, so slice 1 has no preparation phase.
`start` reports the composite runtime `ready` at once, and each child runtime starts inside
the first run that needs its engine, as the last row of the second table below describes.
`stop` fences every run and cancels each admitted child run in the step that admission
takes, stops every child runtime it started, waits for each to end, and then reports the
composite runtime stopped. A child whose stop is refused is deleted with its notebook. A
child runtime that ends or is replaced without the composite asking ends the composite
runtime `failed`. Reports from child runtimes the composite no longer holds are dropped at
the coordinator boundary by child runtime id, and a new composite runtime starts no child
runtime while an earlier one's shutdown is under way.

From slice 2, starting has a preparation phase before anything is public. `@mori/core` calls
`Backend.prepare(decisions)` outside the notebook lock and inside the request's receipt. The
composite starts each needed engine's execution projection in a fixed order. Each child
starts and joins the scope `prepare` returns in one uninterruptible step, so the scope's
release stops every child the preparation started.

| During `prepare`                          | Answer to `runtime.start`                                                                                                  | Children                                                                                                                  |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| every needed child answers `202` or `200` | `202`, with the public runtime `starting`. `@mori/core` then calls `start(runtimeId, prepared)`, which adopts the children | owned by the public runtime                                                                                               |
| a `runtime.stop` arrives                  | `409 conflict`, and the stop answers `no-runtime`                                                                          | `prepare` is interrupted between children, and the children started so far are stopped before the next preparation begins |
| a child fails to start                    | `202`, then `ended` with outcome `failed` and a message naming the engine                                                  | the others are stopped                                                                                                    |

After the runtime is public:

| Event                                   | Composite runtime                                                                                                                                                         | Children                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| every adopted child is `ready`          | `ready`, with `marimo_version` set to the Python child's version, or null without one                                                                                     | none                           |
| a child runtime ends or is replaced     | `ended`, outcome `failed`, message naming the engine. Unfinished runs fail with that message, executions that started fail `indeterminate`, and queued ones are cancelled | `runtime.stop` on the others   |
| `runtime.stop`                          | `stopping`, then `ended` `stopped` once every child ended                                                                                                                 | `runtime.stop` on every child  |
| `runtime.restart`                       | stop, then a new runtime through `prepare`                                                                                                                                | stop, then start               |
| a run needs an engine with no child yet | stays `ready`. The run's segment for that engine waits for the child. A start failure fails that run, with a message naming the engine                                    | `runtime.start` inside the run |

An empty document needs no child, so its runtime is `ready` at once. A child is stopped
before its projection is removed. The ended public runtime stays until a replacement starts.
Reports from a child runtime the composite no longer holds are dropped.

`prepare` holds one reservation per notebook while the notebook lock is released, so two
differently keyed starts share one preparation. A `runtime.stop` during it cancels the
preparation: the starts that share it answer `409 conflict`, the stop answers `no-runtime`,
since no runtime is public yet, and `@mori/core` interrupts `prepare` and closes its scope,
which stops what it acquired. The next preparation begins once that release has ended, so it
never adopts a child runtime the cancelled one is still stopping.

The composite asks for no decisions and forwards none, because no child can ask for one
where the coordinator calls it. The SQL and JavaScript backends prepare nothing, marimo's
`runtime.start` at the vendored revision starts a session without reading `decisions`
(`StartCall` in `marimo/_core/calls.py`), and every decision those hosts ask for is a save's,
which the coordinator never makes on a child. An engine whose start could ask would answer
through `prepare`, with each decision id prefixed by the engine, such as
`python.environment`. A restart reuses the decisions the runtime it replaces started with,
as `@mori/core` does for every backend.

### 3.2 Runs, plans, and segments

Composite runs are `@mori/core` runs. Client runs and runtime-origin runs share one queue,
start in acceptance order, and carry the document they were accepted in.

`Backend.runCells` returns as soon as it has forked the run's orchestration into a scope the
run owns, so the notebook lock is free while the run works and edits, snapshots, replies, and
cancellations proceed. Orchestration reports through `Context.report` from that scope.

A run's **plan** uses its accepted document `D` and the composite analysis of `D`, which the
run asks the coordinator for ([2.6](#26-names-and-analysis)) and holds until it settles. A run
whose analysis is still being computed waits, publicly queued. The plan follows the merged
`parents` in topological order, preferring to stay in the current engine and breaking the
remaining ties by document order, so independent cells of one engine share a segment.

| Setting             | Plan                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| `autorun` (default) | the requested cells, their descendants across engines, and ancestors without a current, live result |
| `lazy`              | the requested cells and ancestors without a current, live result                                    |

A cell's result is **current** when its latest execution succeeded in the live composite
runtime, ran the code `D` holds, `D` neither disables the cell nor holds an error in its
analysis, it still binds every name it defines, it read exactly the names its analysis now
lists at the revisions they still hold, and every parent's result is current. Presentation
settings, such as a cell's column or `hide_code`, do not change what a cell computes, so they
leave its result current, as the protocol's freshness, which compares code fingerprints,
does. Two more rules close the plan, so that every value a consumer
reads exists as bytes and no child needs work the plan left out:

- **Captures.** A foreign input is usable only when a verified capture of exactly the
  revision the consumer reads is pinned ([4.3](#43-the-spool)). When a planned cell reads a
  foreign name whose producer is current but has no capture of its current revision,
  because no cell of another engine read it when it ran or its export failed, the producer
  joins the plan as if it were stale. Its segment runs it with its export, binding a new
  public revision that the consumer reads. Running the producer again is ordinary reactive
  execution, as an engine runs a stale ancestor, side effects included. A producer that
  cannot run, because it is disabled, fails, or its engine is unavailable, makes the
  consumer skip as any upstream cause does.
- **Fresh bridges.** A bridge runs again in a child run whose planned cells read it when the
  engine does not hold the revision it reads, or when the plan runs the name's producer. In
  that child every same-engine cell that reads the bridged name, directly or through
  same-engine cells, is then outdated. Such a cell that is an ancestor of a planned cell
  joins the plan, so the child runs exactly the closure the composite planned. A bridge that
  holds its revision stays as it is, so the engine's readers of it, and the cells other
  engines ran from them, stay current.

The setting is a `ComposeHost.layer` option and a `--on-cell-change` flag, a runtime setting
like marimo's `on_cell_change`, kept out of the document (#11252).

The composite publishes the plan as queued executions when the run starts. A **segment** is a
maximal stretch of the plan with one engine. `%%md` cells form local steps the coordinator
renders itself, and from slice 3 link cells form segments of their own. Before each step the
orchestration completes every planned cell whose cause makes it skip: `disabled` below a
disabled cell, and the cause's reason below a cell that failed or was skipped in this run,
across engines. A planned cell whose analysis in `D` holds an error, such as a name two
engines define, which no engine sees, completes `failed` with that diagnostic before any
child receives it, and its readers skip. For each engine segment it then:

1. Checks the run's cancellation fence ([3.6](#36-cancel-interrupt-stop-and-restart)).
2. Starts the engine's child runtime if this composite runtime has none yet.
3. Resolves each foreign name the segment's cells read to the pinned capture of the revision
   the name holds now: one an earlier segment just installed, or one an earlier run captured
   for the same revision. The plan's capture rule guarantees one exists.
4. Writes a projection generation for `D`: every cell of the engine at `D`, a bridge for every
   foreign name those cells read, staged with its capture's handle when the name has one and
   unstaged otherwise, and one export cell per name the segment's cells bind that any cell of
   another engine reads.
5. Admits the attempt in one step under the coordinator's lock, which checks the fence,
   stages the segment's handles, and asks the child to admit `runtime.run` with the
   segment's bridges whose engine does not hold their revision yet, then its cells, then
   its export cells, each with the etag the
   generation's edit returned for it. The child answers with its run, or refuses it, and a
   refusal fails the segment's cells with the child's message.
6. Mirrors the child run's events, verifies each export receipt, and installs its blob for
   the revision the export read.
7. Unstages the attempt's handles, removes its unadopted temporary files, and starts the next
   step once the child run has completed.

Every execution a child run produces runs the code of generation `D`, so mirroring it under
`D`'s fingerprints is truthful, including an ancestor the child discovers and runs on its
own. Such an evaluation receives a public execution of its own in the same run
([3.3](#33-ids-and-translation)).

A capture belongs to the revision its export execution read: the coordinator translates the
child revision in the export's `depends_on` into the composite revision, rather than assuming
the revision the plan expected. So the bytes come from the receipt and the revision from the
engine's own record, and a capture is never filed under a revision it does not hold.

The demo's edit to `threshold` produces three child runs.

```text
composite run, origin cells [threshold]
  segment 1  sql      run [threshold, segments, export threshold, export segments]
  segment 2  python   run [bridge segments, plan, export plan]
  segment 3  js       run [bridge plan, bridge threshold, customers, margin, trend, summary]
```

A child run that fails makes the engine skip that engine's descendants, which the composite
mirrors with the engine's reasons. Planned executions in later segments complete `skipped`:
`upstream-failed` or `upstream-stopped` after a failed or stopped cause, and `disabled` below a
disabled cell, with `related` naming the cause and then the cell. Independent cells in later
segments still run. A failed transfer completes the reading execution `failed` with an error
whose `source` is `mori` and whose `kind` is `transfer`. An engine skips the readers of a
bridge that failed, so the composite completes each such reader `failed` with the bridge's
own message instead, such as the conversion an engine refused, with `related` naming the
definer. A composite run ends `failed` when any of its executions failed, and `cancelled`
after its fence.

### 3.3 Ids and translation

Public execution and item ids are minted by `@mori/core` as for any backend. The
coordinator's mirror, with maps for each child in one composite runtime, translates
child records:

| Child record                                                                                               | Composite record                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| execution of a projected cell in a child run                                                               | the planned public execution of that cell in the composite run                                                                                    |
| execution of a projected cell the plan left out, or a second one in the same child run                     | a new public execution in the same composite run, published with an added `Planned`, which retires the cell's previous one                        |
| execution of a bridge or export cell                                                                       | none. The coordinator keeps the bridge's staged revision and the export's capture                                                                 |
| variable revision `{e, u}`, `e` mirrored as `x`                                                            | `{x, u}`                                                                                                                                          |
| variable revision `{e0, u}` carried forward from an earlier execution `e0`                                 | `{x0, u}`, the translation of `e0`, through the new `VariableBound.revision`                                                                      |
| `depends_on` entry `{b, u}`, `b` a bridge execution                                                        | the composite revision whose blob `b` materialized                                                                                                |
| `depends_on` entry `null`                                                                                  | `null`                                                                                                                                            |
| a variable update, then the republished completion of the cell whose code made it, with its entry advanced | a public `VariableUpdated` at once, then `Advanced` for that cell's public execution, which advances its entry only from the revision just before |
| console, output, and input items, including late ones after completion                                     | items of the public execution, mapped by child id, so replacements replace                                                                        |
| `caused_by_id` and `related` cell ids                                                                      | their public counterparts, with bridge cells replaced by the foreign definer                                                                      |
| execution `started_at` and `completed_at`                                                                  | the public execution's, through `Started.at` and `Completed.at`, so an execution published late keeps the duration the child measured             |

A bridge runs in every child run whose cells read it, so each child run's bridge execution has
its own entry, and the map keeps the staged composite revision per bridge execution,
including bridges whose consumers were skipped.

Child ids are unique only within their child, so the coordinator keeps each child's maps of
executions, items, and variables apart, within one composite runtime. An entry leaves when
the child retires its record, when core forgets the public run, or with the composite
runtime, and the item mappings of an execution leave with it. A cell's own entries leave
when the cell leaves the document. Private cell, bridge, and export ids encode what they
stand for, a prefix and the hex of the public id or the name, so they need no table.

A child variable record names its binding's execution and revision. The coordinator brings
the public binding to the record before it publishes the completions that read it: a record
of another execution binds the name anew, and each update advances it one revision. Planning
a cell's next execution, or deleting the cell, retires the bindings of its previous one.

An evaluation a child adds on its own is published with `caused_by_id` translated to the
public execution of the child execution that caused it. A child execution that takes a
planned one and names a cause in the same composite run reports it through core's
`Event.Caused`, which sets the cause of an execution that has none and has not completed.
A child can name the cause on any frame of the execution, so the first frame that names one
sets it, before the completion is published.

A cell's own code can update a value after its execution completed, as a thread that calls
a `mo.state` setter does, and a child host then publishes the variable update and, after it,
the cell's completion again with its `depends_on` entry advanced. The coordinator publishes
each child update as a public `VariableUpdated` at once. When the child republishes a
completed execution with an entry advanced to the name's latest revision, the coordinator
reports `Event.Advanced` for the public execution, and `@mori/core` advances the entry only
from the revision just before, the protocol's rule for a republished completion, so a result
that had already missed another update stays outdated. Between the two records a client sees
the result outdated, as it does on marimo's own stream. The coordinator holds no update to
pair it with a later record, because the private marimo's stream can go idle between the
two. An update made while the updating cell runs, as a SQL cell that writes a table makes
one, is recorded by that cell's own completion. The maps from child items to public bindings, and from child
revisions to the public executions they originate in, are separate, because a retired
execution's revision can outlive its binding.

A child run lives as one attempt from its admission to its end
([3.6](#36-cancel-interrupt-stop-and-restart)). A planned public execution that the child
run ended without reporting completes `failed` with `kind: "indeterminate"` once its attempt
ends, unless its run was cancelled, and asks for a new, deliberate run.

### 3.4 Freshness across engines

After the demo's first full run, the composite stream holds, among others:

| Cell        | Engine | Execution | `depends_on`                                                                        |
| ----------- | ------ | --------- | ----------------------------------------------------------------------------------- |
| `ltv`       | link   | `ex-a1`   | `{}`                                                                                |
| `threshold` | sql    | `ex-a2`   | `{}`                                                                                |
| `segments`  | sql    | `ex-a3`   | `ltv: {ex-a1, 0}`, `threshold: {ex-a2, 0}`                                          |
| `plan`      | python | `ex-a4`   | `segments: {ex-a3, 0}`                                                              |
| `customers` | js     | `ex-a5`   | `plan: {ex-a4, 0}`, `growth: {ex-a0, 0}`, `churn: {ex-a0, 0}`, `months: {ex-a0, 0}` |

`ex-a0` is the execution of the `assumptions` link. Editing `threshold` from `500` to `550`
publishes the cell with a new fingerprint. `ex-a2` is outdated because it was edited, and
`ex-a3`, `ex-a4`, and `ex-a5` are outdated for the same reason through the executions that
bound what they read, as are `margin`, `trend`, and `summary`. Running `threshold` under
`autorun` replaces each of these executions, and the new ones are current.

Raising `growth` in `pricing.js` produces a new sample. The composite publishes `growth` at
`{ex-a0, 1}`, and `ex-a5` becomes outdated because a value it read was updated, followed by
`margin`, `trend`, and `summary`, which the composite then runs in a run with origin `runtime`.

Freshness crosses three boundaries, each by its own rule.

- **Between engines inside a composite notebook**, cross-engine edges are `depends_on`
  entries, and stable freshness covers them exactly as far as revisions describe values.
- **From a source into the composite**, a new sample arrives as an update. A source result
  that is outdated in its own notebook while still holding its value keeps the link's
  sample, so stable freshness calls the composite's dependents current. `mori.links`
  reports the source's own freshness per linked name, and mori clients show it beside the
  stable status.
- **From the composite to its sources**, nothing flows. A source's clients see the composite
  as an attachment.

### 3.5 Links as inputs

A linked name moves through these states, tracked per source generation, where a generation
is the source host instance and its runtime id:

| State          | Meaning                                                                                                                                                              | Public effect                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `held`         | the composite holds a committed sample of the source revision it names                                                                                               | the local variable holds that sample's revision                                               |
| `pending`      | the source removed the variable together with the execution that bound it, which a host does when it plans a new execution of that cell                              | none. The local variable keeps its sample                                                     |
| `unbound`      | the source removed the variable while its execution stays, as after a `del` in another cell, deleted the cell, or completed the replacement without binding the name | `VariableUnbound`. Dependents become outdated with the reason `replaced`                      |
| `disconnected` | the source stream is down or the grant no longer admits the read                                                                                                     | none. The status reports when the last sample was taken                                       |
| `ended`        | the source runtime ended                                                                                                                                             | none. The sample stays, and a link cell that runs fails until a source runtime binds the name |

A sample **commits** only while the link definition's fingerprint, the composite runtime,
the source generation, and the sampled revision all still match. A commit installs the blob,
then publishes the update, so a local revision always names a held sample. Samples are
sequenced per name, and a sample older than one already committed is discarded, so two
transfers completing in reverse order publish the newer one. A sample whose digest equals the
held one publishes no update and still records the new source revision as provenance.

A source removes the previous result's variable bindings before it publishes the queued
successor. Its display stays available through a rerun. A link keeps its held sample
pending while the source is evaluating. Once the source settles, a newly published
binding replaces the sample and a missing name becomes unbound.

A link cell's execution samples every name and binds all of them, or fails and binds none,
because its run already retired the previous execution's variables. Updates move one name at
a time. Under `autorun`, an update asks `@mori/core` for a runtime-origin run through
`Context.schedule`, which enters the same FIFO as client runs.

### 3.6 Cancel, interrupt, stop, and restart

The SQL and JavaScript hosts run in the composite's process, and the coordinator holds their
services. Each child operation is one direct call, made once, which answers with its result
or with the problem the child refused it with. So the coordinator learns what a child did
from the child's answers and records alone.

**One admission step.** Each child run is an **attempt**, admitted in one step under the
coordinator's lock. The step checks the run's fence and that the composite runtime is live,
stages the segment's handles, and calls `runtime.run` on the child, which answers with the
child run or refuses it. Cancelling, interrupting, and stopping take the same lock. So an
attempt was admitted before its run's fence, and its child run is known, or the fence came
first and nothing was admitted.

| From       | Event                                                                                                      | To         | Effect                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| admission  | the run's fence is set, or the composite runtime ended                                                     | none       | nothing is admitted, and the run's unfinished executions complete `cancelled` with it                                                        |
| admission  | the child refuses the run                                                                                  | none       | the segment's cells fail with the child's message                                                                                            |
| admission  | the child answers with its run                                                                             | `admitted` | the run waits for the attempt                                                                                                                |
| `admitted` | the child's record of that run's completion                                                                | `ended`    | the run goes on to its next step. A planned public execution the child run never reported fails `indeterminate` unless the run was cancelled |
| `admitted` | the shutdown of its composite runtime saw the child runtime end, or deleted a child whose stop was refused | `ended`    | the run cannot go on                                                                                                                         |

A run waits for its attempt before it goes on, runs reach the coordinator one at a time, and
a composite runtime starts no child runtime while an earlier runtime's shutdown is under way.
So an engine holds at most one attempt, and no generation runs beside another.

**Revocation.** A cancellation sets its run's fence and cancels the run's admitted child run
by its id, under the lock. An interrupt does the same for every run, and so does a stop, in
the step that marks the runtime stopping. A child's `runtime.cancel` has taken effect when it
returns: a child run still queued in the child completes `cancelled` without starting, and a
running one is interrupted. The coordinator then applies every record the children delivered
before it answers, so each start a child made before the cancellation is already published.
`@mori/core` answers `runtime.cancel` of a run its backend holds with the run as the stream
last published it once the backend's cancellation returned and its reports were applied,
which holds when the notebook released the run meanwhile. So a run the composite answers
`queued` never starts, and an interrupt, which names the child runs it found, never reaches a
run admitted after it.

**One notebook at a time.** `@mori/core` orders a notebook's dispatch, start, stop, restart,
interrupt, cancel, and input replies under a lock of that notebook, its control, and makes
no backend call under the host lock. A command decides under the host lock, makes its
backend call under control alone, and takes the host lock again to apply what the backend
reported and to form its answer. A run accepted while an interrupt waits is handed over
after it. A stop, an interrupt, and a cancellation answer with the record as the stream last
published it when the backend's call returned. A restart's replacement takes over as soon as
the old runtime has ended, and the stream publishes it `starting` then. Its `start` goes to
the backend under control, from a fiber of its own, and a command that takes control first
sends it before its own call. So the start waits for every call the old runtime's commands
still have out, no backend command of one runtime overlaps one of the next, and none reaches
a runtime before its start. Waiting for control or for the host lock can be interrupted.
Once a command holds the host lock, its decision, the lock's release, and its backend call
run to their end, and an owed start is claimed and sent the same way, so a decision the
stream shows always reaches the backend. `forget` goes out in release order from a fiber of
the notebook's own, and a released run leaves its list only as its `forget` goes out. A
backend may call its host about other notebooks during a command, and may wait for another
notebook's command, as the coordinator waits for its children's, as long as the notebooks
whose commands wait on each other form no cycle. Each composite notebook's coordinator has
its own lock too, so an engine call that stalls delays its own notebook and no other.

**The engine.** A notebook reaches its backend only through its engine, `internal/engine.ts`,
which builds each call's effect inside `Effect.suspend` and answers a throw, a defect, or a
failure as one fault. A command's fault ends its runtime `failed`, naming the operation, and
a replacement a restart reserved takes over. A notebook's teardown retires its engine and
waits for the calls in flight, whichever fiber made them, before the backend's resources go,
so a removal and the host's shutdown wait for a command the backend has taken. A
registration's claim of its id and a deletion's reservation of its notebook are each one
region with their release or commit, in which only the wait for the host lock and the
building of the notebook can be interrupted. A stream acquires its attachment outside the
host lock, which the attachment takes itself.

**Markdown.** The coordinator starts a Markdown cell itself, and reads the run's fence under
its lock, in the step that starts the cell. A cancellation that queued for the lock while
the run's eligibility step held it fences the run first, and the cell never starts.

**Engines.** Each embedded engine makes a cancellation the point after which nothing of the
run skips or starts. It registers a run when its notebook hands the run over, and decides
each cell, as cancelled, skipped, or started, in one synchronous step that reports the skip
or the start. A cancellation either comes first, and the cell neither skips nor starts, or
finds the decision reported. The cells a cancelled run leaves end `cancelled` with it.

**Records in order.** The coordinator follows each child through `Host.Interface.follow`,
which hands over every record of the child inside the log's append. The child keeps the
records in log order, and the coordinator applies them under its lock, so no record it
applies is older than one it already applied. An attempt ends on the record of its own child
run's completion, which a child publishes after the run's executions and items. A child
begins empty and without a runtime, so following it from its creation misses nothing. A
follower runs inside the append and only records the entry, within the child's budget of
[3.7](#37-records-and-faults). One that throws is detached, and the others still receive it.

**Deadlines.** An admitted attempt lasts as long as its child run. A cancellation reaches it
at once, and a stop ends its child runtime. The coordinator times only work that is still
outstanding: a child's analysis of a document it was given fails the analysis after 30
seconds.

**Stopping.** A stop marks the runtime stopping, fences every run, and cancels the admitted
child runs in one step under the lock, before it answers. A start checks that the runtime is
live and registers itself in one synchronous step, after its child opened, so a shutdown
either waits for the start or the start sees the runtime stopping and never begins. A
shutdown then stops each child runtime the composite runtime started and waits for it to
end. A child whose stop is refused is removed with its notebook, which ends its runs as
surely, and the next run opens a fresh child.

**Child notebooks.** A child's creation and the registration of its removal are one
acquisition, which interruption cannot split, so every notebook a host created leaves with
its scope. The removal asks the child's runtime to stop, then calls
`Host.Interface.removeNotebook` with `store`, which deletes what the store holds, such as a
JavaScript projection's file, and closes the notebook's scope, which ends a runtime that did
not stop. A deletion the store refuses is tried again in the background until it succeeds.
It is owed from the first attempt and acts only on the file the store recorded when it
created, read, or last wrote the notebook's file, so a notebook created at the path since
keeps its file, and so does a file another program put there. Once every child runtime has ended, the shutdown applies the children's last records,
ends every attempt, and closes the runtime's scope, and the composite runtime is published
`stopped` after that. A child fault ends the composite runtime `failed` at once, fences every
run, and runs the same shutdown.

**Stock marimo.** From slice 2 the Python engine is a stock `marimo edit` the composite owns,
reached over loopback HTTP, where an answer can be lost. Its control is a state machine over
**process generations**. A generation is one process, its port and token, and the child
notebooks in it.

| Generation | Meaning                                                                         |
| ---------- | ------------------------------------------------------------------------------- |
| `live`     | the process answers within its bounds, and its stream delivers records in order |
| `retiring` | the coordinator is ending the process                                           |
| `retired`  | the process has exited, so nothing it admitted can run                          |

| From       | Event                                                                                                                                                              | To                      | Effect                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `live`     | an answer is lost, a service error answers a request, a request outlasts its bound, the stream resets or breaks, or a record contradicts the coordinator's account | `retiring`              | the composite runtime ends `failed`, naming the Python engine, and every run is fenced                                     |
| `retiring` | the process exits after `SIGTERM`, or after `SIGKILL` once a grace period passed                                                                                   | `retired`               | every attempt of the generation ends, and unfinished public executions fail `indeterminate` unless their run was cancelled |
| `retired`  | a later composite runtime needs Python                                                                                                                             | a new `live` generation | a fresh process on a new port with a new token, and fresh child notebooks                                                  |

A marimo attempt is `sent` while its one submission is on the wire, `admitted` once marimo
answered with its run, and `ended` once that run completed or its generation retired. A
submission goes once and is never sent again, so no copy can outlive its attempt. A
cancellation, interrupt, or stop of a `sent` attempt waits under the lock for the answer,
within the request's bound, and then cancels the run it names, or retires the generation. So
a cancellation answers once the run is cancelled by id or its process has exited.

| Request                                                                                             | Composite                                                                                                                                                  | Children                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime.cancel` of a queued run                                                                    | completes `cancelled` without starting                                                                                                                     | none                                                                                                                                                                 |
| `runtime.cancel` of a dispatched run that has started nothing, such as one waiting for its analysis | sets the fence. Its planned executions complete `cancelled` with `started_at` null, and the run stays unstarted                                            | `runtime.cancel` of its admitted child run, if any, which completes without starting                                                                                 |
| `runtime.cancel` of a running run                                                                   | sets the fence. Planned executions that never started complete `cancelled` with `started_at` null. The run completes once its admitted child run has ended | `runtime.cancel` of the child run this composite run admitted. A transfer between child runs stops at the fence                                                      |
| `runtime.interrupt`                                                                                 | queued runs complete `cancelled`, every run's fence is set, and the runs settle with the outcomes children report                                          | `runtime.cancel` of each admitted child run, by id, and nothing when none is admitted                                                                                |
| `runtime.stop`                                                                                      | `stopping`, with the fences and cancellations in one step and pending inputs cancelled, then `ended` `stopped` once every child runtime has ended          | `runtime.cancel` of each admitted child run, then `runtime.stop` on every child runtime the composite runtime started, and deletion of a child whose stop is refused |
| `runtime.restart`                                                                                   | as stop, then a new runtime                                                                                                                                | stop, then a start in the first run that needs each engine                                                                                                           |

Outcomes are the ones children report. Acceptance of a cancel or interrupt marks nothing
cancelled on its own.

The fence also stops transfer publication: after it, no handle is staged and no bridge is
written. A capture that verifies after the fence is still installed, because it describes the
revision a producer execution already bound, not work of the cancelled run. Private
verification can fail a public execution only while it has not completed. A capture that
fails verification after its producer completed leaves that revision without a capture, and
the next consumer's plan runs the producer again.

### 3.7 Records and faults

The coordinator follows the embedded children through their hosts' logs
([3.6](#36-cancel-interrupt-stop-and-restart)). Delivery happens inside the log's append, so
a follower sees every record of its child in log order as the log appends it, and the
coordinator reads no snapshot after a child opens. The private marimo's stream crosses loopback HTTP, and
a reset or break of it retires the process generation.

A child holds the records its coordinator has not applied, which wait while the
coordinator's lock is held. It charges each record the bytes of its UTF-8 JSON plus 256
bytes, from when the host appends it until the coordinator has applied it, and holds at most
16 MiB, so a record larger than that is never held at all. Past the budget it drops what it
holds, keeps nothing more, fails its analysis waiters, and reports `Overflowed` when the
coordinator next drains it, since dropping a record could lose a start or a run's end
without a trace. An analysis child applies its records as they arrive, and past the budget
fails the analyses waiting on it, and the next analysis opens a fresh child. The follower
never waits, so the host's append never waits for the coordinator.

A child runtime that ended or was replaced without the coordinator asking is positive
evidence of lost state, and ends the composite runtime as [3.1](#31-the-composite-runtime)
describes. A child record that does not decode with the protocol's schemas breaks the
protocol, and ends the composite runtime with the engine named.

| Fault                                                            | Composite behavior                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A child runtime ends or is replaced without the composite asking | the composite runtime ends `failed` with a message naming the engine, and its shutdown stops the other children. Before the end is reported, each unfinished run fails with that message, each execution that started fails `indeterminate`, and the queued ones are cancelled |
| A child cancels work the composite never asked it to cancel      | the child's runtime is ending, so the run faults the composite runtime as above once its attempt ends                                                                                                                                                                          |
| A child refuses a stop                                           | the child notebook is removed with its stored file, which ends its runs, and the next run opens a fresh one                                                                                                                                                                    |
| A stop interrupts a child while it opens                         | the child notebook is removed with its stored file once its creation finishes                                                                                                                                                                                                  |
| The disk refuses a child's file deletion                         | the child leaves the catalog at once, and its file goes when a later attempt succeeds. A file another notebook or another program put at the path since stays                                                                                                                  |
| A child's records outgrow its budget                             | the composite runtime ends `failed` naming the engine, and the next run removes the child and opens a fresh one                                                                                                                                                                |
| The private marimo exits, stalls, or loses an answer             | its generation is retired, the composite runtime ends `failed`, and the next runtime that needs Python spawns a fresh process                                                                                                                                                  |
| A child is slow                                                  | the composite run stays `running`, and cancel and interrupt reach the child                                                                                                                                                                                                    |
| A source host exits                                              | its links go `disconnected`, samples stay, dependents keep their freshness                                                                                                                                                                                                     |
| A source host restarts                                           | links resolve again by path and report `replaced` when the document differs. A new sample commits as usual                                                                                                                                                                     |
| A staged blob is missing or damaged when a bridge runs           | the spool drops it, the reading execution fails with `kind: "transfer"`, and the next reader's plan runs the producer again                                                                                                                                                    |
| A value exceeds a limit                                          | the producer refuses it, and the reading execution fails with `kind: "transfer"` naming the size and limit                                                                                                                                                                     |

Public attachments survive composite runtime replacement. A follower of an embedded child is
no client, so it holds no attachment. The private marimo's stream opens an attachment on
every connection, as the spec requires of every stream opening.

### 3.8 Cycles

Within a composite notebook, a cycle in the merged graph gives `cycle-dependencies` on every
cell in it, and those cells fail without running.

Links can only form a cycle when a composite links another composite. Three mechanisms keep
composite sources safe.

- **Ancestry.** Each sample in `mori.links` publishes its `ancestry`, the bindings its
  revision derives from, and its `depth`, the number of links it crossed. An ancestor is a
  variable and the cell that bound it, identified by the composite host's instance, the
  notebook id, the cell id, and the name, with the resolved path as a label. A source that
  publishes no instance, such as a SQL, JavaScript, or stock marimo host, gets a null
  instance. The reader computes both from what executions read: the execution that bound
  the sampled revision, the revisions it recorded in `depends_on`, theirs in turn, and, for a
  revision a source's link cell bound, the ancestry and depth the source published with that
  sample. The reader commits only once every execution on that path has completed and the
  source has published each linked sample on it.
- **A check at every commit.** A sample whose ancestry includes the reader's link binding of
  the same name, or a cell that reads that name, directly or through other cells, would feed
  the reader its own output.
  The commit refuses it: a link cell's execution fails with an error of `kind: "link-cycle"`,
  an update publishes nothing, and the link reports status `cyclic` with a `message` naming
  the cell, while the previous sample stays held.
- **A propagation bound.** A sample deeper than the host's `linkDepth`, 8 by default, is
  refused the same way, which stops a chain of distinct updates that a stale ancestry could
  not catch.

Ancestry follows revisions, and a link cell's names are separate bindings, so two notebooks
that import independent values from each other stay legal, even when one link cell imports
several of them. A source `a` defining `x` and `y`, a middle notebook importing both and
computing `z = x + 10`, and `y = back * 2` in `a` reading `z` back form the chain
`x → z → back → y`, which commits. Two composites that link each other publish
`mori.links` only when it changes, since each wakes on the other's records.

### 3.9 Consistency

The composite guarantees:

- Every value that crosses engines is an immutable blob, captured by an export cell in the
  producer's child run or committed as a link sample, and identified by its digest.
- A bridge materializes a fresh copy of its blob in every child run that reads it.
- `depends_on` records the composite revisions each execution read, so freshness derived
  from the composite stream is exact as far as each engine's revisions describe its values.
- A local link revision always names a held sample, published before any execution reads it.
- Child work settles before the public records that mirror it.

The composite does not guarantee:

- Freshness for mutation without a new binding. A cell that appends to a list another cell
  bound changes the value without a revision in marimo and in `@mori/js`, and an export that
  runs after such a cell captures the mutated value. Every engine leaves this mutation outside
  its own freshness, and the composite inherits that boundary.
- A consistent cut across sources, or delivery of every intermediate source revision.
- That a source result is current. `mori.links` reports it.
- Atomicity across engines. A run that fails in its third segment keeps the results of the
  first two.

### 3.10 Input

`@mori/core` hands an answer to the backend first and publishes the input `answered` once
the backend has arranged its delivery. While the delivery is under way, core holds the
backend's reports in its inbox. It then publishes `answered` and applies what it held, so
the stream shows the answer ahead of everything the reply sets off, such as the completion
of the execution it resumed, which would otherwise cancel the input first. A delivery that fails ends
the input's run `failed`, naming the reply, which cancels the execution that asked, and
cancels the run's work in the backend. The reply stays accepted, and a retry with its key
answers as it did. A backend that throws while it builds the delivery, dies, or fails ends
the run the same way, and so does a cancellation of the run's work that faults in turn.

Stock marimo serves `input()` to a run only when its request carries a `Marimo-Session-Id`
naming the session behind the notebook's runtime (`allow_input` in
`marimo/_server/host/notebook_api.py`). A runtime the host starts through `runtime.start` runs
in the session `host-<runtime id>` (`marimo/_server/host/backend.py`). The marimo adapter owns
this rule: it submits child runs with that session for the child runtime it started, and
nothing else in mori knows about sessions.

- At engine start, the adapter runs a private probe cell that calls `input()`, answers it,
  and requires an `answered` input and a succeeded run. A failed probe makes the Python
  engine `unavailable` with the probe's error.
- Each public input maps to (child host instance, child notebook, child runtime, child
  execution, child input). Its `seq`, prompt, and password flag are copied, and its id is
  minted.
- `input.reply` forwards the value to the child once, under a key of its own, and
  `@mori/core` publishes `answered` after the child accepted. `Backend.replyInput` gains an
  error channel for that, so a child `409` or `404` answers the public request.
- Answers pass through without being stored or logged. A reply whose answer was lost is an
  ambiguity like any other, and retires the generation
  ([3.6](#36-cancel-interrupt-stop-and-restart)), so an answer the child accepted is never
  reported as cancelled.
- Cancellation cancels pending public inputs before their executions complete, after the
  child reports.

### 3.11 Rejected alternatives

**Forwarding `runtime.execute` to the Python child.** marimo's scratch context would describe
the child projection, and its `run_cell` would nest executions the composite cannot attribute
to public cells. A composite scratch needs its own inspection, edit, and run surface over
public objects, and stays an open question.

**Reaching the embedded engines through their web handlers.** A request through the stock
client could lose its answer, or reach the child after a cancellation, so the coordinator
kept a ledger of keys, retried, asked the child's ledger what a key admitted, and retired a
child that did not answer in time. Each of those steps reconstructed what an in-process call
answers definitely.

**Rebuilding a child's view from a fresh snapshot after a `reset`.** A snapshot taken before
an admission can arrive after it, so reconciling one inferred the end of runs it never saw.
The embedded children are followed inside their hosts' logs, which never reset, and a reset
of the private marimo's stream retires its generation.

**A deadline on admitted work.** A child run takes as long as its cells do, and a deadline
that fires on identified work fails a runtime whose work succeeded.

**Treating every source `variable.removed` as an unbind.** A source cell that runs again
removes its previous variable bindings before the replacement binds (`_retire_execution` in
`marimo/_core/executions.py`).

**Waiting for segments inside `runCells`.** `@mori/core` calls `runCells` under the notebook
lock, so cancellation could not reach the run it needs to stop.

**`Event.Scheduled` for link reactions.** It puts the run straight into `inFlight`
(`Notebook.ts:689`) ahead of client runs already queued.

## 4. The data plane

### 4.1 Export and bridge cells

An **export cell** is a private cell that reads exactly one name and produces one output, a
**receipt**: `application/json` media whose JSON is

```json
{
  "mori": "receipt",
  "version": 1,
  "name": "threshold",
  "encoding": "json",
  "file": "3f9c….part",
  "bytes": 3,
  "sha256": "9f3c…"
}
```

It defines no names. The coordinator places it in the same child run as the producer, after
it, so no run of another client can intervene, and the export captures the value the
producing engine holds when the export cell runs. `sha256` is the digest of the bytes the
producer wrote, computed as it wrote them, so the receipt attests the bytes themselves and
not only their shape and length: the bytes of `500` and of `501` have the same length and
different digests.

Import and export cells are **cell forms** each engine parses, not code calling a helper. An
engine's analyzer recognizes a cell whose whole code is one of its forms, and its runtime
executes it. So a user binding named `mori` never intercepts a form, and a cell that merely
mentions `mori` is ordinary code. A host that was given no spool fails a form with an error
diagnostic whose `kind` is `spool-unavailable`, so a stray form on a standalone host fails
plainly instead of reaching another composite's values.

| Engine   | Export form                                                                             | Import form, staged                                       | Import form, unstaged                                    |
| -------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------- |
| `sql`    | `mori.export(threshold)`                                                                | `threshold = mori.load("sha256-9f3c….json")`              | `threshold = mori.load(null)`                            |
| `js`     | `mori.export(threshold);`                                                               | `const threshold = await mori.load("sha256-9f3c….json");` | `const threshold = await mori.load(null);`               |
| `python` | generated standard-library code, ending in an object whose `_mime_` returns the receipt | generated code that opens the staged blob                 | `raise RuntimeError(...)` followed by `threshold = None` |

An unstaged import fails with "mori has not transferred `threshold` to `js`" if it ever runs.
Analysis projections hold only unstaged imports, which define their names and never run.

**Embedded engines.** `@mori/sql` and `@mori/js` take a `spool` option, the interface
`@mori/core/Transfer` defines, with three members. `limit` is the most bytes one value may
take. `capture(notebookId, name, json)` reserves the bytes in the spool's budget, writes them
to a new `incoming/<32 hex>.part` with an exclusive, no-follow create, hashes them as it
writes, and returns the receipt media the export cell shows. `load(notebookId, handle)`
returns a staged blob's JSON, and admits only handles the coordinator staged for that
notebook's current attempt.

- **JavaScript.** The runtime resolves an import's handle on the host side with `load`, and
  sends the worker a `load` message with the JSON text. The worker decodes a fresh value and
  binds it, so every child run that reads a bridge starts from the staged bytes. An export
  sends the worker an `export` message naming the binding and the limit. The worker
  serializes the value bound to that name in one turn with the bounded writer of
  [4.2](#42-encodings-and-the-json-contract), which stops at the limit, and answers with
  the text or the refusal. The runtime hands the text to `capture`. The name comes from the
  form, so two names that hold the same value export separately.
- **SQL.** An import decodes a JSON scalar and binds it as a parameter whose SQL literal keeps
  its type: an integer as `INTEGER` or `BIGINT`, other numbers as `DOUBLE`, strings, booleans,
  and `NULL`. An export reads the parameter's typed value under the session's lock with a
  scalar read independent of the preview driver, converts it under the JSON contract, and
  captures it. A relation is untransferable until slice 4, when it is materialized once into
  an immutable temporary table and streamed as Arrow through a typed export path independent
  of the preview driver and its 100-row `PREVIEW_LIMIT`.

The Python export cell for `plan` (slice 2), with the generator's literals in place:

```python
import hashlib as _hashlib
import json as _json
import os as _os
import secrets as _secrets


class _Receipt:
    def __init__(self, receipt):
        self._receipt = receipt

    def _mime_(self):
        return ("application/json", _json.dumps(self._receipt))


def _room(incoming):
    try:
        with _os.fdopen(_os.open(_os.path.join(incoming, "room.json"), _os.O_RDONLY | _os.O_NOFOLLOW), "rb") as held:
            return _json.loads(held.read())
    except (OSError, ValueError):
        return {"bytes": 0, "budget": None}


def _export(value, name, incoming, limit):
    room = _room(incoming)
    file = _secrets.token_hex(16) + ".part"
    flags = _os.O_WRONLY | _os.O_CREAT | _os.O_EXCL | _os.O_NOFOLLOW
    digest = _hashlib.sha256()
    written = 0
    encoder = _json.JSONEncoder(allow_nan=False, separators=(",", ":"))
    try:
        with _os.fdopen(_os.open(_os.path.join(incoming, file), flags, 0o600), "wb") as out:
            for chunk in encoder.iterencode(_mori_json(value, name)):
                data = chunk.encode()
                if written + len(data) > limit:
                    raise ValueError(f"{name} is over the {limit}-byte transfer limit")
                if written + len(data) > room["bytes"]:
                    raise ValueError(f"The spool's {room['budget']}-byte budget has room for {room['bytes']} more bytes, and {name} takes more")
                digest.update(data)
                out.write(data)
                written += len(data)
    finally:
        if written > 0:
            with _os.fdopen(_os.open(_os.path.join(incoming, "room.json"), _os.O_WRONLY | _os.O_TRUNC | _os.O_NOFOLLOW), "w") as held:
                held.write(_json.dumps({**room, "bytes": room["bytes"] - written}))
    return _Receipt({"mori": "receipt", "version": 1, "name": name, "encoding": "json", "file": file, "bytes": written, "sha256": digest.hexdigest()})


_export(plan, "plan", "/Users/me/.local/state/mori/compose/i-7f2c/spool/incoming/x-6e31", 16777216)
```

The generator emits `_mori_json`, the checker of [4.2](#42-encodings-and-the-json-contract),
in the same cell, which this excerpt leaves out. The writer streams chunks, so it stops at the
limit, or at the end of the room the spool reserved for the attempt
([4.3](#43-the-spool)), without building the whole value first. What it wrote leaves the room
whether it finished or not, and a write that stops leaves a partial file the coordinator
removes when the attempt settles. Names that start with `_` stay private to
the cell in marimo, so the export cell defines nothing. Its code is constant per name, so a
generation reuses it unchanged.

**Verification.** The coordinator parses a receipt only from the output of an export execution
it mapped in a live attempt, never from a media type alone, since ordinary cells can show the
same JSON. It requires the receipt's `name` to be that export's name and `file` to be one
generated basename, `^[0-9a-f]{32}\.part$`, inside its own instance's `incoming/`. It opens the
file with `O_NOFOLLOW`, requires a regular file the current user owns whose size equals
`bytes`, hashes the opened file and requires the digest to equal `sha256`, decodes it as
complete JSON under the contract, or from slice 4 as a complete Arrow IPC stream, and
installs it by digest. Adoption consumes the temporary file, so each receipt is adopted once,
and the coordinator offers each export execution's receipt to the spool once. A receipt that
fails any check fails the transfer.

A **bridge cell** defines one foreign name from a **blob handle**, `sha256-<digest>.<encoding>`.
Embedded engines resolve handles through the spool's `load`, which admits only handles staged
for that projection's attempt, then opens the blob without following links, verifies the
opened file, and hashes it against the handle's digest, as `@mori/core`'s `Files` does for notebook files.

The coordinator generates code from safe literals only: handles and names are serialized as
JSON string literals, which are valid string literals in Python, JavaScript, and the SQL
host's cell syntax, and names are checked against each engine's identifier grammar first.
A foreign name that is not an identifier in the consuming engine is `untransferable` on the
consumer.

A bridge runs in every child run whose cells read it, so every segment starts from the
staged bytes. Within one child run, the consumers of a bridged value share one materialized
object, as any cells of that engine share a value.

### 4.2 Encodings and the JSON contract

Slices 1 to 3 transfer JSON. Slice 4 adds Arrow IPC streams for tables.

A JSON value crosses only inside this subset:

| Value                           | Rule                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| objects                         | string keys only. A Python dict with another key type is refused. In JavaScript only plain objects cross, whose prototype is `Object.prototype` or null, so a `Map`, a `Date`, or a class instance is refused with the conversion that fixes it, and an enumerable symbol key is refused, since JSON would drop its field |
| arrays                          | JSON arrays. A Python tuple is refused, so a value keeps its type in both directions. A JavaScript array with holes is refused                                                                                                                                                                                            |
| integers                        | within ±(2⁵³ − 1), checked exactly before any conversion to a JavaScript number. Larger integers are refused in JSON, including a JavaScript `bigint` or a SQL `BIGINT` beyond the range, and cross as Arrow `int64` from slice 4                                                                                         |
| floating point                  | finite. NaN and infinities are refused                                                                                                                                                                                                                                                                                    |
| strings, booleans, null         | as JSON                                                                                                                                                                                                                                                                                                                   |
| `undefined`, functions, symbols | refused, since JSON would drop them or turn them into `null`                                                                                                                                                                                                                                                              |
| nesting                         | at most 64 levels, so a cycle is refused at its 65th level with the path that reaches it                                                                                                                                                                                                                                  |

A refusal names the value's path and the change that makes it transferable. The contract
lives in `@mori/core/Transfer` as a bounded writer and a checking reader. The writer
enumerates an object's own keys once and reads each key's descriptor and value only when it
reaches that key, escapes strings in slices against the room left, and builds a path only
for a refusal. So an oversized value is refused after the limit's worth of output plus one
key enumeration per object reached, and nothing past the refusal is read. A proxy's traps
run as code of the exporting cell, under its run's cancel and interrupt like any cell code. The JavaScript
worker serializes live values with the writer, the SQL runtime converts typed scalars with
it, and the coordinator decodes captured bytes with the reader, so producers and the
coordinator agree on one implementation. Slice 2's generated Python checker follows the same
table.

From slice 4, tables cross as Arrow, and the consumer's table mode decides what they become.
`records`, the only mode until a mode setting earns its place in the fingerprint, gives
Python a `list[dict]` and JavaScript an array of plain objects. Records conversion follows
the versioned policy `records-v1`:

| Arrow type                                                       | Records value                                                                                                    |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| integers within ±(2⁵³ − 1)                                       | number                                                                                                           |
| larger integers, decimals                                        | refused, naming the column and a cast such as `::DOUBLE` or `::VARCHAR`                                          |
| floating point                                                   | number, with NaN and infinities refused                                                                          |
| boolean, utf8                                                    | boolean, string                                                                                                  |
| date                                                             | `"YYYY-MM-DD"`                                                                                                   |
| timestamp                                                        | RFC 3339 with microseconds in UTC, such as `"2024-03-01T12:00:00.000000Z"`. Zone-less timestamps are read as UTC |
| list, struct                                                     | array, object                                                                                                    |
| duplicate column names, intervals, unions, maps, extension types | refused                                                                                                          |
| dictionary columns                                               | the decoded values                                                                                               |
| nulls, including nested nulls                                    | null                                                                                                             |
| zero rows                                                        | `[]`, which carries no schema                                                                                    |

A converted blob is a separate artifact keyed by the producer blob's digest and the policy
version, so a policy change never serves an old conversion.

### 4.3 The spool

```text
<state>/mori/compose/<instance>/        0700, owner.json names the owning process
  spool/incoming/                       exclusive temporary files from export cells
  spool/sha256/9f/9f3c….json            0600, immutable
  engines/js/  engines/python/          projection roots
  state/                                the private marimo's XDG_STATE_HOME
```

- Each composite host process owns one instance directory under a fresh id. Only its owner
  writes, pins, and removes there. A starting host removes instance directories whose
  `owner.json` names a process that has exited, checked by process id and start time as
  discovery records are.
- Pins hold blobs that a bridge stages, a link holds, a reader streams, or a conversion uses.
  The blob captured for a composite revision stays pinned while the execution that bound the
  revision is retained, and is released when core forgets that execution's run, so a
  revision never needs a second capture that could differ. A handle staged for an attempt is
  pinned until the attempt settles. A blob leaves the spool when its last pin is released,
  so the spool holds only blobs that something can still read.
- The budget, 2 GiB by default, counts every resident byte: installed blobs, temporary files
  in `incoming/`, and reservations of captures still writing. A capture reserves its bytes
  before it writes, and a capture that does not fit fails its transfer with the budget in
  the message. An embedded engine's capture reserves the bytes it is about to write. The
  private marimo writes its own files, so staging an attempt of its child reserves room for
  the attempt's exports, each up to the transfer limit or what the budget has left, and
  records it as `{"bytes": room, "budget": budget}` in `room.json` in the child's incoming
  directory. Each export reads the room, stops at its end, and leaves what it did not write
  for the next. Adoption moves a capture's bytes out of the room and refuses a file larger
  than the room left, and settling the attempt frees the rest, so an attempt that exports
  holds up to 16 MiB of the budget per export until it settles.
- Captures, loads, adoptions, stagings, releases, and settlements take turns. A segment that
  stages no handle and exports nothing takes no turn, so a run that transfers nothing never
  waits for another notebook's spool work. An adoption pins its blob for its owner before
  its turn ends, so no release can remove a blob that an
  adoption is verifying or has just answered. A turn runs to its end once it holds the
  turn, whatever interrupts its caller: a capture's file is created, written, closed, and
  charged, an adoption's file is installed and indexed, and a deletion finishes, before any
  other turn begins.
- A file whose deletion fails stays charged against the budget, and every later turn
  deletes it again before its own work, reading what is left to delete once it holds the
  turn, so the budget counts every byte on disk and no turn deletes a file a turn before
  it installed again.
- Limits apply at the producer: 16 MiB per JSON value, and from slice 4, 256 MiB per Arrow
  value and a budget for converted output. Producers write through bounded writers, so a
  value over the limit stops the writer instead of being built first. Concurrent transfers
  are bounded per notebook.
- A blob whose file is missing, or whose bytes no longer match its digest, leaves the spool
  when a bridge loads it, pins and all, and the captures that name it leave with it, so the
  next reader's plan runs the producer again. Adoption that finds an installed copy of the
  same digest verifies it and replaces a damaged one.
- A temporary file belongs to the attempt whose export wrote it. When the attempt settles,
  the coordinator removes every temporary file of that attempt it did not adopt, including
  partial files of exports that stopped mid-write, so an aborted export leaves no blob.
- The spool requires a filesystem the composite and each engine share. The embedded engines
  share the composite's process, and the private marimo runs on the same machine as the same
  user. Each adapter writes and reads a probe blob when it starts, and fails to start when it
  cannot.
- A permission check on the instance directory and the opened files guards against other
  users. Code that runs as the same OS user stays inside the same trust domain.

### 4.4 Sampling sources

From slice 3, link cells read sources. A source on a mori host is read with `mori.value.read`
under the grant's permission. The response's `Mori-Capture` header says how the bytes were
taken ([5.2](#52-the-values-feature)), and a link records it with the digest, the capture time,
and the source revision.

A source on stock marimo has no value endpoint. A grant that includes `runtime.execute`
enables the **sampler**, which submits generated export code as a scratch run on the source.
marimo starts runs one at a time in acceptance order, and publishes a run's bindings before
the run completes, so the revision the sampler reads from the source stream when its scratch
execution starts is the revision its code sees. The sampler requires the same revision when
the scratch run completes, and otherwise discards the sample. A scratch run copies the
notebook's globals and shares their objects (`runtime.py:2412`), so the sample includes any
mutation earlier code made without a new binding. The source's clients see the scratch run,
with the composite's request key, in their run queue. The sampler is for trusted sources, and
needs the shared filesystem of [4.3](#43-the-spool).

### 4.5 Rejected alternatives

**Before-and-after revision checks around a deferred read.** Scratch mutation emits no
variable record in stock marimo, a queued rebind can change the value before the read runs,
`@mori/js` checked revisions on the host while the worker holds the value, and `@mori/sql`
binds views whose volatile expressions evaluate again on every read.

**One store shared by every composite process.** Each process would hold pins the others
cannot see, and either could evict the other's staged blobs or clear its temporary files.

**Values inside protocol records or custom events.** The first changes the stable schema and
puts every value in every snapshot. The second is lost when replay history expires.

**Parquet as the table encoding.** It has no incremental stream, and JavaScript would need a
WebAssembly decoder.

## 5. Protocol surface

### 5.1 What stays stable

A composite notebook is served through the stable protocol as any notebook is. mori serves
marimo's two experimental features, `analysis` and `notebook.emit`. Slices 1 and 2 add
nothing else to the protocol: export receipts are ordinary outputs of private executions on
private notebooks.

Later slices add two features of mori's own.

| Feature     | Adds                                                                                        | Offered by                               | From    |
| ----------- | ------------------------------------------------------------------------------------------- | ---------------------------------------- | ------- |
| `values`    | the notebook endpoint `mori.value.read`, the problems `stale-revision` and `not-acceptable` | `@mori/sql`, `@mori/js`, `@mori/compose` | slice 3 |
| `composite` | the objects `mori.composite`, `mori.links`, and `mori.segment`                              | `@mori/compose`                          | slice 5 |

mori names its additions inside its own namespace, extending the rule the spec gives for
custom event types: operations `mori.<object>.<action>`, object kinds `mori.<object>`,
problem types `urn:mori:problem:<kind>`, and custom events `mori.<area>.<event>`, as the
auditor's `mori.audit.completed` already is. Errors and diagnostics keep the protocol's open
`kind` and set `source: "mori"`.

### 5.2 The `values` feature

`packages/@mori-protocol/src/features/values.ts`, from which `makeHostContract` derives the
path, the query parameters, and both success media types:

```ts
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, HttpApiSchema, OpenApi } from "effect/http-api";
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { ExecutionId, NotebookId, Variable } from "@marimo-team/host-protocol/Schemas";

export const Encoding = Schema.Literals(["arrow", "json"]).annotate({
  identifier: "ValueEncoding",
});

export const mediaTypes = {
  arrow: "application/vnd.apache.arrow.stream",
  json: "application/json",
} as const;

export class StaleRevisionProblem extends HttpApiError.Problem<StaleRevisionProblem>()(
  "StaleRevisionProblem",
  { type: "urn:mori:problem:stale-revision", status: 412, title: "Stale revision" },
  {
    variable: Schema.NullOr(Variable).annotateKey({
      description: "The variable bound to the name now, or null when no variable is.",
    }),
  },
  { description: "The name does not hold the requested revision." },
) {}

export class NotAcceptableProblem extends HttpApiError.Problem<NotAcceptableProblem>()(
  "NotAcceptableProblem",
  { type: "urn:mori:problem:not-acceptable", status: 406, title: "Not acceptable" },
  {
    encodings: Schema.Array(Encoding).annotateKey({
      description:
        "The encodings the host can produce for this value. Empty when none.",
    }),
  },
  {
    description:
      "The host cannot encode the value in a media type the request accepts.",
  },
) {}

export const ReadValue = HttpApiEndpoint.get(
  "readValue",
  "/notebooks/:notebook_id/value",
  {
    params: Schema.Struct({ notebookId: NotebookId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id" }),
    ),
    query: Schema.Struct({
      name: Schema.String,
      executionId: ExecutionId,
      update: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }).pipe(
      Schema.encodeKeys({
        name: "name",
        executionId: "execution_id",
        update: "update",
      }),
    ),
    headers: Schema.Struct({ accept: Schema.optionalKey(Schema.String) }),
    success: [
      HttpApiSchema.StreamUint8Array({
        contentType: [mediaTypes.arrow, mediaTypes.json],
      }).pipe(HttpApiSchema.status(200)),
    ],
    error: [
      ...Problems.Common.members,
      Problems.UnsupportedOperationProblem,
      Problems.NoRuntimeProblem,
      StaleRevisionProblem,
      NotAcceptableProblem,
    ],
  },
)
  .annotate(OpenApi.Identifier, "mori.value.read")
  .annotate(OpenApi.Summary, "Read a variable's value at a revision");

export default defineFeature({ notebook: { endpoints: [ReadValue] } });
```

Behavior, in the spec's terms:

- The host checks that it offers `mori.value.read` (`501` otherwise) and that the notebook
  permits it for this client (`403` otherwise) before it looks up the name, builds a problem
  that carries state, or serves held bytes.
- The response carries `Mori-Capture`. `snapshot` means the host serves an immutable capture
  of that revision taken at a defined evaluation point, such as an export or a committed link
  sample. `sample` means the host captured the value now, while the name held the revision,
  and the bytes are what a cell of that notebook would read at that moment. `Mori-Digest`
  and `Mori-Captured-At` identify the bytes.
- A host that holds no snapshot and whose name holds another revision answers
  `412 stale-revision` with the current variable record, or null when the name is unbound.
- A notebook without a live runtime and without a snapshot answers `no-runtime`.
- `Accept` selects the media type. The host answers with the value's own encoding when it is
  acceptable, including through wildcards and weights, and `406 not-acceptable` otherwise.
- Responses carry `Cache-Control: no-store`. Readers cache by digest within the grant that
  admitted the read.
- `@mori/sql` takes a sample under the session lock with the export path of
  [4.1](#41-export-and-bridge-cells). `@mori/js` checks the binding's revision in the worker
  and serializes in the same turn. `@mori/compose` serves its held blobs as snapshots.

`@mori/core` answers the route with a raw `HttpServerResponse.stream` whose content type is
the encoding the backend chose, as its `events` route answers with `text/event-stream`.

### 5.3 The `composite` feature

The [feature spec](../../packages/@mori-protocol/extensions/composite/spec.md) defines each
object's identity, lifetime, and reset behavior, with a stream example its tests decode.

`mori.composite` is one record per composite notebook on the catalog and notebook streams,
replaced in full and present in snapshots while it describes the current document. Its state
is bounded by the document: one entry per engine. A launcher reads it from the catalog
stream.

```ts
export const Composite = Schema.Struct({
  notebook_id: NotebookId,
  /** The document revision whose engine markers the entries describe. */
  document_etag: Etag,
  engines: Schema.Record(Schema.String, EngineState),
}).annotate({ identifier: "MoriComposite" });
```

`EngineState` carries `status` (`idle`, `starting`, `ready`, `unavailable`, `ended`), `version`,
and `message`.

`mori.links` is one record per composite notebook on its notebook stream alone, since its
samples, resolved paths, and ancestry describe sources that only the notebook's readers may
see. Its state is bounded by the document and the retained samples: one entry per link cell.

```ts
export const Links = Schema.Struct({
  notebook_id: NotebookId,
  document_etag: Etag,
  /** The composite host's instance, minted when it starts, which names its cells in ancestry. */
  host: Schema.String,
  links: Schema.Record(Schema.String, Link),
}).annotate({ identifier: "MoriLinks" });
```

`Link` carries the locator, the name of the grant it reads under, the resolved notebook (`id`,
`name`, `path`) or null, a status (`resolving`, `resolved`, `unresolved`, `ambiguous`,
`replaced`, `disconnected`, `cyclic`) with a `message` that says why it is not resolved, and per
local name its source name, state from [3.5](#35-links-as-inputs), source freshness
(`current`, `outdated`, `unbound`, `unknown`), and the samples retained executions still read.
Each sample carries its local revision, source revision, digest, capture mode, capture time,
and the `ancestry` and `depth` from [3.8](#38-cycles) of the revision it read. A composite
source's freshness is `outdated` when a linked revision on the sampled revision's path is
outdated, so staleness travels down a chain of composites.

`mori.segment` is run-scoped and removable, so a reconnecting client can rebuild a run's
lanes and transfers:

```ts
export const Segment = Schema.Struct({
  id: Schema.String,
  run_id: RunId,
  engine: Schema.String,
  execution_ids: Schema.Array(ExecutionId),
  state: Schema.Literals(["queued", "running", "completed"]),
  started_at: Schema.NullOr(Timestamp),
  completed_at: Schema.NullOr(Timestamp),
  inputs: Schema.Array(Transfer),
}).annotate({ identifier: "MoriSegment" });
```

A segment is one step of the run's plan: an engine segment, a link segment, a Markdown
segment, or `blocked` for cells that cannot run. The coordinator publishes every segment
`queued` with its planned executions once the run plans, then `running` and `completed` with
their times, adds the execution of any cell the child evaluated on its own, and completes
every segment a fenced run never reached. The child run that evaluated an engine segment
stays inside the coordinator, which cancels it by that id. `Transfer` names the foreign name, the composite revision the bytes
hold, the digest, encoding, byte count, `capture_ms` from the producer's export or the link's
read, and `materialize_ms` from the segment's bridge. `@mori/core` holds a run's segments
through `Event.Segment` while it holds the run, routes them with the run, so `run_id` filters
and snapshots carry them, and publishes `mori.segment.removed` when it releases the run.

The singleton shape follows from the state model, one bounded record per notebook that
changes as a unit. It also fits `@marimo-team/client`, which delivers an extension kind only
when the caller names it in `kinds` and never adds its `.removed` event
(`packages/client/src/transport/stream.ts:94`). A mori client reading `mori.segment` uses a
client that handles its removals.

### 5.4 Composing and shipping the contract

The vendored package exports the contract builder, marimo's features, and `defineFeature`
from its experimental entrypoint (#12074). Hosts compose them:

```ts
// packages/@mori-protocol/src/Contract.ts
import { features, makeHostContract } from "@marimo-team/host-protocol/experimental";
import composite from "./extensions/composite.ts";
import values from "./features/values.ts";

export const { Api: HostApi, events } = makeHostContract([
  ...features,
  values,
  composite,
]);
export const basePath = "/api/marimo/v1";
export const Api = HostApi.prefix(basePath);
```

- **Hosts** build their routes from `Api`. Routing metadata, which object kinds each stream
  carries and which are removable, derives from the exported `/Objects` list plus each
  feature's `objects`, since `events` exposes only the derived unions and `ObjectKind`.
- **Clients** decode with open unions. `makeHostContract` decodes SSE frames into the closed
  union of known events (`sseEvents` in `internal/http.ts`), so a client builds its own
  `HttpApi` from `Host.group` and `Notebook.group` with an `UnknownEvent` member that admits
  names outside the contract, as moku's `internal/api.ts` does. Unknown names advance the
  cursor, and malformed known records stop the stream.
- **OpenAPI** prints with the reference policy and prefix marimo's script uses, and a test
  compares mori's stable document with marimo's under those settings. Other-language
  bindings are generated only when a consumer exists to run them against.

### 5.5 Clients that do not know the features

| Client                                  | What it sees in a composite notebook                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `@marimo-team/client` and scripts on it | cells whose first line is a marker, analysis with `parents` across engines, runs, executions, variables, and freshness across engines |
| moku                                    | the same, with its graph explainer drawing cross-engine edges                                                                         |
| marimo's conformance suite              | a host that runs Python cells and offers no scratch, as the profile in [9.1](#91-conformance-profiles) records                        |
| mori web                                | from slice 5, engine lanes, link states, transfers, and previews                                                                      |

## 6. Packages and modules

### 6.1 Packages

| Package                   | Role                                                                                                                                        | From    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `@mori/compose` (new)     | the composite host                                                                                                                          | slice 1 |
| `@mori/core`              | the host engine. Takes over `DocumentFile` from `@mori/sql`, and adds `Transfer`, the spool interface and JSON contract every engine shares | slice 1 |
| `@mori/sql`, `@mori/js`   | export and import cell forms, a spool option, lazy scheduling                                                                               | slice 1 |
| `@mori/protocol` (new)    | the composed contract, mori features and problems, routing metadata                                                                         | slice 3 |
| `@mori/clients`           | sessions, freshness, graph, auditor, and from slice 3 the client every mori client uses                                                     | slice 3 |
| `@mori/view`, `@mori/web` | engine badges from the cell grammar in slice 1, composite state and previews from slice 5                                                   | slice 1 |
| `@mori/gateway`           | Arrow passthrough for previews                                                                                                              | slice 5 |
| `@mori/cli`               | `mori serve compose`, the demo                                                                                                              | slice 1 |

### 6.2 `@mori/compose`

```ts
import * as Http from "@mori/core/Http";
import { ComposeHost, Engines } from "@mori/compose";

const host = ComposeHost.layer({
  root: "mori-examples/compose",
  engines: [Engines.sql(), Engines.js()],
  onCellChange: "autorun",
});

const app = Http.toWebHandler(host, { token });
```

| Module           | Owns                                                                                                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ComposeHost.ts` | `layer(options)`: the project for `root`, signature discovery, document files through `FileStore`, notebook registration, the instance directory, engine hosts in the layer's scope |
| `Coordinator.ts` | the `Backend`: the runtime lifecycle and, from slice 2, `prepare`, run-owned orchestration, the public record, fences, admission and revocation under one lock, shutdown            |
| `Mirror.ts`      | one composite runtime's translation of its children's executions, revisions, outputs, inputs, and bindings into public ones                                                         |
| `Run.ts`         | a composite run as the coordinator works on it: public executions, segments, and admitted attempts                                                                                  |
| `Plan.ts`        | plans for `autorun` and `lazy` over the merged graph, currency, the capture and fresh-bridge rules, segments, skips across engines                                                  |
| `Projection.ts`  | one engine's analysis and execution projections: private ids, generations with bridge and export cells, atomic writes against the document the child holds                          |
| `Child.ts`       | one embedded child notebook: direct calls on its host, its records in log order through the host's follower within a byte budget, and waits for its analyses                        |
| `Analysis.ts`    | the coordinator-owned analyses by document etag, the two-phase merge with per-engine reuse, composite diagnostics, cycles                                                           |
| `Grammar.ts`     | the cell grammar: markers, kinds, bodies, and ranges                                                                                                                                |
| `Engines.ts`     | the `Engine` interface, the `Connection` a launch answers with, which holds the engine host's service, and the `sql`, `js`, and from slice 2 `marimo` engines                       |
| `Marimo.ts`      | spawning the private `marimo edit`, its project configuration, its process generations, the session-aware run and input adapter, the stdin probe (slice 2)                          |
| `Spool.ts`       | the instance spool, receipts, handles, staging, pins, budgets, eviction, and the engine-facing `Transfer.Spool`                                                                     |
| `Codec.ts`       | Arrow and `records-v1` (slice 4). The JSON contract lives in `@mori/core/Transfer`                                                                                                  |
| `Python.ts`      | generated Python for bridge and export cells (slice 2)                                                                                                                              |
| `Links.ts`       | grants, locators, sampling, link states, commits (slice 3)                                                                                                                          |
| `Format.ts`      | the composite document signature over `@mori/core`'s `DocumentFile`                                                                                                                 |
| `Examples.ts`    | `writeExamples(directory)`: the current slice's demo document, written into a directory it creates                                                                                  |

The coordinator calls the embedded engines' host services directly. From slice 2
`Marimo.ts` reaches the private marimo with `@marimo-team/client` over loopback, and from
slice 3 with `@mori/clients/Client`.

### 6.3 `@mori/core`

| Change                                                                                                                                                                                                                  | Slice |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `DocumentFile`: the length-prefixed document encoding with a per-format signature, taken over from `@mori/sql`'s scratch documents                                                                                      | 1     |
| `Transfer`: the `Spool` interface a host hands its import and export cells, and the JSON contract as a bounded writer and a checking reader                                                                             | 1     |
| `Host.Interface.follow(notebookId, deliver)`: the in-process form of a notebook stream, which hands every later record of the notebook to `deliver` inside the log's append                                             | 1     |
| a null `key` on every `Host.Interface` mutation, which runs the mutation once without a receipt                                                                                                                         | 1     |
| `Notebook.Interface.cancel`, `stop`, and `interrupt` answer with the record as the stream last published it once the backend's call returned, and `Backend.Context.report` records a report at once                     | 1     |
| a lock per notebook for dispatch, start, stop, restart, interrupt, cancel, and input replies, and no backend call, `forget` included, under the host lock                                                               | 1     |
| a restart's replacement is published once the old runtime ended, and its `start` goes out under the notebook's control ahead of any later command                                                                       | 1     |
| `Host.Interface.removeNotebook(id, { requestId, store })`, whose `store` deletes what the project's store holds and tries a refused deletion again until it succeeds, and which removes only the catalog entry it found | 1     |
| `Host.ProjectOptions.delete` called again for a notebook the catalog dropped, removing only what the notebook held while it was listed                                                                                  | 1     |
| `runtimeId` on `Event.Scheduled`, so a run an ended runtime scheduled is dropped                                                                                                                                        | 1     |
| a command's decision, its backend call, and an owed start run to their end once the host lock is held, and a reply whose delivery fails ends its input's run                                                            | 1     |
| `at` on `Event.Started` and `Event.Completed`, the time the engine gave                                                                                                                                                 | 1     |
| `StreamLog.Log.follow` detaches a follower that throws                                                                                                                                                                  | 1     |
| `internal/engine.ts`, the one holder of a notebook's backend, which suspends every call, answers every throw, defect, and failure as a `Fault`, counts the calls in flight, and has teardown wait for them              | 1     |
| `Files`, the file operations every store makes, with `Ledger`, which records the file each handout of a path holds and binds each deletion to it                                                                        | 1     |
| `FileStore`, a host's notebook files through its format: the text each file last had, moves, the ledger, one change at a time, and save conflicts                                                                       | 1     |
| store handlers called inside their effects, and each reservation of a registration or a deletion one region with its release                                                                                            | 1     |
| `StreamLog.open` acquires a stream's attachment outside the lock                                                                                                                                                        | 1     |
| `testing/EngineContract`, the contract an engine's tests run against its backend                                                                                                                                        | 1     |
| `Backend.prepare(decisions)`, returning a scoped preparation that `start(runtimeId, prepared)` adopts, called outside the lock before the runtime is published                                                          | 2     |
| `Backend.replyInput` with an error channel for a delivery the engine refuses                                                                                                                                            | 2     |
| `Event.VariableBound` with `revision`, for a value carried forward                                                                                                                                                      | 2     |
| `runtimeId` on `VariableUpdated` and `VariableUnbound`, so a late report for an ended runtime is dropped                                                                                                                | 2     |
| `runtime.stop` during a preparation cancels it: its starts answer `conflict`, `prepare` is interrupted and its scope closed, and the next preparation waits for that release                                            | 2     |
| the backend's reports wait in the inbox while an input's answer is delivered, so `answered` precedes what the answer led to                                                                                             | 2     |
| `Event.Advanced`, which advances a completed execution's entry past an update its own code made, only from the revision just before                                                                                     | 2     |
| `Context.schedule({ cellIds, origin })` in place of `Event.Scheduled`, queuing runtime-origin runs in the FIFO                                                                                                          | 3     |
| the contract from `@mori/protocol`, with routing and kind validation derived from object definitions                                                                                                                    | 3     |
| operation guards for every route that names an operation, whatever its method                                                                                                                                           | 3     |
| `Backend.value`, `Host.Interface.value`, and the `readValue` route                                                                                                                                                      | 3     |
| `Event.Composite` for `mori.composite`, `Event.Links` for `mori.links`, and `Event.Segment` for run-scoped `mori.segment` records                                                                                       | 5     |

### 6.4 `@mori/sql` and `@mori/js`

| Change          | `@mori/sql`                                                                                                                                                                        | `@mori/js`                                                                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Export cells    | the `export` cell form, parameters read with a typed scalar read under the session lock, and from slice 4 relations materialized once and streamed as Arrow by a typed export path | the `mori.export(name);` cell form, serialized in the worker by the bounded writer after an `export` message                               |
| Bridges         | the `import` cell form, `name = mori.load(handle)`, bound as a typed parameter, and from slice 4 a temporary table                                                                 | the `const name = await mori.load(handle);` cell form, decoded in the worker after a `load` message                                        |
| Spool           | a `spool` option of type `Transfer.Spool`: `capture`, `load`, and `limit`, supplied by the coordinator. Without one, forms fail `spool-unavailable`                                | the same                                                                                                                                   |
| Scheduling      | an `onCellChange: "lazy"` option                                                                                                                                                   | `onCellChange: "lazy"`, which exists                                                                                                       |
| Cancellation    | each cell decided as cancelled, skipped, or started in one synchronous step that reports the skip or the start                                                                     | a run registered when its notebook hands it over, and the same decision                                                                    |
| Value reads     | `Backend.value` with samples under the session lock (slice 3)                                                                                                                      | `Backend.value` with the revision checked in the worker (slice 3)                                                                          |
| Engine contract | `EngineContract` against SQLite, whose change samples belong to the runtime generation they were taken in                                                                          | `EngineContract` against the worker runtime, whose stop clears the namespace once the run's permit is free and before it reports `Stopped` |

### 6.5 `@mori/clients` and `@mori/view`

From slice 3, `@mori/clients/Client` is the one client of mori: an Effect `HttpApiClient` over
an `HttpApi` built from `Host.group` and `Notebook.group` with open unions, plus mori's
endpoints. Its streams resume from the cursor, deliver `reset` with the fresh snapshot,
discard interrupted snapshots, and reconnect after silence. `Session`, `Freshness`, `Graph`,
`AsciiGraph`, `AuditorAgent`, `SqlDisplay`, `@mori/view`, the CLI, and the coordinator move
onto it in the same change.

`@mori/view`'s `Snapshot.Cell` gains `engine` from the cell grammar in slice 1, and
`parameters` and `withParameter` work on the body and keep the marker, so a composite
parameter cell gets the same nudges as any other. From slice 3 it gains `body`, keeps
diagnostics structured with their `source` and `kind`, and from slice 5 gains `link` and the
run's segments. `featured` offers a parameter only on a notebook that permits
`notebook.edit` and a cell whose code is present, and ranks candidates by how many cells
they reach.

### 6.6 `@mori/gateway`

From slice 5 the gateway passes `application/vnd.apache.arrow.stream` through, with the
`X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox` headers it sets on
every proxied answer.

### 6.7 `@mori/web`

In slices 1 and 2, mori web shows a composite notebook as it shows any notebook, with markers
in the code and cross-engine edges from `parents`. Slice 1 adds one thing a client can
recover from the code alone: each marked cell in the Notebook view carries its engine's logo,
and the launcher lists composite hosts under their own engine. Slice 3 adds the same badges
in the Graph and Flow views, and structured diagnostics. From slice 5:

| View      | Change                                                                                                                        |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Runs      | one lane per engine from `mori.segment`, transfers with their sizes and durations, the run's origin                           |
| Graph     | link cells as source nodes labeled by notebook, transfer edges                                                                |
| Variables | `Variable.preview` at once, and a full value on request through `mori.value.read`, cancellable and separately authorized      |
| Notebook  | a link cell's state, the failing stage of a failed transfer, whether a previous sample is still held, and the recovery action |
| Header    | each engine's state from `mori.composite`                                                                                     |

### 6.8 `@mori/cli`

- `mori serve compose <dir>` serves a composite root. `--on-cell-change <autorun|lazy>` sets
  the setting, `--python <checkout>` enables the Python engine from slice 2, and
  `--grant <host>` adds a source grant from slice 3.
- `mori demo` serves the composite host beside the example hosts, with the demo document of
  the current slice written under `<dir>/compose`. From
  slice 3 it grants the composite the SQL and JavaScript hosts it starts, and runs
  `ecommerce_analytics.duckdb` and `pricing.js` once before printing the launch link, so the
  variables the demo links are bound.
- `mori inspect` prints each composite cell's engine marker beside its label in the graph.
- `Marimo.serve` moves into `@mori/compose`'s `Marimo.ts`, which spawns both the demo's Python
  host and the composite's private engine.

## 7. Breaking changes

Each change replaces its contract directly, and the slice that introduces it updates every
call site, test, doc, and example it lists in the same pass.

| Contract                                                                                                                    | Replacement                                                                                                                                                                                              | Call sites                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Slice |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `@mori/sql`'s scratch encoder `internal/scratch.ts`                                                                         | `@mori/core/DocumentFile` with a signature per format                                                                                                                                                    | `@mori-sql/src/internal/scratch.ts`, `Workspace.ts`, `@mori-sql/tests`                                                                                                                                                                                                                                                                                                                                                                                        | 1     |
| `@mori/sql` cell kinds `parameter`, `markdown`, `sql`                                                                       | the same plus `export` and `import`                                                                                                                                                                      | `@mori-sql/src/{SqlCell,SqlAnalysis}.ts`, `internal/{runtime,session}.ts`, tests. `@mori-clients/src/SqlDisplay.ts` stays on the user-facing `mo.sql` grammar, since the forms exist only in private projections                                                                                                                                                                                                                                              | 1     |
| `@mori/js` cells, which are all user code                                                                                   | user code plus the `mori.load` and `mori.export` cell forms, and worker messages `load` and `export`                                                                                                     | `@mori-js/src/internal/{worker,runtime,messages,engine}.ts`, `Analysis.ts`, `README.md`                                                                                                                                                                                                                                                                                                                                                                       | 1     |
| `createSqlHost` and `JsHost.layer` options                                                                                  | the same plus `spool`, and for SQL `onCellChange`                                                                                                                                                        | `@mori-sql/src/{Workspace,index}.ts`, `@mori-js/src/JsHost.ts`, `@mori-sql/README.md`, `@mori-js/README.md`                                                                                                                                                                                                                                                                                                                                                   | 1     |
| the `engines` map with `sql` and `js`, `Examples.Layout` with `sql`, `js`, `python`                                         | the same plus `compose`                                                                                                                                                                                  | `@mori-cli/src/{main,Examples}.ts`, `@mori-cli/README.md`, `@mori-cli/tests/Main.integration.test.ts`                                                                                                                                                                                                                                                                                                                                                         | 1     |
| `Snapshot.Cell` without an engine, `parameters` over the whole code                                                         | `Snapshot.Cell.engine`, marker-aware `parameters` and `withParameter`                                                                                                                                    | `@mori-view/src/Snapshot.ts`, `@mori-web/src/views/notebook/NotebookView.ts`, `@mori-view/tests/Snapshot.test.ts`                                                                                                                                                                                                                                                                                                                                             | 1     |
| `@mori/view`'s `Snapshot.marker`                                                                                            | `@mori/clients/Graph.engine`, which `Snapshot` and `AsciiGraph` share                                                                                                                                    | `@mori-clients/src/{Graph,AsciiGraph}.ts`, `@mori-view/src/Snapshot.ts`, `@mori-view/tests/Snapshot.test.ts`, `@mori-web/tests/notebooks.ts`                                                                                                                                                                                                                                                                                                                  | 1     |
| `Backend.Event` with a cause only at planning                                                                               | `Event.Caused`, which sets an unfinished execution's `caused_by_id` once a backend learns it                                                                                                             | `@mori-core/src/{Backend,Notebook}.ts`, `internal/executions.ts`, `@mori-core/tests/Notebook.test.ts`, `@mori-compose/src/Coordinator.ts`                                                                                                                                                                                                                                                                                                                     | 1     |
| `Host.Interface` mutations that require a key                                                                               | the same with `key: string \| null`, where a null key runs the mutation once without a receipt                                                                                                           | `@mori-core/src/Host.ts`, `@mori-core/tests/Notebook.test.ts`, `@mori-compose/src/Child.ts`                                                                                                                                                                                                                                                                                                                                                                   | 1     |
| `StreamLog.Log` and `Host.Interface` with streams alone                                                                     | `Log.follow(deliver)` and `Host.Interface.follow(notebookId, deliver)`, which deliver inside the log's append                                                                                            | `@mori-core/src/{StreamLog,Host}.ts`, `@mori-core/tests/Notebook.test.ts`, `@mori-compose/src/Child.ts`                                                                                                                                                                                                                                                                                                                                                       | 1     |
| `Notebook.Interface.cancel` answering the run as it was, and `Backend.Context.report` through a queue                       | `cancel` answering a run the backend holds with the backend's reports applied, and `report` recording at once                                                                                            | `@mori-core/src/{Backend,Notebook}.ts`, `@mori-core/tests/Notebook.test.ts`                                                                                                                                                                                                                                                                                                                                                                                   | 1     |
| `stop` answering `stopping`, and `stop`, `interrupt`, and `cancel` answering the record as it stood before the backend call | each answering with the record as the stream last published it once the call returned                                                                                                                    | `@mori-core/src/Notebook.ts`, `@mori-core/tests/{Notebook,Control}.test.ts`                                                                                                                                                                                                                                                                                                                                                                                   | 1     |
| `Engines.Connection` with a URL, a token, a `fetch`, and the host's ledger                                                  | `Engines.Connection` with the engine host's service and the create body                                                                                                                                  | `@mori-compose/src/{Engines,Child,Projection,Analysis,Coordinator}.ts`, `@mori-compose/tests/{faults,Admission.test,Faults.test,Runs.test}.ts`                                                                                                                                                                                                                                                                                                                | 1     |
| the JavaScript runtime activating a run when its work begins                                                                | a run active from its handover, and in both engines one synchronous decision per cell that checks for a cancellation and reports the skip or the start                                                   | `@mori-js/src/internal/runtime.ts`, `@mori-sql/src/internal/runtime.ts`, `@mori-js/tests/Interrupt.integration.test.ts`, `@mori-sql/tests/Engine.integration.test.ts`                                                                                                                                                                                                                                                                                         | 1     |
| `Host.Interface.removeNotebook(id, requestId)`                                                                              | `removeNotebook(id, { requestId, store })`, whose `store` deletes what the project's store holds and tries a refused deletion again, which every store binds to the file it recorded                     | `@mori-core/src/Host.ts`, `@mori-core/tests/Notebook.test.ts`, `@mori-compose/src/Child.ts`, and the stores below                                                                                                                                                                                                                                                                                                                                             | 1     |
| `@mori-js`'s `internal/files.ts`, and the composite and SQL stores' own file helpers                                        | `@mori/core/Files` and its `Ledger`, which every store uses                                                                                                                                              | `@mori-core/src/Files.ts`, `@mori-js/src/JsHost.ts`, `@mori-sql/src/{Workspace,internal/scratch,internal/sidecar}.ts`, `@mori-compose/src/ComposeHost.ts`, `@mori-core/tests/Files.test.ts`, and `Deletion.integration.test.ts` in `@mori-js`, `@mori-sql`, and `@mori-compose`                                                                                                                                                                               | 1     |
| a notebook calling its backend's methods directly                                                                           | every call through `internal/engine.ts`, which answers faults and drains at teardown                                                                                                                     | `@mori-core/src/{Notebook,internal/engine}.ts`, `@mori-core/tests/Engine.test.ts`                                                                                                                                                                                                                                                                                                                                                                             | 1     |
| `Event.Scheduled` with a run id and origin                                                                                  | the same plus `runtimeId`, the runtime that scheduled it                                                                                                                                                 | `@mori-core/src/{Backend,Notebook}.ts`, `@mori-core/tests/{Notebook,Control}.test.ts`                                                                                                                                                                                                                                                                                                                                                                         | 1     |
| `Event.Started` and `Event.Completed` stamped when the notebook applies them                                                | both with an optional `at`, the time the engine gave                                                                                                                                                     | `@mori-core/src/{Backend,Notebook}.ts`, `@mori-core/tests/Notebook.test.ts`, `@mori-compose/src/Coordinator.ts`                                                                                                                                                                                                                                                                                                                                               | 1     |
| notebook commands that hold the host lock across their backend call, and `forget` called under it                           | a lock per notebook that dispatch, start, stop, restart, interrupt, cancel, and input replies hold across their backend calls, none under the host lock, and `forget` from a fiber of the notebook's own | `@mori-core/src/{Backend,Notebook}.ts`, `@mori-core/tests/{Notebook,Control}.test.ts`, `@mori-compose/src/Coordinator.ts`, `@mori-compose/tests/Coordinator.test.ts`                                                                                                                                                                                                                                                                                          | 1     |
| `engineOf` knowing `sql`, `js`, and `python`                                                                                | the same plus `compose`, with its own launcher column                                                                                                                                                    | `@mori-design/src/index.ts`, `@mori-web/src/pages/LauncherPage.ts`                                                                                                                                                                                                                                                                                                                                                                                            | 1     |
| `Backend.start(runtimeId, decisions)`                                                                                       | `Backend.prepare(decisions)` and `Backend.start(runtimeId, prepared)`                                                                                                                                    | `@mori-core/src/{Backend,Notebook,Host}.ts`, `@mori-core/tests/MockBackend.ts`, `@mori-sql/src/internal/runtime.ts`, `@mori-js/src/internal/runtime.ts`, `@mori-core/README.md`                                                                                                                                                                                                                                                                               | 2     |
| `Backend.replyInput` without failures                                                                                       | `replyInput` with `ConflictProblem` and `NotFoundProblem`                                                                                                                                                | `@mori-core/src/{Backend,Notebook}.ts`, `MockBackend.ts`, both engine runtimes                                                                                                                                                                                                                                                                                                                                                                                | 2     |
| `Event.VariableBound` without a revision, name-only reports without a runtime                                               | `VariableBound` with `revision`, `VariableUpdated` and `VariableUnbound` with `runtimeId`                                                                                                                | `@mori-core/src/{Backend,Notebook}.ts`, `internal/executions.ts`, `MockBackend.ts`, `@mori-sql/src/internal/runtime.ts`, `@mori-js/src/internal/runtime.ts`                                                                                                                                                                                                                                                                                                   | 2     |
| `@mori-cli/src/Marimo.ts`                                                                                                   | `@mori/compose`'s `Marimo.ts`                                                                                                                                                                            | `@mori-cli/src/{main,Marimo}.ts`                                                                                                                                                                                                                                                                                                                                                                                                                              | 2     |
| `@mori/core/Protocol`                                                                                                       | `@mori/protocol`                                                                                                                                                                                         | `@mori-core/src`: `Backend.ts`, `Discovery.ts`, `Document.ts`, `Host.ts`, `Http.ts`, `Idempotency.ts`, `Ids.ts`, `Notebook.ts`, `StreamLog.ts`, `index.ts`, `internal/executions.ts`. `@mori-sql/src`: `Render.ts`, `SqlAnalysis.ts`, `Workspace.ts`, `internal/{runtime,scratch,session,sidecar}.ts`. `@mori-js/src`: `Analysis.ts`, `Examples.ts`, `Format.ts`, `JsHost.ts`, `internal/runtime.ts`. `@mori-cli/src/Serve.ts`. Tests of every listed package | 3     |
| `Host.operations`, a fixed list of marimo's 15 operations                                                                   | operations from the contract, with each host listing what it offers                                                                                                                                      | `@mori-core/src/Host.ts`, `@mori-js/src/JsHost.ts`, `@mori-sql/src/{Workspace,index}.ts`, `@mori-core/README.md`                                                                                                                                                                                                                                                                                                                                              | 3     |
| `StreamLog`'s fixed `catalogKinds` and `hostKinds`, `Host`'s `kindNames`                                                    | routing and validation from object definitions                                                                                                                                                           | `@mori-core/src/{StreamLog,Host}.ts`                                                                                                                                                                                                                                                                                                                                                                                                                          | 3     |
| the guard that checks operations for methods other than GET                                                                 | a guard for every route that names an operation                                                                                                                                                          | `@mori-core/src/Http.ts`, `@mori-core/tests/Http.integration.test.ts`                                                                                                                                                                                                                                                                                                                                                                                         | 3     |
| `Event.Scheduled`                                                                                                           | `Context.schedule`                                                                                                                                                                                       | `@mori-core/src/{Backend,Notebook}.ts`, `@mori-core/tests/Notebook.test.ts`                                                                                                                                                                                                                                                                                                                                                                                   | 3     |
| every mori client on `@marimo-team/client`                                                                                  | `@mori/clients/Client`                                                                                                                                                                                   | `@mori-clients/src`: `AsciiGraph.ts`, `AuditorAgent.ts`, `Freshness.ts`, `Graph.ts`, `Session.ts`, `SqlDisplay.ts`. `@mori-view/src`: `Gateway.ts`, `Notebook.ts`, `Host.ts`, `Snapshot.ts`. `@mori-cli/src`: `Commands.ts`, `Connect.ts`, `Terminal.ts`. `@mori-compose/src/Marimo.ts`. Tests: `@mori-clients/tests/*`, `@mori-view/tests/*`, `@mori-cli/tests/{Main,Serve}.test.ts`                                                                         | 3     |
| `Snapshot.Cell` without a body, `featured` ranked by literal shape, diagnostics as strings                                  | `body`, structured diagnostics, `featured` gated by edit permission and ranked by reach, engine badges in the Graph and Flow views                                                                       | `@mori-view/src/Snapshot.ts`, `@mori-web/src/views/*`, `@mori-web/src/components/Status.ts`, `@mori-view/tests/Snapshot.test.ts`                                                                                                                                                                                                                                                                                                                              | 3     |
| `Backend` without feature records, `Snapshot` without composite state, the gateway's passthrough of JSON, problem, and SSE  | `Event.Composite`, `Event.Links`, `Snapshot.Cell.link` and segments, Arrow passthrough                                                                                                                   | `@mori-core/src/{Backend,Notebook}.ts`, `@mori-view/src/Snapshot.ts`, `@mori-web/src/views/{notebook,graph,runs,variables}`, `@mori-web/src/pages/h/n/WorkspacePage.ts`, `@mori-gateway/src/Gateway.ts`, `@mori-gateway/README.md`, tests                                                                                                                                                                                                                     | 5     |
| docs describing two mori hosts                                                                                              | docs for the composite host and, from slice 3, the mori features                                                                                                                                         | `README.md`, `AGENTS.md` (Host protocol section), the README of every package in this table                                                                                                                                                                                                                                                                                                                                                                   | each  |

`@marimo-team/client` remains a dependency for `discoverHosts` from `@marimo-team/client/node`
in the gateway and the CLI, and a test dependency of every host, `@mori/compose` included,
whose stock-client tests prove that marimo's own client reads mori hosts.

## 8. The demo

Each slice ships a demo document that `mori demo` serves.

| Slice | Document                                                               | What it shows                                                                           |
| ----- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1     | `tier.mori`: a Markdown note, `threshold` in SQL, `tier` in JavaScript | a stock client sees `tier` outdated after `threshold` changes and current after the run |
| 2     | `tier.mori` with a Python cell between them                            | the same chain through three engines, and a Python cell that asks for `input()`         |
| 4     | `revenue.mori`                                                         | the pipeline of this section, over the example databases and notebooks                  |
| 6     | `outlook.mori`                                                         | a composite that links another composite and samples a stock marimo notebook            |

`revenue.mori` holds these cells, shown here as code per cell:

```text
ltv          %%link ../sql/ecommerce_analytics.duckdb
             ltv = analytics.customer_ltv_segments

assumptions  %%link ../js/pricing.js
             growth = growth
             churn = churn
             months = months

threshold    %%sql
             threshold = 500

segments     %%sql
             segments = mo.sql(
                 f"""
                 SELECT
                   lifetime_revenue > {threshold} AS high,
                   count(*) AS customers,
                   avg(lifetime_revenue)::DOUBLE AS mean_ltv
                 FROM ltv
                 GROUP BY high
                 ORDER BY high
                 """
             )

plan         %%python
             _high = next(row for row in segments if row["high"])
             plan = {
                 "startingCustomers": _high["customers"],
                 "price": round(_high["mean_ltv"] / 24, 2),
             }
             plan

costs        %%js
             const costPerCustomer = 11;
             const fixedCosts = 3_000;

customers    %%js
             const customers = Array.from({ length: months }, (_, month) =>
               Math.round(plan.startingCustomers * (1 + growth - churn) ** month),
             );

margin       %%js
             const margin = customers.map((count, index) => {
               const mrr = count * plan.price;
               const spend = fixedCosts + count * costPerCustomer;

               return { month: index + 1, customers: count, mrr, costs: spend, profit: mrr - spend };
             });

trend        %%js
             chart.line(margin, {
               x: "month",
               y: ["mrr", "costs"],
               labels: { mrr: "Recurring revenue", costs: "Costs" },
               title: "High-value customers, monthly",
             })

summary      %%js
             const _profitable = margin.find((row) => row.profit > 0);

             md`Customers above **$${threshold}** of lifetime revenue start the forecast at
             ${plan.startingCustomers} customers paying $${plan.price} a month. ${
               _profitable
                 ? "The segment is profitable from month **" + _profitable.month + "**."
                 : "The segment does not turn a profit within the forecast."
             }`
```

`ltv` reads the view `analytics.customer_ltv_segments` that `writeExamples` creates in
`packages/@mori-sql/src/internal/examples/store.ts`. `assumptions` reads three parameters of `pricing.js` from
`packages/@mori-js/src/Examples.ts`. `segments` runs in DuckDB, `plan` in marimo, and the
forecast cells in a JavaScript worker, adapted from `pricing.js`. Every value that crosses an
engine fits the JSON contract: `segments` casts its average to `DOUBLE`, and `count(*)` stays
within the safe integer range. The outputs come from the fixture data and are checked when the
demo is implemented.

**What the user does.**

1. Run `MARIMO_CHECKOUT=~/src/marimo bun apps/@mori-cli/src/main.ts demo`. The output lists the
   `sql`, `js`, `python`, and `compose` hosts and the launch link.
2. Open the link and the `revenue` composite with the panes `notebook,graph,runs`. Each cell
   carries its engine's badge.
3. Press **+** on `threshold`, the parameter the workspace offers. The cell becomes
   `threshold = 550`.

**The aha.** For 650 milliseconds, `segments`, `plan`, `customers`, `margin`, `trend`, and
`summary` turn outdated in every pane, across three engines, because one SQL literal changed.
Then the run starts, and from slice 5 the Runs view draws it in three lanes from its
`mori.segment` records: SQL evaluates `threshold` and `segments` and exports both, marimo
evaluates `plan`, and the worker evaluates the forecast. Before slice 5 the Runs view shows
the same run as one list of executions. Opening Freshness during the outdated window explains
`trend` as one chain: it reads `margin`, which reads `customers`, which reads `plan` from
`plan` (python), which reads `segments` from `segments` (sql), which reads `threshold`, whose
code changed.

**Second act.** Open `pricing.js` on the JavaScript host. Its attachment chips include
`composite revenue`. Press **+** on `growth`. `pricing.js` reruns, the `assumptions` link goes
`pending` and back to `held` with a new sample, and the composite runs `customers`, `margin`,
`trend`, and `summary` in a run with origin `runtime`.

**Third act**, from slice 6, in `outlook.mori`, which links `revenue.mori` on the same host and
samples `queueing.py`, which `mori demo` runs on the marimo host and grants with
`runtime.execute`:

```text
note         %%md  …
forecast     %%link ./revenue.mori
             customers = customers
             margin = margin
queue        %%link python:../python/queueing.py
             checkout = summary
outlook      %%js
             const _last = margin.at(-1);
             md`In month ${_last.month} the forecast serves **${customers.at(-1)}** …
             the p95 checkout wait is **${checkout["p95 wait"].toFixed(1)} min**.`
```

After `revenue.mori` runs, running `outlook.mori` reads the forecast two links from its sources
and reports "In month 24 the forecast serves 713 high-value customers for $24919 of monthly
revenue. At current staffing, the p95 checkout wait is 34.1 min." Raising `servers` in
`queueing.py` reruns marimo's simulation, the sampler exports the new `summary` through a
visible scratch run, and `outlook` runs again. Editing `growth` in `pricing.js` without running
it marks `assumptions` outdated in `revenue.mori` and `forecast` outdated in `outlook.mori`.

## 9. Testing and conformance

### 9.1 Conformance profiles

Each slice runs marimo's live suite, stable and experimental, from an empty rooted workspace
that also holds one existing composite document, requires every operation the slice
advertises, and publishes the pass, fail, and skip counts with their reasons:

```sh
uv run --locked --project protocols/host/conformance pytest \
  -c protocols/host/conformance/pyproject.toml \
  protocols/host/conformance protocols/host/experimental \
  --record <state>/marimo/hosts-v1/<id>.json --slow \
  --require-operation runtime.run --require-operation runtime.interrupt \
  --require-operation runtime.cancel --require-operation input.reply
```

`--require-operation` checks only that the host lists an operation, so each profile also
asserts the project's and the disposable notebook's operation sets, and the record gives
every failure and skip its reason. The table states what each test exercises and what each
slice provides:

| Test                                                                                                                                                                                        | Requires                                                    | Slice 1                                                                                                                                                                              | Slice 2 on              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| `test_required_operations`, `test_security_*`, `test_unknown_route`, `test_catalog_snapshot`, `test_stream_*`, `test_notebook_document`                                                     | catalog, auth, streams                                      | runs                                                                                                                                                                                 | runs                    |
| `test_create_duplicate_replay_and_missing_key`, `test_edit_atomicity_and_conflicts`, `test_concurrent_edits`, `test_save`                                                                   | `notebook.create`, edits, saves at the fixture's `.py` path | runs                                                                                                                                                                                 | runs                    |
| `test_runtime_lifecycle`                                                                                                                                                                    | start, stop, restart on an empty document                   | runs, with no child to start                                                                                                                                                         | runs                    |
| `test_run_cells`                                                                                                                                                                            | a Python cell `x = 1`                                       | fails at its success assertion: the fixture creates `conformance-<hex>.py`, permits every operation it needs, and reaches the run, whose cell is `engine-unavailable` without Python | runs                    |
| `test_no_runtime`, `test_run`, `test_interrupt_and_cancel_have_different_queue_scope`, `test_cancel_queued_run_leaves_other_runs_untouched`, `test_idle_interrupt_does_not_arm_future_work` | `runtime.execute`                                           | skipped                                                                                                                                                                              | skipped                 |
| `test_emit_*`                                                                                                                                                                               | `notebook.emit`                                             | runs                                                                                                                                                                                 | runs                    |
| `test_analysis_follows_document_and_matches_revision`                                                                                                                                       | fixture frames                                              | validates fixtures only                                                                                                                                                              | validates fixtures only |

Measured on slice 1 on 2026-11-28 with `--slow --host-timeout 25`, each host serving the
root that `mori examples` writes for it: the composite host passes 112, fails 1, and skips 7.
The failure is `test_run_cells` at its run outcome, and the skips are the seven
tests that need `runtime.execute`. The SQL host passes 113 and skips the same 7. The
JavaScript host passes 116 and fails the 4 tests whose scratch code is Python. Served from an
empty root, each host skips one more test, `host has no notebooks`.

Measured on slice 2 with its follow-ups on 2026-11-28 with `scripts/conformance.py`, which
runs the suite with `--slow` against the root `mori examples` writes for each host: the
composite host passes 113 and skips the same 7, so `test_run_cells` passes with owned Python.
The SQL host passes 113 and skips 7. CI runs the JavaScript profile with equivalent
JavaScript scratch programs for the four queue and interrupt cases. All 120 tests pass.

The cross-engine stale-etag check that `test_run_cells` makes after its success assertion
is covered by mori's own acceptance test, so the known Python failure hides nothing. The
suite has blind spots for composites, so mori's suite adds live tests for each:
interrupt and cancel through cell runs, input through the session adapter, the scope of
private projections, exact `depends_on` across engines, cancellation answers that show every
start a child made, several attachments, retention, stale value reads racing a rebind, and permission boundaries. An
independent consumer judges at least one cross-engine verdict: the acceptance test follows
the composite stream with a stock `@marimo-team/client` and evaluates the spec's freshness
rules with a checker of its own, sharing no code with `@mori/clients` or the coordinator.
From slice 2, a Python checker does the same through the conformance package's client.

### 9.2 Slice 1 acceptance

The public example uses the `tier.mori` document of [2.9](#29-the-document-file), followed by
a stock `@marimo-team/client` that subscribes before the runtime starts. It runs `threshold`
with its current cell etag, edits it to `threshold = 300` with its old etag, and runs it
again. The number is chosen so the JavaScript result changes, from `"premium"` to
`"standard"`, which a stale cached payload could not produce, and the test checks that the
bridged value is a JSON number, since JavaScript comparisons coerce numeric strings. The
outdated verdict is observed between the edit and the second run without a timing
dependency, from the stream's records alone.

- `a stock client sees the JavaScript consumer outdated after the SQL producer is edited`
- `a stock client sees the consumer current after the producer runs again`
- `the consumer's depends_on names the producer's public execution`
- `a fresh client derives the same verdict from a snapshot`
- `a run with the producer's old cell etag answers 412`
- `a document survives edit, save, restart, and snapshot unchanged, including empty code, header-like text inside code, and supplementary Unicode`
- `a queued run behind an edit executes the cells of its accepted document`
- `a run whose analysis was superseded before phase two still plans against its own`
- `runs start in acceptance order while orchestration runs outside the notebook lock`
- `a consumer added after its producer ran reruns the producer to capture its value`
- `an independent segment still runs after another segment fails`
- `cancelling during a transfer starts no later segment`
- `cancelling a run before its first execution leaves it unstarted`
- `interrupt reaches the busy engine and arms nothing on an idle one`
- `cancelling between segments or while a child submission is unacknowledged starts no later work`
- `a receipt whose bytes differ from its claim fails the transfer`
- `a reader whose staged value was damaged fails, and the next run captures the value again`
- `a SQL reader of a list fails with the engine's conversion message`
- `the cells of a name two engines define fail without running, and their readers skip`
- `an object with a symbol key is refused instead of losing its field`
- `a producer stays current when only its presentation changes`
- `a notebook registers from the bytes discovery checked, though its file is replaced after`
- `a symbolic link in place of an incoming file fails the transfer`
- `an invalid or unstaged blob handle fails the bridge`
- `an export aborted mid-write leaves no blob and fails the transfer`
- `the budget counts unpinned blobs and evicts them first`
- `two composite host processes keep separate spools`
- `private ids never enter the public graph or dependency revisions`
- `composite notebooks answer runtime.execute with 501`

### 9.3 Cross-host semantics

- `preserves an engine's parents, including the edge from readers to a Python del`
- `replaces bridge parents with the foreign definer`
- `reports multiple-definitions and cycle-dependencies across engines`
- `executes a whole projection generation when an edit deletes, disables, renames, or moves a foreign ancestor of a queued run`
- `materializes a fresh copy for each child run that reads a bridge`
- `keeps two consumers of one input independent across child runs`
- `translates a post-completion depends_on advance`
- `translates carried-forward revisions, nulls, late output, and caused_by_id`
- `mints public ids for cell ids such as a#2 and names such as mori-segments`
- `retires the private marimo's generation when a submission's answer is lost, and admits nothing from it again` (slice 2)
- `fails a planned execution as indeterminate when its child run ends without reporting it`
- `serves value reads only after checking permission, including stale requests`
- `answers 406 and 412 and honors wildcard and weighted Accept`
- `captures an exported list after a same-engine cell appended to it, as the consistency rules state`
- `evaluates a volatile SQL relation once per export`
- `serves one digest to simultaneous reads of one revision`
- `publishes one update when a source cell reruns, through pending and held`
- `commits the newer of two samples completing in reverse order`
- `keeps provenance for a new source revision with equal bytes`
- `schedules a link reaction behind client runs already queued`
- `reports unresolved for a link to a host without a grant`
- `never submits scratch to a source whose grant lacks runtime.execute`
- `refuses integers beyond the safe range, decimals, and duplicate columns in records-v1`
- `converts nullable and dictionary columns, uneven batches, and zero rows in records-v1`
- `fails a conversion whose output exceeds its budget`

### 9.4 Fault injection

From slice 2, `packages/@mori-compose/tests/engines.ts` serves scripted engine hosts in
process on `@mori/core`'s `MockBackend`, which already produces runs, inputs, failures, and
crashes on demand. A scripted engine can exit, stall, refuse a start with a decision, and
drop a connection with a command in flight. The marimo stand-in also publishes analysis that
drops unresolved names, resets its stream, and loses answers.

Slice 1's fault tests run the real embedded engines behind a harness, `tests/faults.ts`,
that wraps the host service each engine launches. It records every call the coordinator
makes, with when the call reached the host and how the host answered. A test can hold a call
before it reaches the host, hold the host's answer from the coordinator, refuse the call with
a conflict, hold one child's records and release them in order, or rewrite records as a
misbehaving engine would, and it drives child runtimes directly through the unwrapped host.
`Admission.integration.test.ts` runs a three-second JavaScript cell and holds the run at four gates:
while its projection is written, before the child admits it, after the child admitted it
with the answer held, and once it runs. At each gate it cancels, interrupts, or stops the
run, and checks that a run its cancellation answered `queued` never shows a start, that no
child run is admitted after the action was answered, and that every admitted child run
ended.

- `never starts a run its cancellation answered queued, and admits nothing after it`, at each of the four gates (slice 1)
- `ends the run after a stop and admits nothing after it`, and the same after an interrupt, at each gate (slice 1)
- `answers a cancellation with the start its child made before the cancellation took effect` (slice 1)
- `fails the cells of a run its child refused, and asks the child once` (slice 1)
- `cancels the child run an interrupt found by its id, never the run after it` (slice 1)
- `publishes the stopped runtime only once its child runtime has ended` (slice 1)
- `deletes a child whose stop it refused before it publishes the stopped runtime` (slice 1)
- `starts a fresh child runtime after a fault, never the one its shutdown is ending` (slice 1)
- `keeps a cancelled run open until its child run completes, however late its records arrive` (slice 1)
- `runs a cell long past its admission to its real outcome` (slice 1)
- `admits a later run only once a cancelled run's child run has ended` (slice 1)
- `starts no child runtime a run was opening when the stop arrived` (slice 1)
- `removes a child notebook whose opening a stop interrupted, file and all` (slice 1)
- `removes the file of a child whose every stop was refused` (slice 1)
- `publishes a child execution with the times the child measured` (slice 1)
- `answers another notebook while one notebook's engine call stalls` (slice 1)
- `starts no Markdown cell of a run whose cancellation came first`, which drives the coordinator's backend directly with a report that holds its step (slice 1)
- `records the times its backend gives for an execution's start and end`, `removes a notebook whose runtime is live, with what its store holds`, `deletes what its store holds once the store takes a deletion it refused`, `leaves a notebook registered under the id while removeNotebook's store deleted the old one` and the same for `notebook.delete`, and `hands every follower and subscriber an entry though one follower throws` in `@mori/core` (slice 1)
- `Control.test.ts` in `@mori/core`, the contract of the lock per notebook: `answers when its backend reports nothing`, `starts the run`, `ends the run`, `starts and ends the run`, and `starts and ends a run an edit releases`, `answers a run still in the notebook's queue completed cancelled`, `answers a run its backend scheduled with the end the backend reported`, `answers a stop whose backend reports the end during its stop call` and `after its stop call returned`, `answers an interrupt that keeps the runtime` and `that ends the runtime as the stream published it`, `starts a restart's replacement only once the old runtime's stop returned`, `once the old runtime ends after its stop`, and `only once a cancellation's call returned`, `sends a replacement's start ahead of a command that took control first`, `keeps one command in flight on its backend whatever its clients send at once`, `answers another notebook while one notebook's backend call to start waits` and the same for run, execute, reply, cancel, interrupt, and stop, `calls its backend outside the host lock, so the backend may call its host`, `goes on after a runtime ends while its backend calls its host to take a run`, `hands over no run while an interrupt waits on its backend`, and `completes every command of notebooks whose backends coordinate a child host` (slice 1)
- `Interruption.test.ts` in `@mori/core`: `keeps every decision the stream shows`, interrupting each of start, stop, restart, interrupt, cancel of a run waiting for input, cancel of a queued run, input reply, run, scratch execution, and a command that claims an owed start, at control, at the host lock, during its call, at its answer, at each of its first scheduler turns, as the host lock is handed to it, as its decision is published, as its backend call begins and returns, and, for an owed start, as its claimer releases the lock (slice 1)
- `Engine.test.ts` in `@mori/core`: `keeps the notebook consistent when` each backend method throws, dies, or fails, `completes its run and keeps the reply when the cleanup cancellation throws too`, `answers the input, then cancels the execution's other prompt, before its execution and run end`, and `waits for a start the backend holds before releasing the backend`, on removal and on the close of the host's scope (slice 1)
- `Reservation.test.ts` in `@mori/core`: `leaves the notebook listed with its backend, or its id free and no backend` and `leaves the notebook deleted and gone, or listed and deletable`, at each early turn and at the host lock, and `leaves the notebook listed and deletable when the store` refuses or throws (slice 1)
- `reports every variable change before its runtime's end, and none until the next runtime runs`, from `@mori/core/testing/EngineContract`, in both engines, and `reports nothing from a change sample that finishes after its runtime stopped` in `@mori/sql` (slice 1)
- `ends the run of an input whose answer never reached the backend, and keeps the reply`, `drops a run a runtime scheduled once a replacement took over`, and `lets a backend wait, inside a command, for another notebook's command` in `@mori/core` (slice 1)
- `Child.test.ts`: `keeps the records its owner has not applied while they fit`, `counts the UTF-8 bytes of the records its owner has not applied`, and `holds no record larger than its budget, though nothing waits before it` (slice 1)
- `deletes only the file a removed notebook held, though a new notebook took its path`, `deletes a removed notebook's file though its first attempt could not read the file`, `keeps a new notebook's file at the path though the first attempt could not read the old file`, `keeps a file another program wrote at the path after the disk refused the removal`, and `after the first attempt could not read the old file`, in `@mori/js` and, for scratch files, in `@mori/sql`, three of them in `@mori/compose`, and the ledger's contract in `@mori/core`'s `Files.test.ts` (slice 1)
- `removes the file of a removed child once the disk lets it go`, `faults a runtime whose child outgrew its record budget, and runs afresh`, and `runs another notebook's cell that transfers nothing while a capture holds the spool` (slice 1)
- `skips nothing of a run cancelled as soon as the notebook hands it over` in both engines (slice 1)
- `hands a follower each later event of its notebook as the log appends it` and `runs a mutation without a key on each call, keeping no receipt` in `@mori/core` (slice 1)
- `starts nothing of a cells run cancelled as soon as the notebook hands it over` in both engines, and the same for a code run in JavaScript (slice 1)
- `ends the composite runtime when a child runtime is replaced` (slice 1)
- `keeps a run running while a child works, and cancels it on request` (slice 1)
- `interrupts the busy engine and arms nothing on an idle one` (slice 1)
- `cancels a run while a transfer is between segments, starting no later segment` (slice 1)
- `leaves a run that is cancelled before its first execution unstarted` (slice 1)
- `starts fresh child runtimes after the composite runtime restarts` (slice 1)
- `interrupts each run it is asked to, with a cancellation of that run's child run` (slice 1)
- `keeps the records of two engines apart when their children mint the same ids` (slice 1)
- `names the public cause of an evaluation a child adds on its own` (slice 1)
- `names the public cause a child gives an evaluation the composite planned` (slice 1)
- `names the public cause a child first gives on a running record` (slice 1)
- `keeps a duplicate it is adopting when its other owner is released meanwhile` (slice 1)
- `indexes an adoption interrupted once its file was installed, so releasing it deletes the file` (slice 1)
- `keeps a blob whose deletion failed charged, and deletes it on the next turn` (slice 1)
- `keeps a blob an adoption installed when a release queued behind it begins` (slice 1)
- `keeps a blob an adoption installs while an interrupted release's deletion finishes` (slice 1)
- `charges a capture interrupted as it writes, and deletes its file with its notebook` (slice 1)
- `shares one preparation between starts that arrive while it runs` in `@mori/core` (slice 2)
- `retires the private marimo when its stream resets with an attempt live` (slice 2)
- `answers a cancellation of a sent marimo submission only once its run is cancelled or its process has exited` (slice 2)
- `fails the run and its started cell with the reason when a child runtime ends mid-run` (slice 2)
- `stops the child runtimes the preparation started, and publishes no runtime`, and in `@mori/core`, `cancels a preparation that a stop arrives during, and prepares afresh after its release` (slice 2)
- `publishes an input answered before what its answer led to` in `@mori/core` (slice 2)
- `keeps a cell current past a state update its own thread made after it completed`, and in `@mori/core`, `advances a completed result past an update its own code made, only from the revision just before` (slice 2)
- `reserves room for the exports of a child out of the process before they write`, and `stops at the room the spool reserved, and leaves what it did not write to the next export` (slice 2)

A soak harness kept outside the repository replays long sessions. Its `run.sh` copies the checkout,
instruments the copy to read the coordinator's, the spool's, and each child's state, shortens
core's retention windows so retained records settle within seconds, and drives one notebook
through the stock client. It edits the SQL producer and runs it 300 times, cancels 300
JavaScript runs, restarts the runtime 300 times with a cross-engine run after each, and
creates, runs, and deletes 200 cells, sampling every 25 iterations. It fails when a map
outgrows the notebook, a file descriptor or child process leaks, the spool keeps a blob
nothing pins, a child holds records its coordinator never applied, a JavaScript projection
file outlives its child notebook, a shutdown stays under way, the heap grows across restarts
or the session, or the instance directory outlives the host. The engine hosts' idempotency ledgers must hold no receipt at any sample, since the
coordinator's calls take none. After the retention windows one more run makes the
composite's ledger sweep, which must then hold only that run's receipts. `SOAK_SCALE`
multiplies the workload, so a drift that grows with the work shows itself.

`SOAK=races run.sh` runs the adversarial soak, `races.ts`, on the engines behind the fault
tests' harness. Every round edits the SQL producer and checks that its JavaScript reader runs
to the new value, then rewrites a three-second JavaScript cell, runs it, and holds the run at
one of the four gates of `Admission.integration.test.ts`, where it cancels, interrupts, or stops it, and
starts a fresh runtime after a stop. Every seventh round restarts the runtime. It fails when
a run its cancellation answered `queued` shows a start, a child run is admitted after its
round's action was answered, a round fails, an attempt outlives its run, an engine host keeps
a receipt, a JavaScript projection file outlives its child notebook, the spool keeps attempt
state or leftovers, or file descriptors or the heap grow.

- `keeps samples when a source host exits and reports disconnected`
- `re-resolves a link by path after the source host restarts and reports replaced`
- `answers two clients racing to reply to one input once`
- `shows a pending input to a client that reconnects, which can answer it`
- `cancels a pending input when its run is cancelled during a reply`
- `refuses an old input id after a restart`

From slice 5, the web app's views are checked in a browser against the same scripted
engines: a reconnect during a transfer, a permission lost mid-session, a missing Python
engine, a stale or oversized value, an unbound source, and a notebook that withholds code.

With `MARIMO_CHECKOUT` set, the Python cases run against a real private marimo, including the
stdin probe and a bearer-only submission that must fail it.

### 9.5 Benchmarks

`packages/@mori-compose/bench` measures, with direct engine runs as the baseline:

| Measure              | Inputs                                                                                                           | Reported                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Transfer per hop     | JSON at 1 KiB, 1 MiB, and 16 MiB, and from slice 4 Arrow at 1 MiB and 100 MiB with a raised limit, cold and warm | p50, p95, bytes per second, peak memory                                     |
| Materialization      | records conversion of the same tables                                                                            | time, expansion ratio, peak memory                                          |
| Orchestration        | 30 trivial cells in one, two, and three engines                                                                  | composite run time minus the sum of child run times                         |
| Stream amplification | the demo's run                                                                                                   | composite events and bytes per child event, `mori.composite` republish size |
| Spool reuse          | repeated runs of the demo                                                                                        | transfers avoided by revision and by digest                                 |

A value above a limit is reported as a rejection, never as throughput.

## 10. Risks and open questions

**Risks.**

- The Python engine relies on marimo behavior beyond the protocol's text: lazy mode from
  `pyproject.toml`, the session rule for stdin, outputs from `_mime_`, and analysis that
  resolves only defined names. The pinned revision, the stdin probe, and the real-marimo
  suite catch drift.
- Two projections per engine double the private notebooks and the analysis work per edit.
  The benchmarks size it, and analysis of unchanged cells is cached by every engine.
- Values change shape at engine boundaries. The JSON contract and `records-v1` refuse what
  they cannot carry exactly, so a pipeline can fail where a looser conversion would run.
- The coordinator keeps a second account of each child's state. Records arrive in log
  order, an attempt ends only on its own child run's completion or the confirmed end of its
  runtime, and the invariants of [9.3](#93-cross-host-semantics) bound divergence.
- The embedded engines share the composite's process. A JavaScript cell that never yields
  ignores its cancellation until a stop terminates its worker, and a shutdown waits for each
  engine's stop to end.
- A child's records wait in its buffer while the coordinator's lock is held, as during a
  long adoption. The buffer holds at most 16 MiB, and a child that outgrows it costs its
  composite runtime, which faults, rather than memory. A single output or console record
  larger than the budget faults the runtime too. The soaks sampled at most two waiting records.
- A backend that waited, inside a command, for a command of its own notebook, directly
  or through other notebooks, would wait forever, since a notebook's commands go one at a
  time. The engines wait on no notebook's commands, and the coordinator waits only on its
  children's.
- A command's backend call runs to its end once decided, so a backend that never answers
  holds its notebook, and the notebook's removal and the host's shutdown wait for the call.
- A store compares a file's identity and then removes it by name, in two steps, so a
  program outside the host that replaces the file between them loses its file. A deletion
  through a store-owned retired name would close that gap.
- A store that refuses a deletion for good keeps one retry for each refused deletion until
  the host closes, every five seconds once the backoff reaches its cap.
- `makeHostContract` derives event identifiers by capitalizing the kind, so `mori.composite`
  becomes `Mori.compositeMessage` in OpenAPI. An explicit identifier on `ObjectDefinition`
  would be a small upstream proposal.

**Open questions.**

- Should `values` become a marimo experimental feature? marimo's kernel holds every value and
  could answer with snapshots, which would retire the sampler's scratch runs.
- What would a composite scratch look like? It needs inspection, edits, and runs over public
  composite objects, so it cannot reuse marimo's code mode.
- Could a protocol notion of external dependencies, such as `depends_on` entries that name a
  revision in another notebook, make source staleness part of stable freshness?
- Could SQL cells run where their data lives? A segment of `%%sql` cells that read one link
  could run in a fork of the source database notebook and transfer only the result.
- Should independent segments run concurrently? The spec allows several running executions
  in one run.
- Trevor's note in #11252 sketches a per-run execution policy. A `policy` member on run
  requests would let a client choose `autorun` or `lazy` per composite run.

## 11. Increments

Each slice is a working product, judged through the host entry point by a client that shares
no code with the coordinator, and lands every breaking change it introduces across all call
sites.

| Slice                            | Delivers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Proves                                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1. One scalar across two engines | `@mori/compose` with the `sql` and `js` engines, export and bridge cell forms for JSON, `Transfer` and the spool, coordinator-owned analyses, analysis and execution projections with preserved parents, FIFO runs in run-owned scopes with the capture and fresh-bridge rules, cancel, interrupt, and stop as direct child calls ordered with admission under one lock, cancellation answers that show every start, `DocumentFile`, signature discovery, `mori serve compose`, the demo, engine badges | a stock client sees the JavaScript consumer go outdated after the SQL producer is edited and current after it runs again |
| 2. Owned Python                  | the private marimo as process generations that any ambiguity retires, with the session adapter and stdin probe, Python export and bridge cells, `Backend.prepare`, the input mapping, carried-forward revisions, runtime-scoped reports                                                                                                                                                                                                                                                                 | the same chain through three engines, `input()` in a Python cell, `test_run_cells` passing                               |
| 3. Links                         | grants, locators, link states, sampled reads of mori hosts, `@mori/protocol` with `values`, operation guards for every route, `Context.schedule`, and the client move                                                                                                                                                                                                                                                                                                                                   | a source rerun publishes one update, and an update queues behind client runs                                             |
| 4. Tables                        | Arrow capture and streaming, `records-v1`, budgets for converted output, `revenue.mori`                                                                                                                                                                                                                                                                                                                                                                                                                 | the demo's first two acts                                                                                                |
| 5. Composite state in clients    | the `composite` feature with `mori.composite`, `mori.links`, and `mori.segment`, `Event.Composite` and `Event.Links`, engine lanes, link states, previews through the gateway                                                                                                                                                                                                                                                                                                                           | the demo with its Runs lanes after a reconnect                                                                           |
| 6. Composite and stock sources   | composite-to-composite links with ancestry and a propagation bound, the stock marimo sampler, push-down into source forks                                                                                                                                                                                                                                                                                                                                                                               | the third act, and a non-convergent pair stopped by its bound                                                            |

**One client stack throughout.** Slices 1 and 2 add no mori-defined operation, object, or
event that a mori client calls or decodes. Export receipts are ordinary `application/json`
outputs on private notebooks, and composite notebooks publish only stable records and
marimo's `analysis`. The coordinator calls the embedded engines' host services directly, and
from slice 2 reaches the private marimo with `@marimo-team/client`, the stack every mori
client uses today. Slice 3 is the first slice in which a mori client must call a mori
operation, `mori.value.read` on link sources, and later decode mori objects. The client move
happens there as one atomic change: `@mori/clients/Client` replaces `@marimo-team/client` in
every mori client at once, the marimo engine included. Keeping `@marimo-team/client` and
adding a separate request path for mori operations is rejected, because one host would then
be reached through two request paths.

The smallest end-to-end version is slice 1. It stands on stable protocol records alone: an
edit to a SQL literal outdates a JavaScript result through `depends_on`, and one composite run
makes it current again, as any stock client can verify.

## 12. Status and open work

As of 2026-11-28, slices 1 through 6 have shipped with every breaking change they
introduce, except the two parts the table names as open.

| Slice                            | State   | What runs                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. One scalar across two engines | shipped | `@mori/compose` with the `sql` and `js` engines, export and bridge cells, the spool, coordinator-owned analyses, both projections, FIFO runs in run-owned scopes, cancel, interrupt, and stop under one lock, `DocumentFile`, signature discovery, `mori serve compose`, and the demo                                                                                                                   |
| 2. Owned Python                  | shipped | the private marimo as process generations that any ambiguity retires, the session adapter, Python export and bridge cells with their room in the spool, `Backend.prepare`, the input mapping, carried-forward revisions, and runtime-scoped reports. The composite passes `test_run_cells`                                                                                                              |
| 3. Links                         | shipped | grants for mori SQL and JavaScript hosts, link cells that sample through `mori.value.read`, `@mori/protocol` with `values`, operation guards, `Context.schedule`, and mori's clients on `@mori/protocol`. `@marimo-team/client` stays only in tests, as the stock client that judges the composite                                                                                                      |
| 4. Tables                        | shipped | Arrow capture and streaming, `records-v1`, bounded conversion, and `revenue.mori` in `examples/compose`                                                                                                                                                                                                                                                                                                 |
| 5. Composite state in clients    | shipped | `mori.composite` with engine states through `Event.Composite`, `mori.links` with link provenance through `Event.Links`, `mori.segment` through `Event.Segment`, the Runs view's segment lanes with their transfers, transfers on the Graph view's handoffs and in the Lineage view, the linked-source view, and Arrow passthrough in the gateway. A full value on request in the Variables view is open |
| 6. Composite and stock sources   | shipped | composite-to-composite links, on one host without a grant and across hosts under `compose` grants, with published ancestry, a check at every commit, `linkDepth`, and freshness through the chain, the stock marimo sampler under `runtime.execute` grants, and `outlook.mori`. Push-down into source forks is open                                                                                     |

These boundaries stay open. Each has a stated consequence, and none blocks a shipped slice.

- **A backend call that never returns holds shutdown.** Teardown waits for every call in
  flight, so one host-owned command that never answers keeps its notebook's removal and the
  host's graceful shutdown waiting. A drain deadline after which the engine is marked broken
  and its resources released would bound it.
- **Deletion is two steps.** A store compares a file's identity and then unlinks it by name,
  so a program that replaces the file between the two loses its file. Renaming the file to a
  store-owned name first, then verifying and unlinking it, would close the window.
- **An editor's atomic save ends the store's ownership.** A file replaced outside the host
  since the store last read or wrote it is another program's, so deleting its notebook
  leaves the file, and the next discovery lists it again. A store that reads such a change as
  the notebook's own, with the user's say, would delete it.
- **Most commands are typed infallible.** The engine handles a backend command that fails,
  and `replyInput` carries the refusals its types allow, but the fault matrix covers throws
  and defects for the other commands and typed failures only for `analyze` and `save`.
- **The engine contract checks one property.** `EngineContract` checks the order of
  variable reports. Start and stop ordering, cancellation at handover, and run completion
  belong in it, and the engine conformance track can grow it there for every engine,
  Python included.
- **The soak has no path-churn workload.** The ledger's retention fix rests on its unit
  contract. A soak that creates and deletes many distinct scratch paths would measure it.
- **A Python attempt reserves its worst case.** The room for each export is the transfer
  limit, or what the budget has left, from staging until the attempt settles, so near a full
  budget a Python export can be refused where an embedded engine's capture of the same value
  would fit. A room the export asks for once it knows its size would need a channel from the
  kernel to the spool.
- **An update and its republished completion are two records.** Between them a client sees
  the updating cell outdated, as it does on marimo's own stream.
- **A stop during a restart's relaunch waits for it.** A restart's replacement is public and
  `starting` while it prepares, so a stop waits for its `prepare` and `start`, then stops the
  runtime they started.
- **Two planned fault cases have no test.** A child whose stop fails while a preparation's
  scope is released, and the first run that starts an engine that cannot start, have no case
  of their own in the fault suite.

## Appendix: how the design was reviewed

Two adversarial reviews of the design preceded slice 1, and ten reviews of its
implementation followed, each probing the running hosts. Every finding was resolved at its
cause with a regression test that fails with its defect reintroduced. From the seventh
review on, each fix was also reverted on its own as a mutant, to confirm that its test
catches it. The rounds shaped the design in a few lasting ways.

- The design reviews fixed the model's edges against marimo's sources: scratch code runs on
  a copy of the kernel's globals, so composites offer no `runtime.execute`, stdin is served
  only to the session behind a runtime, runs leave the notebook lock before they reach a
  backend, and every route checks its operation, whatever its method.
- The third through sixth reviews found that admission inferred a child's state across
  HTTP, from snapshots, idempotency keys, and ledgers. The seventh replaced that transport
  for the SQL and JavaScript engines with direct calls on their in-process host services, so
  every call answers definitely and records arrive in log order. Only the private marimo
  keeps a transport, and any ambiguity there retires its process generation
  ([3.6](#36-cancel-interrupt-stop-and-restart)).
- The eighth through tenth reviews closed the boundaries direct control left open: where a
  child runtime starts, which commands call their backend under a lock, and the lock per
  notebook, whose contract `Control.test.ts` states as tests.
- The eleventh and twelfth reviews made interruption and teardown safe. A command's
  decision and its backend call run to their end once the host lock is held, every backend
  call goes through one guarded engine boundary, every reservation is one region with its
  release, and a store deletion acts only on the file its ledger recorded.
  `Interruption.test.ts` interrupts every command at each of its steps.
- The slice 2 follow-ups gave a fault the outcome the spec gives a runtime that exits on its
  own, reserved a Python capture's room before it writes, let a stop cancel a runtime's
  preparation, ordered an input's answer ahead of the work it resumes, and replaced update
  pairing with the protocol's rule for a republished completion.
