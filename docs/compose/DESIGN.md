# Composite notebooks

This document is the design of `@mori/compose`, the host that serves composite notebooks:
the cell model, execution and freshness across engines, how values cross between engines,
the protocol surface, and the tests that hold it to the contract.
It describes the mori workspace of 2026-11-28 and the marimo revision mori vendors,
`748136961`. The [marimo host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md)
as marimo ships it, and stock marimo itself, stay fixed, so everything composite is built on
the protocol's stable records or on features mori defines.

The design shipped in slices, each a working product, and a section names the slice that
added a behavior where the order matters. Numbers such as #11416 are marimo pull requests,
where the protocol's reasoning is recorded. [README Terms](../../README.md#terms) defines the
words mori shares, such as document, stale, and transfer, and [2.1](#21-terms) adds the
composite's own.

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
`marimo edit` process the composite owns. A value crosses engines as immutable bytes. The
composite reads it from the engine that holds it once a cell of another engine needs it, and
a private **bridge cell** materializes it in the consuming engine. Over the marimo host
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
additions: the `mori.value` extension, which reads a variable's value at a revision, and the
`composite` extension, which publishes the state of a composite notebook's engines, links,
and transfers.

## Decisions

| Question                             | Decision                                                                                                                                                                                                                                           | Section                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| What a composite notebook is         | A notebook with its own document, whose cells name an engine on their first line, plus link cells that import variables from other notebooks                                                                                                       | [2](#2-the-composite-model)                               |
| How cells reach other hosts          | Engine cells delegate to private engine notebooks. Link cells sample variables of granted source notebooks                                                                                                                                         | [2.4](#24-engines-and-projections), [2.5](#25-link-cells) |
| How the coordinator controls engines | Direct calls on the embedded hosts' services, with admission, cancellation, interrupt, and stop ordered under one lock and records applied in log order. The private marimo is a process generation that any ambiguity retires                     | [3.6](#36-cancel-interrupt-stop-and-restart)              |
| Identity                             | Public ids minted by the composite. File path and variable name for anything durable, resolved per host session                                                                                                                                    | [2.7](#27-identity-and-addressing)                        |
| Runs and freshness                   | A run plans against its accepted document and the matching analysis, executes as engine segments in a run-owned scope, and stamps `depends_on` with composite revisions                                                                            | [3](#3-execution-and-freshness)                           |
| Data plane                           | The coordinator reads a value from the engine that holds it, at the revision its reader needs, into a spool the composite process owns. Bridges materialize a fresh copy whenever the revision an engine reads changes. Links sample their sources | [4](#4-the-data-plane)                                    |
| Protocol surface                     | The stable protocol unchanged. `mori.value` and `mori.composite` are mori extensions, needed from slice 3                                                                                                                                          | [5](#5-protocol-surface)                                  |

## 1. Principles

The host protocol's design reasoning lives in its spec, its Effect contract, and the commit
messages that built them. Each row names a principle, where it is stated, and what it decides
here.

| Principle                                                                                                                                                  | Source                                                                       | Consequence for composites                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A small stable core. New surface goes behind `defineFeature` with its own spec, fixtures, and conformance, and CI fails on a change to the stable document | `protocols/host/README.md`, `experimental/README.md`, #11416, #12050, #11818 | Composite notebooks use the stable protocol unchanged. Value reads and composite state are mori extensions                                                                                      |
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

These terms name the composite's internals. [README Terms](../../README.md#terms) defines the
words it shares with the rest of mori.

- **Composite notebook**: a notebook that `@mori/compose` serves. Its document belongs to the
  composite and is stored in a composite document file.
- **Engine**: the language a cell runs in, evaluated by that engine's host: `sql` (`@mori/sql`
  on an in-memory DuckDB), `js`, `lua`, `malloy`, `hurl`, and `r` (each by its `@mori`
  package), and `python` (marimo). [Engines.ts](../../packages/@mori-compose/src/Engines.ts)
  registers them.
- **Engine cell**: a cell whose code starts with an engine's marker, such as `%%sql` or
  `%%python`, or that has no marker and is Python.
- **Plan** and **segment**: the order in which a run evaluates its cells, and one step of it in
  one engine, which the composite reports as a `mori.segment` with the transfers it loaded.
- **Projection**: a private notebook on an engine's host that holds one composite notebook's
  cells of that engine. Each composite notebook has an **analysis projection** and an
  **execution projection** per engine.
- **Foreign name**: a name a cell of another engine or a link defines.
- **Bridge cell**: a private cell that defines one foreign name from an immutable blob.
- **Capture**: the blob that holds what a name's value was at one revision.
- **Spool**: the directory of immutable blobs one composite host process owns.
- **Link cell**: a cell that starts with `%%link <locator>` and binds local names to sampled
  values of a source notebook.
- **Source** and **grant**: the notebook a link reads, and the configuration that permits the
  composite to read it.
- **Child run**: a run the composite submits to an execution projection.

### 2.2 A composite notebook

The first slice's notebook has two cells. The bundled examples grow to this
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
8. A body that is exactly an engine's import form ([4.1](#41-reads-and-bridge-cells)) is an
   error diagnostic with `kind: "private-form"`, and the cell fails without running.
   The coordinator owns that form in its projections, so a user cell cannot stand in for a
   bridge.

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
| `sql`    | the SQL engine's host in the composite's process, rooted in the instance directory, with `onCellChange: "lazy"` and the spool                   | scratch notebooks created by name in its rootless project | its host service, called directly                         |
| `js`     | the JavaScript engine's host in the composite's process, rooted in the instance directory, with `onCellChange: "lazy"` and the spool            | files in that root                                        | its host service, called directly                         |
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
  foreign name those cells read. Only the run
  orchestration writes it, one generation per child run, and it stays fixed from the edit
  through the child run's completion.

The composite is each projection's only writer. It reads the projection's document from the
host, writes a generation as one atomic edit whose every change names the etag it read, and
takes the etags the edit's answer returns. A `412 precondition-failed` means another writer
changed the projection, and fails the segment's cells with the engine's message.

Private cell ids are minted independently of public ids and mapped both ways
([2.7](#27-identity-and-addressing)), so no public cell id can collide with a bridge.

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

**Authority.** A link never stops or edits its source, and a link to a granted source only
reads it with `mori.value.read`. A link to a composite on its own host also starts that
notebook's runtime and runs the cells that bind a name it lacks. The stock marimo sampler
runs code on a granted source: it submits scratch code there, visible in the source's run
queue, and is configured as a separate grant for trusted sources.

**Replacement.** A source that a restart finds replaced keeps the link's last sample and
reports `replaced`. The link binds the new notebook after a `notebook.edit` rewrites the link
cell, so a person confirms the new binding with an ordinary edit, or once the notebook holds
the code the link expects. The composite keeps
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
describes the child projection, exposes bridge cells, and can edit and run the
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
  `decision-required` with the options to reload the file or to save over the version it
  found, as `@mori/js` does. The second option names that version, so the host asks again
  when the file has changed once more by the time the answer arrives. It then says when the
  file changed, and also offers to save over whatever is there without comparing it, so a
  program that writes the file faster than a person answers cannot keep them from saving.
  Edits accepted while a save writes stay unsaved, as `saved_etag` reports.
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
joins the scope of `prepare` before it starts, so the scope's release stops every child the
preparation started or was starting. An engine that never finishes starting holds up
neither a stop nor a deletion.

| During `prepare`                          | Answer to `runtime.start`                                                                                                  | Children                                                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| every needed child answers `202` or `200` | `202`, with the public runtime `starting`. `@mori/core` then calls `start(runtimeId, prepared)`, which adopts the children | owned by the public runtime                                                                                          |
| a `runtime.stop` arrives                  | `409 conflict`, and the stop answers `no-runtime`                                                                          | `prepare` is interrupted, and the children it started or was starting are stopped before the next preparation begins |
| a child fails to start                    | `202`, then `ended` with outcome `failed` and a message naming the engine                                                  | the others are stopped                                                                                               |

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
never adopts a child runtime the cancelled one is still stopping. A restart's replacement is
public while it prepares, so a `runtime.stop` during that ends it `stopped` and answers with it.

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
lists at the revisions they still hold, and the results of its parents and of the cells that
bound those names are current. A builtin that marimo recorded beside them counts while no
cell binds it. Presentation settings, such as a cell's column or `hide_code`, do not change
what a cell computes, so they leave its result current, as the protocol's freshness, which
compares code fingerprints, does. `Graph.currency` holds this rule for the composite and for
the engines on the shared loop. Two more rules close the plan, so that every value a consumer
reads exists as bytes and no child needs work the plan left out:

- **Values that are gone.** A cell of another engine reads a value from the engine that
  holds it, at the revision its name holds, so a reader that somebody adds leaves the
  producer as it ran. A producer whose result is current joins the plan when that revision is
  gone: the spool lost the bytes that earlier readers got ([4.3](#43-the-spool)), and
  another read of a view that evaluates again could give others. Its segment then binds a
  new public revision that the consumer reads. Running the producer again is ordinary
  reactive execution, as an engine runs a stale ancestor, side effects included. A producer
  that cannot run, because it is disabled, fails, or its engine is unavailable, makes the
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
stretch of the plan with one engine, and a cell that reads from a segment the stretch does not
wait for yet begins another one. `%%md` cells form local steps the coordinator
renders itself, and from slice 3 link cells form segments of their own.

Before any step begins, the coordinator reads each value that a planned cell needs from an
engine whose cell the plan leaves out ([4.1](#41-reads-and-bridge-cells)). The engines are at
rest then, so no cell changes the value under the read.

Steps that nothing orders go on side by side. A step waits for every earlier one of its
engine and for every one with a cell it reads from. Two cells can also share something that no
name tells: a file that Python writes and R reads, a service that a `%%hurl` POST changes, or a
document that a link reads. So steps of engines that reach outside the document keep their
order among themselves. An engine declares that it is `contained` when its cells cannot, as
SQL does, whose database in memory may open no file, and Lua, whose file system is empty and
its own. `RunSteps.tla.ts` checks the order against a cancellation. Before each step the
orchestration completes every planned cell whose cause makes it skip: `disabled` below a
disabled cell, and the cause's reason below a cell that failed or was skipped in this run,
across engines. A planned cell whose analysis in `D` holds an error, such as a name two
engines define, which no engine sees, completes `failed` with that diagnostic before any
child receives it, and its readers skip. For each engine segment it then:

1. Checks the run's cancellation fence ([3.6](#36-cancel-interrupt-stop-and-restart)).
2. Starts the engine's child runtime if this composite runtime has none yet.
3. Resolves each foreign name the segment's cells read to the capture of the revision the
   name holds now. A name that a client committed a value to since the run read it resolves to
   the newest capture there is, and the cell shows outdated until its next run. A cell whose
   value could not be read starts and fails with `transfer` and the reason.
4. Writes a projection generation for `D`: every cell of the engine at `D` and a bridge for
   every foreign name those cells read, staged with its capture's handle when the name has
   one and unstaged otherwise.
5. Admits the attempt in one step under the coordinator's lock, which checks the fence,
   stages the segment's handles, and asks the child to admit `runtime.run` with the
   segment's bridges whose engine does not hold their revision yet, then its cells, each
   with the etag the generation's edit returned for it. The child answers with its run, or refuses it, and a
   refusal fails the segment's cells with the child's message.
6. Mirrors the child run's events, and unstages the attempt's handles once it has completed.
7. Reads the values its engine now holds that later cells of other engines need, and then
   lets go of the steps that wait for this one. The engine's own next step is among them, so
   no later cell changes a value in place before it is read.

Every execution a child run produces runs the code of generation `D`, so mirroring it under
`D`'s fingerprints is truthful, including an ancestor the child discovers and runs on its
own. Such an evaluation receives a public execution of its own in the same run
([3.3](#33-ids-and-translation)).

A capture belongs to the revision the read named. The coordinator translates the composite
revision into the engine's own, and the engine answers only while the name holds it. When a
commit moved the value first, the coordinator applies the engine's records and reads the
revision the name holds now.

The demo's edit to `threshold` produces three child runs.

```text
composite run, origin cells [threshold]
  segment 1  sql      run [threshold, segments]                      then read threshold, segments
  segment 2  python   run [bridge segments, plan]                    then read plan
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

Public execution and item ids are minted by `@mori/core` as for any backend. One module,
`Results.ts`, owns the composite's public results: each execution and what it read and
showed, the execution that binds each name and the revision the name holds, and the capture
of each revision. Its transitions apply the rules core applies to the reports they make, so
planning a cell, binding or updating a name, and releasing a run each happen in one place.
The coordinator, its mirror, and the links all report through it. The
coordinator's mirror, with maps for each child in one composite runtime, translates
child records:

| Child record                                                                                               | Composite record                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| execution of a projected cell in a child run                                                               | the planned public execution of that cell in the composite run                                                                                    |
| execution of a projected cell the plan left out, or a second one in the same child run                     | a new public execution in the same composite run, published with an added `Planned`, which retires the cell's previous one                        |
| execution of a bridge cell                                                                                 | none. The coordinator keeps the bridge's staged revision                                                                                          |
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
when the cell leaves the document. Private cell and bridge ids encode what they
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

A link belongs to one execution of one version of its cell. An edit of the cell or another
run of it ends the link, and `mori.links` reports an edited cell `unresolved` until it runs.
The samples an ended link committed stay in the record while a retained execution read them
or the name still holds them, matched on execution id and update, since a composite that
links this one traces its own samples through them.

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

**Waits.** A link waits for its source to finish a run, start a runtime, analyze its cells,
run the cells that bind a name, publish a value's provenance, and answer a read. Each wait
ends with what it waited for, with the source's stream, or after `linkTimeout`, five minutes
by default, with an error that names the source and what it had not done. The waits hold no
lock of the notebook, and each link refreshes on a fiber of its own, so the other links keep
committing updates. An update whose read fails is read again until the source answers, after
waits that double from one second to 30, and `mori.links` carries the failure as the link's
message. A link cell whose run could not read a value its source binds runs again under
`autorun` after the same waits.

**Recovery.** A link resolves its locator again when its source's stream ended for good, as
it does when the source's host restarts, when the notebook left its path, and when the link
never resolved. A source that does not answer is asked again after a wait that doubles from
one second to 30. A link that found no notebook at its path resolves again when a catalog
changes, and its cell runs again under `autorun` once the source binds its names.
`SourceWatchers.tla.ts` checks that a link that lost its source follows it again.

A link asks a source to run only when no other link of the host has. It waits for a run
another link asked for, and for its own stream to show that run's end, before it looks for
the name again. `SourceRuns.tla.ts` checks that two links have a source run once.

The composites of one host share a list of which notebook waits for which
(`internal/waits.ts`). A link joins it before it asks its source to run, and leaves it when
the wait ends. A link whose source already leads back to its own notebook never joins. It
reads the names when the source binds them all, and otherwise fails at once, with which
notebook waits for which and what to run first. Its failure ends its notebook's run, which
ends the other waits of the cycle, and those links fail with the same explanation when
their names are still unbound. `LinkWaits.tla.ts` checks that no set of links waits forever.

A link cell's execution samples every name and binds all of them, or fails and binds none,
because its run already retired the previous execution's variables. A source that binds a
name again between two reads has the link read every name again, up to twice. Updates move
together too. A link whose source is still evaluating one of its names waits, then commits
every name that moved at the revisions it saw them at, so its readers run once for one
change of the source. A failed read holds all of them back. A name the link can't take, such
as one that feeds back or a value its source can't send, holds up no other. `LinkCommit.tla.ts` checks that a link's samples come from one state of its source.
A reader run that was queued before a newer sample arrived reads that sample, and the link
asks for no second run. Under `autorun`, an update asks `@mori/core` for a runtime-origin run through
`Context.schedule`, which enters the same FIFO as client runs.

### 3.6 Cancel, interrupt, stop, and restart

The SQL and JavaScript hosts run in the composite's process, and the coordinator holds their
services. Each child operation is one direct call, made once, which answers with its result
or with the problem the child refused it with. So the coordinator learns what a child did
from the child's answers and records alone.

**One admission step.** Each child run is an **attempt**, admitted in one step under the
coordinator's lock. The step checks the run's fence and that the composite runtime is live,
stages the segment's handles, and calls `runtime.run` on the child, which answers with the
child run or refuses it. Cancelling, interrupting, and stopping fence the run and then take
the same lock. The fence makes an admission that waits for the spool let go of the lock, and it
ends a read that the run waits for, which holds no lock. Once a cancellation holds the lock, an attempt was admitted and its child run is
known, or the fence came first and nothing was admitted.

| From       | Event                                                                                                      | To         | Effect                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| admission  | the run's fence is set, or the composite runtime ended                                                     | none       | nothing is admitted, and the run's unfinished executions complete `cancelled` with it                                                              |
| admission  | the child refuses the run                                                                                  | none       | the segment's cells fail with the child's message                                                                                                  |
| admission  | the child answers with its run                                                                             | `admitted` | the run waits for the attempt                                                                                                                      |
| `admitted` | the child's record of that run's completion                                                                | `ended`    | the steps that wait for this one begin. A planned public execution the child run never reported fails `indeterminate` unless the run was cancelled |
| `admitted` | the shutdown of its composite runtime saw the child runtime end, or deleted a child whose stop was refused | `ended`    | the run cannot go on                                                                                                                               |

A step waits for the earlier steps of its engine, runs reach the coordinator one at a time, and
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
no backend call under the lock that guards its records. A command decides under that lock,
makes its backend call under control alone, and takes the lock again to apply what the backend
reported and to form its answer. A run accepted while an interrupt waits is handed over
after it. A stop, an interrupt, and a cancellation answer with the record as the stream last
published it when the backend's call returned. A restart's replacement takes over as soon as
the old runtime has ended, and the stream publishes it `starting` then. Its `start` goes to
the backend under control, from a fiber of its own, and a command that takes control first
sends it before its own call. So the start waits for every call the old runtime's commands
still have out, no backend command of one runtime overlaps one of the next, and none reaches
a runtime before its start. Waiting for control or for the lock can be interrupted.
Once a command holds the lock, its decision, the lock's release, and its backend call
run to their end, and an owed start is claimed and sent the same way, so a decision the
stream shows always reaches the backend. `forget` goes out in release order from a fiber of
the notebook's own, and a released run leaves its list only as its `forget` goes out. A
backend may call its host about other notebooks during a command, and may wait for another
notebook's command, as the coordinator waits for its children's, as long as the notebooks
whose commands wait on each other form no cycle. Each composite notebook's coordinator has
its own lock too, so an engine call that stalls delays its own notebook and no other.

A commit of a live value answers once its engine took the value and the coordinator applied
what the engine reported. Which cells read the value is for the analysis of the document to
say, which an engine can take long over, so the composite runtime looks for them in a fiber
of its own and asks the notebook for one run of them. The notebook declines a run for a
document an edit replaced, and the runtime then looks in the new one. After an analysis that
failed, the next one that succeeds asks again. `LiveReaders.tla.ts` checks these steps.

**The engine.** A notebook reaches its backend only through its engine, `internal/engine.ts`,
which builds each call's effect inside `Effect.suspend` and answers a throw, a defect, or a
failure as one fault. A command's fault ends its runtime `failed`, naming the operation, and
a replacement a restart reserved takes over. A notebook's teardown retires its engine and
waits for the calls in flight, whichever fiber made them, before the backend's resources go,
so a removal and the host's shutdown wait for a command the backend has taken. A
registration's claim of its id and a deletion's reservation of its notebook are each one
region with their release or commit, in which only the wait for the lock and the
building of the notebook can be interrupted. A stream acquires its attachment outside the
lock, which the attachment takes itself.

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
outstanding, each for 30 seconds. A child's analysis of a document it was given then fails
the analysis. A child that has not stopped is removed with its notebook. A child that has not
answered a cancellation is lost, which ends the composite runtime. A removal goes on in the
engine's scope while its document leaves without it.

**Stopping.** A stop checks that the runtime is live, marks it stopping, fences every run, and
cancels the admitted child runs in one step under the lock, before it answers. A start checks
that the runtime is live and registers itself in one synchronous step, after its child
opened, so a shutdown either waits for the start or the start sees the runtime stopping and
never begins. A fence interrupts the run that waits for a child to open, to start, or to take
its cells, and an interrupted start stops the child before it settles. So an engine that
never finishes starting holds up neither the cancellation of the run that needs it, nor a
stop, nor a removal. A shutdown then stops each child runtime the composite runtime started
and waits for it to end. A child whose stop is refused is removed with its notebook, which
ends its runs as surely, and the next run opens a fresh child. `CompositeRuntime.tla.ts`
checks these steps.

**Child notebooks.** A child is created in a fiber of its engine's scope, and its removal is
registered before anyone waits for it. So every notebook a host created leaves with the scope
that asked for it, and one still on its way when that scope closes leaves once it arrives,
while nobody waits. The removal asks the child's runtime to stop, then calls
`Host.Interface.removeNotebook` with `store`, which deletes what the store holds, such as a
JavaScript projection's file, and closes the notebook's scope, which ends a runtime that did
not stop. A deletion the store refuses is tried again in the background until it succeeds.
It is owed from the first attempt and acts only on the file the store recorded when it
created, read, or last wrote the notebook's file, so a notebook created at the path since
keeps its file, and so does a file another program put there. Once every child runtime has ended, the shutdown applies the children's last records,
ends every attempt, and closes the runtime's scope, and the composite runtime is published
`stopped` after that. A child fault ends the composite runtime `failed` at once, fences every
run, and runs the same shutdown. The shutdown ends every link and reports the links
unresolved as it begins.

**Stock marimo.** From slice 2 the Python engine is a stock `marimo edit` the composite owns,
reached over loopback HTTP, where an answer can be lost. Its control is a state machine over
**process generations**. A generation is one process, its port and token, and the child
notebooks in it.

| Generation | Meaning                                                                         |
| ---------- | ------------------------------------------------------------------------------- |
| `live`     | the process answers within its bounds, and its stream delivers records in order |
| `retiring` | the coordinator is ending the process                                           |
| `retired`  | the process has exited, so nothing it admitted can run                          |

| From       | Event                                                                                                                                                                                 | To                      | Effect                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `live`     | an answer is lost, a service error answers a request, a request outlasts its bound, the stream resets or breaks, the process exits, or a record contradicts the coordinator's account | `retiring`              | the composite runtime ends `failed`, naming the Python engine, and every run is fenced                                     |
| `retiring` | the process exits after `SIGTERM`, or after `SIGKILL` once a grace period passed                                                                                                      | `retired`               | every attempt of the generation ends, and unfinished public executions fail `indeterminate` unless their run was cancelled |
| `retired`  | a later composite runtime needs Python                                                                                                                                                | a new `live` generation | a fresh process on a new port with a new token, and fresh child notebooks                                                  |

A marimo attempt is `sent` while its one submission is on the wire, `admitted` once marimo
answered with its run, and `ended` once that run completed or its generation retired. A
submission goes once and is never sent again, so no copy can outlive its attempt. A
cancellation, interrupt, or stop of a `sent` attempt waits under the lock for the answer,
within the request's bound, and then cancels the run it names, or retires the generation. So
a cancellation answers once the run is cancelled by id or its process has exited. A stop of a
child whose generation is retired also waits for the exit, which takes the programs its cells
started along, so the next runtime never runs a cell beside them.

A child registers with its generation before it asks for a notebook, since a process that is
ending can still answer, and learns of the retirement at once. An opening or an analysis that
lost its process begins once more on a fresh one, because neither runs a cell. An edit, a
start, and a stop go out in order from fibers of the generation, and run to their end though
the run that asked is interrupted. The engine keeps the child's document as the process
answered each edit, so an edit whose run went away still counts, and the next one names the
revision the process holds. `PythonProcess.tla.ts` and `ChildDocument.tla.ts` check these
steps.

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

The fence also ends the read of a value: after it, no handle is staged and no bridge is
written. A value that the engine handed over before the fence is still kept, because it
describes a revision a producer execution already bound, not work of the cancelled run.

A read can hold its engine as long as the code behind the value takes, as a JavaScript getter
that never returns, or as a large table takes to write down. A cancelled run leaves it, and so
does a client that goes away. The read goes on, because the runtime belongs to others too. It
gives way once somebody needs the engine, by running a cell or interrupting it, and then has
as long to end as a cell that was asked to stop. A worker that is still at it is terminated.
JavaScript and Lua lose their values with the worker, so the composite runtime ends and says
that reading a value did not end. The C++ worker saves its values before a read, so another
one goes on with them and evaluates the cell that waited. `WorkerStop.tla.ts` checks that a
client that leaves takes the worker from nobody.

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
| A stop interrupts a child while it opens                         | nothing waits for the creation, and the child notebook is removed with its stored file once that finishes                                                                                                                                                                      |
| The disk refuses a child's file deletion                         | the child leaves the catalog at once, and its file goes when a later attempt succeeds. A file another notebook or another program put at the path since stays                                                                                                                  |
| A child's records outgrow its budget                             | the composite runtime ends `failed` naming the engine, and the next run removes the child and opens a fresh one                                                                                                                                                                |
| The private marimo exits, stalls, or loses an answer             | its generation is retired, the composite runtime ends `failed`, and the next runtime that needs Python spawns a fresh process                                                                                                                                                  |
| A child is slow                                                  | the composite run stays `running`, and cancel and interrupt reach the child                                                                                                                                                                                                    |
| A source host exits                                              | its links go `disconnected`, samples stay, dependents keep their freshness                                                                                                                                                                                                     |
| A source host restarts                                           | links resolve again by path and report `replaced` when the document differs. A new sample commits as usual                                                                                                                                                                     |
| A staged blob is missing or damaged when a bridge runs           | the spool drops it, the reading execution fails with `kind: "transfer"`, and the next reader\'s plan runs the producer again, since the bytes of that revision are gone                                                                                                        |
| A client reads a value whose blob is missing or damaged          | the spool drops it, and the engine that still holds the value answers with a sample                                                                                                                                                                                            |
| A value exceeds a limit                                          | the producer refuses it, and the reading execution fails with `kind: "transfer"` naming the size and limit                                                                                                                                                                     |

Public attachments survive composite runtime replacement. A follower of an embedded child is
no client, so it holds no attachment. The private marimo's stream opens an attachment on
every connection, as the spec requires of every stream opening.

### 3.8 Cycles

Within a composite notebook, a cycle in the merged graph gives `cycle-dependencies` on every
cell in it, and those cells fail without running.

Links can only form a cycle when a composite links another composite. Four mechanisms keep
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
- **A list of waits.** Links whose notebooks need each other to run fail instead of waiting,
  as [3.5](#35-links-as-inputs) describes.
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

- Every value that crosses engines is an immutable blob, read from the engine that holds it
  or committed as a link sample, and identified by its digest.
- Every cell that reads one revision from another engine gets the same bytes.
- A cell runs again for a reader in another engine only when its result is outdated or the
  bytes of its value are gone.
- A bridge materializes a fresh copy of its blob in every child run that reads it.
- `depends_on` records the composite revisions each execution read, so freshness derived
  from the composite stream is exact as far as each engine's revisions describe its values.
- A local link revision always names a held sample, published before any execution reads it.
- Child work settles before the public records that mirror it.

The composite does not guarantee:

- Freshness for mutation without a new binding. A cell that appends to a list another cell
  bound changes the value without a revision in marimo and in `@mori/js`. The first reader in
  another engine gets what a new cell of the producer's engine would see then, and every
  later reader of that revision gets the same bytes. Every engine leaves this mutation
  outside its own freshness, and the composite inherits that boundary.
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
  and requires an `answered` input and a succeeded run. A failed probe fails the engine's
  start with the probe's error.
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

### 4.1 Reads and bridge cells

The coordinator reads a value with the child host's `readValue`, the operation behind
`mori.value.read`. It names the value and its revision, and the answer is one of three:

| Answer        | Meaning                                                                     | What the coordinator does                                                         |
| ------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| JSON or Arrow | what the name held at that revision                                         | keeps the bytes in the spool under the revision                                   |
| null          | the name holds another revision, or its runtime ended                       | applies the child's records, and reads again when the revision moved              |
| a refusal     | why the value cannot cross, such as `$ is function, which JSON cannot hold` | fails each reader with `transfer`, the reason, and the cell that defines the name |

It reads a value once per revision, when the first planned cell of another engine needs it.
A refusal counts for the whole run as bytes do, so two cells of a run never see two answers. A
SQL view evaluates again on each read, so the first answer decides what the revision was for
every reader in another engine, and the spool keeps those bytes
([4.3](#43-the-spool)). `make.take` in
[Coordinator.ts](../../packages/@mori-compose/src/Coordinator.ts) is the one place that does
this, for every engine.

- **Engines in the composite's process.** A JavaScript or Lua worker checks the revision and
  serializes the value in one turn. SQL reads a parameter or streams a relation under the
  session's lock. R and C++ encode the value in their own process or worker.
- **Python.** Stock marimo has no operation that reads a value, so the adapter in
  [Marimo.ts](../../packages/@mori-compose/src/Marimo.ts) answers the same question with a
  scratch run in the private process. The coordinator alone submits work to that process, and
  marimo runs one thing at a time, so the code sees the revision that the stream shows as the
  run starts. The adapter answers null unless that revision and the one at the run's end are
  the one it was asked for. A scratch run takes marimo about 10 ms, and no cell joins the
  child's notebook for it.

A run that ends as its read is on the way leaves that request to finish, because marimo may
have admitted it. Once the answer names the scratch run, the adapter cancels it, so nothing
nobody waits for keeps the process busy.

The scratch code writes the value into a file, because an output passes through marimo's
stream and its limits. The spool makes the file empty and tells the code its path and its
room. The code checks the value with `_mori_json`, the checker of
[4.2](#42-encodings-and-the-json-contract), streams the JSON into the file, and fails where
the room ends. The spool reads the file once the run succeeded. It follows no link, and
requires a regular file the current user owns that kept to its room.
[Scratch.ts](../../packages/@mori-compose/src/Scratch.ts) holds the whole read, which the
sampler of [4.4](#44-sampling-sources) shares.

An **import form** is syntax each engine parses, not code calling a helper. An engine's
analyzer recognizes a cell whose whole code is the form, and its runtime executes it. So a
user binding named `mori` never intercepts it, and a cell that merely mentions `mori` is
ordinary code. A host that was given no spool fails the form with an error diagnostic whose
`kind` is `spool-unavailable`.

| Engine   | Import form, staged                                       | Import form, unstaged                                    |
| -------- | --------------------------------------------------------- | -------------------------------------------------------- |
| `sql`    | `threshold = mori.load("sha256-9f3c….json")`              | `threshold = mori.load(null)`                            |
| `js`     | `const threshold = await mori.load("sha256-9f3c….json");` | `const threshold = await mori.load(null);`               |
| `python` | generated code that opens the staged blob                 | `raise RuntimeError(...)` followed by `threshold = None` |

An unstaged import fails with "mori has not transferred `threshold` to `js`" if it ever runs.
Analysis projections hold only unstaged imports, which define their names and never run.

Embedded engines take a `spool` option, the interface `@mori/core/Transfer` defines. Its
`load(notebookId, handle)` returns a staged blob's JSON, and admits only handles the
coordinator staged for that notebook's current attempt. A JavaScript worker decodes a fresh
value from the text and binds it, so every import starts from the staged bytes. SQL binds a
JSON scalar as a parameter whose literal keeps its type: an integer as `INTEGER` or `BIGINT`,
other numbers as `DOUBLE`, strings, booleans, and `NULL`. It binds an Arrow table as a
relation.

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
| floating point                  | finite. NaN and infinities are refused. A whole number beyond ±(2⁵³ − 1) is written with an exponent, such as `1e+17`, so no reader takes it for an integer. The producer's type decides: a JavaScript number is floating point                                                                                           |
| strings, booleans, null         | as JSON                                                                                                                                                                                                                                                                                                                   |
| `undefined`, functions, symbols | refused, since JSON would drop them or turn them into `null`                                                                                                                                                                                                                                                              |
| nesting                         | at most 64 levels, so a cycle is refused at its 65th level with the path that reaches it                                                                                                                                                                                                                                  |

A refusal names the value's path and the change that makes it transferable. The contract
lives in `@mori/core/Transfer` as a bounded writer and a checking reader. The writer
enumerates an object's own keys once and reads each key's descriptor and value only when it
reaches that key, escapes strings in slices against the room left, and builds a path only
for a refusal. So an oversized value is refused after the limit's worth of output plus one
key enumeration per object reached, and nothing past the refusal is read. A proxy's traps
run as code of the cell that made the value, and a cancelled run stops waiting for them. The JavaScript
worker serializes live values with the writer, the SQL runtime converts typed scalars with
it, and the coordinator decodes captured bytes with the reader, so producers and the
coordinator agree on one implementation. Slice 2's generated Python checker follows the same
table.

From slice 4, tables cross as Arrow, where a JavaScript `Date` is a timestamp in UTC, and the consumer's table mode decides what they become.
`records`, the only mode until a mode setting earns its place in the fingerprint, gives
Python a `list[dict]` and JavaScript an array of plain objects. Records conversion follows
the versioned policy `records-v2`:

| Arrow type                                                       | Records value                                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| integers within ±(2⁵³ − 1)                                       | number                                                                                                  |
| larger integers, decimals                                        | refused, naming the column and a cast such as `::DOUBLE` or `::VARCHAR`                                 |
| floating point                                                   | number, with NaN and infinities refused, naming the column                                              |
| boolean, utf8                                                    | boolean, string                                                                                         |
| date                                                             | `"YYYY-MM-DD"`                                                                                          |
| timestamp with a zone                                            | the instant in UTC, such as `"2024-03-01T12:00:00.5Z"`                                                  |
| timestamp without a zone                                         | the clock time, such as `"2024-03-01 12:00:00.5"`, with no zone, since nobody said which instant it was |
| list, struct                                                     | array, object                                                                                           |
| duplicate column names, intervals, unions, maps, extension types | refused                                                                                                 |
| dictionary columns                                               | the decoded values                                                                                      |
| nulls, including nested nulls                                    | null                                                                                                    |
| zero rows                                                        | `[]`, which carries no schema                                                                           |

Every engine runs in UTC, so a cell that parses a clock time gets the same instant on every
server. JavaScript and Lua workers share the zone of their process, which the host sets.

A converted blob is a separate artifact keyed by the producer blob's digest and the policy
version, so a policy change never serves an old conversion.

### 4.3 The spool

```text
<state>/mori/compose/<instance>/        0700, owner.json names the owning process
  spool/incoming/                       values on their way in, and the files Python writes
  spool/sha256/9f/9f3c….json            0600, immutable
  engines/js/  engines/python/          projection roots
  state/                                the private marimo's XDG_STATE_HOME
```

- Each composite host process owns one instance directory under a fresh id. Only its owner
  writes, pins, and removes there. A starting host removes instance directories whose
  `owner.json` names a process that has exited: no process has its id, or `ps` reports
  another start time for the one that does. It keeps a directory when `ps` cannot tell, and
  leaves one the disk does not let go of to the next host.
- Pins hold blobs that a bridge stages, a link holds, a reader streams, or a conversion uses.
  The blob captured for a composite revision stays pinned while the name holds that revision
  and its execution is retained, so a revision never needs a second capture that could
  differ. It is released when a newer update of the name is kept, since no cell reads the
  older one after that, when core forgets the execution's run, or when the notebook goes
  away. A handle staged for an attempt is
  pinned until the attempt settles. A blob leaves the spool when its last pin is released,
  so the spool holds only blobs that something can still read.
- The budget, 2 GiB by default, counts every resident byte: installed blobs, temporary files
  in `incoming/`, and the room reserved for programs still to write. Keeping a value reserves its bytes
  before the spool writes them, and a value that does not fit fails its readers with the
  budget in the message. A Python process writes its own file, so each read
  reserves room for one value, up to the transfer limit or what the budget has left. The code
  stops at its end, and closing the read frees it.
- Keeping, loads, stagings, releases, and settlements take turns. A segment that stages no
  handle takes no turn, so a run that transfers nothing never waits for another notebook's
  spool work. Keeping a value pins its blob for its owner before its turn ends, so no release
  can remove a blob that the spool is verifying or has just answered. Turns run in the order
  they were asked for. Each runs to its end once it began, whatever interrupts its caller: a
  file is written, installed, and indexed, and a deletion finishes, before any other turn
  begins.
- An interrupted caller leaves its turn at once, so a stop ends while the disk does not
  answer. Cancelling an attempt fails the loads its child waits for, and a
  settlement or a release waits a second for its turn, which runs all the same.
  `TransferStop.tla.ts` checks that every stop ends.
- A file whose deletion fails stays charged against the budget, and every later turn
  deletes it again before its own work, reading what is left to delete once it holds the
  turn, so the budget counts every byte on disk and no turn deletes a file a turn before
  it installed again.
- Limits apply at the producer: 16 MiB per JSON value, and from slice 4, 256 MiB per Arrow
  value and a budget for converted output. Producers write through bounded writers, so a
  value over the limit stops the writer instead of being built first. Concurrent transfers
  are bounded per notebook.
- A blob whose file is missing, or whose bytes no longer match its digest, leaves the spool
  when a bridge or a client reads it, pins and all. A value whose capture names
  a blob that is not there is gone, so the next reader's plan runs the producer again. A
  Python import opens the file itself, so the spool looks at the blob when one fails. Keeping a value whose digest is
  installed verifies the copy and replaces a damaged one. A read that fails because the
  process is out of file descriptors or memory leaves the blob in place.
- A capture of a value carried forward names the execution that first bound it. It stays
  while a name holds that revision, and the next release of a run removes it afterwards.
- The file of a Python read goes with that read, also a partial one of a run that stopped
  mid-write.
- The spool requires a filesystem the composite and each engine share. The embedded engines
  share the composite's process, and the private marimo runs on the same machine as the same
  user. Each adapter writes and reads a probe blob when it starts, and fails to start when it
  cannot.
- A permission check on the instance directory and the opened files guards against other
  users. Code that runs as the same OS user stays inside the same trust domain.

### 4.4 Sampling sources

From slice 3, link cells read sources. A source on a mori host is read with `mori.value.read`
under the grant's permission. The response's `Mori-Capture` header says how the bytes were
taken ([5.2](#52-the-morivalue-extension)), and a link records it with the digest, the capture time,
and the source revision.

A source on stock marimo has no value endpoint. A grant that includes `runtime.execute`
enables the **sampler**, which submits the generated code of [4.1](#41-reads-and-bridge-cells) as a scratch run on the source.
marimo starts runs one at a time in acceptance order, and publishes a run's bindings before
the run completes, so the revision the sampler reads from the source stream when its scratch
execution starts is the revision its code sees. The sampler requires the same revision when
the scratch run completes, and otherwise discards the sample. A scratch run copies the
notebook's globals and shares their objects (`runtime.py:2412`), so the sample includes any
mutation earlier code made without a new binding. The source's clients see the scratch run,
with the composite's request key, in their run queue. The sampler is for trusted sources, and
needs the shared filesystem of [4.3](#43-the-spool).

### 4.5 Rejected alternatives

**Export cells.** A private cell beside the producer that captures its value as part of the
same child run. It runs only when the producer does, so a new reader ran the producer again
and got another value, and each engine needed a form, a parser, and a second serializer for
it.

**A deferred read of a stock marimo source by revision checks alone.** Scratch code of the
source's clients changes a value without a variable record, which the private process never
sees, since the coordinator alone submits work to it. The sampler of
[4.4](#44-sampling-sources) accepts this for sources a grant trusts.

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
nothing else to the protocol.

Later slices add a feature and an extension of mori's own.

| Addition               | Adds                                                                                        | Offered by                               | From    |
| ---------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------- | ------- |
| `mori.value` extension | the notebook endpoint `mori.value.read`, the problems `stale-revision` and `not-acceptable` | `@mori/sql`, `@mori/js`, `@mori/compose` | slice 3 |
| `composite` extension  | the objects `mori.composite`, `mori.links`, and `mori.segment`                              | `@mori/compose`                          | slice 5 |

mori names its additions inside its own namespace, extending the rule the spec gives for
custom event types: operations `mori.<object>.<action>`, object kinds `mori.<object>`,
problem types `urn:mori:problem:<kind>`, and custom events `mori.<area>.<event>`, as the
auditor's `mori.audit.completed` already is. Errors and diagnostics keep the protocol's open
`kind` and set `source: "mori"`.

### 5.2 The `mori.value` extension

[`values.ts`](../../packages/@mori-protocol/src/extensions/values.ts) declares
`mori.value.read` at `GET /extensions/mori.value/notebooks/:notebook_id/value`, from which
the contract derives the path, the query parameters, and both success media types.

Behavior, in the spec's terms:

- The host checks that it offers `mori.value.read` (`501` otherwise) and that the notebook
  permits it for this client (`403` otherwise) before it looks up the name, builds a problem
  that carries state, or serves held bytes.
- The response carries `Mori-Capture`. `snapshot` means the host serves an immutable capture
  of that revision that a cell of another engine read or a link committed. `sample` means the host captured the value now, while the name held the revision,
  and the bytes are what a cell of that notebook would read at that moment. `Mori-Digest`
  and `Mori-Captured-At` identify the bytes.
- A host that holds no snapshot and whose name holds another revision answers
  `412 stale-revision` with the current variable record, or null when the name is unbound.
- A notebook without a live runtime and without a snapshot answers `no-runtime`.
- `Accept` selects the media type. The host answers with the value's own encoding when it is
  acceptable, including through wildcards and weights, and `406 not-acceptable` otherwise.
- Responses carry `Cache-Control: no-store`. Readers cache by digest within the grant that
  admitted the read.
- `@mori/sql` takes a sample under the session lock. `@mori/js` checks the binding's revision in the worker
  and serializes in the same turn. `@mori/compose` serves its held blobs as snapshots.

`@mori/core` answers the route with a raw `HttpServerResponse.stream` whose content type is
the encoding the backend chose, as its `events` route answers with `text/event-stream`.

### 5.3 The `composite` extension

The [extension spec](../../packages/@mori-protocol/extensions/composite/spec.md) defines each
object's identity, lifetime, and reset behavior, with a stream example its tests decode.

`mori.composite` is one record per composite notebook on the catalog and notebook streams,
replaced in full. A snapshot carries the latest one, which names the document it describes. Its state
is bounded by the document: one name per engine. A launcher reads it from the catalog
stream.

```ts
export const Composite = Schema.Struct({
  /** The notebook's id. */
  id: NotebookId,
  /** The document revision whose engine markers the entries describe. */
  document_etag: Etag,
  /** The marker kinds the cells name. */
  engines: Schema.Array(Schema.String),
}).annotate({ identifier: "MoriComposite" });
```

`mori.links` is one record per composite notebook on its notebook stream alone, since its
samples, resolved paths, and ancestry describe sources that only the notebook's readers may
see. Its state is bounded by the document and the retained samples: one entry per link cell.

```ts
export const Links = Schema.Struct({
  notebook_id: NotebookId,
  document_etag: Etag,
  /** The composite host's instance, minted when it starts, which names its cells in ancestry. */
  host_id: Schema.String,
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
  inputs: Schema.Array(Transfer),
}).annotate({ identifier: "MoriSegment" });
```

A segment is one step of the run's plan: an engine segment, a link segment, a Markdown
segment, or `blocked` for cells that cannot run. The coordinator publishes every segment
with its planned executions once the run plans, and again when it stages a value, when a
bridge loaded one, and when the child evaluated a cell on its own. A client derives the
status, times, and outcome of a segment from its executions. The child run that evaluated an engine segment
stays inside the coordinator, which cancels it by that id. `Transfer` names the foreign name, the composite revision the bytes
hold, the digest, encoding, byte count, `capture_ms` from the read of the engine or the link's
read, and `materialize_ms` from the segment's bridge. `@mori/core` holds a run's segments
through `Event.Segment` while it holds the run, routes them with the run, so `run_id` filters
and snapshots carry them, and publishes `mori.segment.removed` when it releases the run.

The singleton shape follows from the state model, one bounded record per notebook that
changes as a unit. It also fits `@marimo-team/client`, which delivers an extension kind only
when the caller names it in `kinds` and never adds its `.removed` event
(`packages/client/src/transport/stream.ts:94`). A mori client reading `mori.segment` uses a
client that handles its removals.

### 5.4 Composing and shipping the contract

The vendored package exports the contract builder and marimo's features from its
experimental entrypoint (#12074). Hosts compose them with mori's extensions:

```ts
// packages/@mori-protocol/src/Contract.ts
import { features, makeHostContract } from "@marimo-team/host-protocol/experimental";
import composite from "./extensions/composite.ts";
import values from "./extensions/values.ts";

export const { Api: HostApi, events } = makeHostContract([
  ...features,
  values,
  composite,
]);
export const basePath = "/api/marimo/v1";
export const Api = HostApi.prefix(basePath);
```

- **Hosts** build their routes from `Api`. Routing metadata, which object kinds each stream
  carries and which events each has, derives from the exported `/Objects` list plus each
  extension's `objects`, since `events` exposes only the derived unions and `ObjectKind`.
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
| marimo's conformance suite              | a host that runs Python cells and offers no scratch, as the conformance runs in CI record                                             |
| mori web                                | engine lanes, link states, transfers, and previews                                                                                    |

## 6. Testing and conformance

### 6.1 Cross-host semantics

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
- `gives the first reader what a cell of the producer's engine would see, and the next one the same`
- `reads the value that is there for a newly added reader, SQL to JavaScript`
- `serves one digest to simultaneous reads of one revision`
- `publishes one update when a source cell reruns, through pending and held`
- `commits the newer of two samples completing in reverse order`
- `keeps provenance for a new source revision with equal bytes`
- `schedules a link reaction behind client runs already queued`
- `reports unresolved for a link to a host without a grant`
- `never submits scratch to a source whose grant lacks runtime.execute`
- `refuses integers beyond the safe range, decimals, and duplicate columns in records-v2`
- `converts nullable and dictionary columns, uneven batches, and zero rows in records-v2`
- `fails a conversion whose output exceeds its budget`

### 6.2 Fault injection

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
- `records the times its backend gives for an execution's start and end`, `removes a notebook whose runtime is live, with what its store holds`, `deletes what its store holds once the store takes a deletion it refused`, `leaves a notebook registered under the id while removeNotebook's store deleted the old one` and the same for `notebook.delete`, and `each see a write though one of them throws` in `@mori/core` (slice 1)
- `Control.test.ts` in `@mori/core`, the contract of the lock per notebook: `answers when its backend reports nothing`, `starts the run`, `ends the run`, `starts and ends the run`, and `starts and ends a run an edit releases`, `answers a run still in the notebook's queue completed cancelled`, `answers a run its backend scheduled with the end the backend reported`, `answers a stop whose backend reports the end during its stop call` and `after its stop call returned`, `answers an interrupt that keeps the runtime` and `that ends the runtime as the stream published it`, `starts a restart's replacement only once the old runtime's stop returned`, `once the old runtime ends after its stop`, and `only once a cancellation's call returned`, `sends a replacement's start ahead of a command that took control first`, `keeps one command in flight on its backend whatever its clients send at once`, `answers another notebook while one notebook's backend call to start waits` and the same for run, execute, reply, cancel, interrupt, and stop, `calls its backend outside the lock, so the backend may call its host`, `goes on after a runtime ends while its backend calls its host to take a run`, `hands over no run while an interrupt waits on its backend`, and `completes every command of notebooks whose backends coordinate a child host` (slice 1)
- `Interruption.test.ts` in `@mori/core`: `keeps every decision the stream shows`, interrupting each of start, stop, restart, interrupt, cancel of a run waiting for input, cancel of a queued run, input reply, run, scratch execution, and a command that claims an owed start, at control, at the host lock, during its call, at its answer, at each of its first scheduler turns, as the host lock is handed to it, as its decision is published, as its backend call begins and returns, and, for an owed start, as its claimer releases the lock (slice 1)
- `Engine.test.ts` in `@mori/core`: `keeps the notebook consistent when` each backend method throws, dies, or fails, `completes its run and keeps the reply when the cleanup cancellation throws too`, `answers the input, then cancels the execution's other prompt, before its execution and run end`, and `waits for a start the backend holds before releasing the backend`, on removal and on the close of the host's scope (slice 1)
- `Reservation.test.ts` in `@mori/core`: `leaves the notebook listed with its backend, or its id free and no backend` and `leaves the notebook deleted and gone, or listed and deletable`, at each early turn and at the host lock, and `leaves the notebook listed and deletable when the store` refuses or throws (slice 1)
- `reports every variable change before its runtime's end, and none until the next runtime runs`, from `@mori/core/testing/EngineContract`, in both engines, and `reports nothing from a change sample that finishes after its runtime stopped` in `@mori/sql` (slice 1)
- `ends the run of an input whose answer never reached the backend, and keeps the reply`, `drops a run a runtime scheduled once a replacement took over`, and `lets a backend wait, inside a command, for another notebook's command` in `@mori/core` (slice 1)
- `Child.test.ts`: `keeps the records its owner has not applied while they fit`, `counts the UTF-8 bytes of the records its owner has not applied`, and `holds no record larger than its budget, though nothing waits before it` (slice 1)
- `deletes only the file a removed notebook held, though a new notebook took its path`, `deletes a removed notebook's file though its first attempt could not read the file`, `keeps a new notebook's file at the path though the first attempt could not read the old file`, `keeps a file another program wrote at the path after the disk refused the removal`, and `after the first attempt could not read the old file`, in `@mori/js` and, for scratch files, in `@mori/sql`, three of them in `@mori/compose`, and the ledger's contract in `@mori/core`'s `Files.test.ts` (slice 1)
- `removes the file of a removed child once the disk lets it go`, `faults a runtime whose child outgrew its record budget, and runs afresh`, and `runs another notebook's cell that transfers nothing while a value holds the spool` (slice 1)
- `skips nothing of a run cancelled as soon as the notebook hands it over` in both engines (slice 1)
- `hands a follower each later event of its notebook as it is written` and `runs a mutation without a key on each call, keeping no receipt` in `@mori/core` (slice 1)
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
- `keeps a value it already has when its other owner is released meanwhile` (slice 1)
- `indexes a value whose reader left once its file was installed, so releasing it deletes the file` (slice 1)
- `keeps a blob whose deletion failed charged, and deletes it on the next turn` (slice 1)
- `keeps a blob it installed again when a release queued behind it begins` (slice 1)
- `keeps a blob it installs while an interrupted release's deletion finishes` (slice 1)
- `pins a value whose reader left as the disk wrote it, until its owner is released` (slice 1)
- `shares one preparation between starts that arrive while it runs` in `@mori/core` (slice 2)
- `retires the private marimo when its stream resets with an attempt live` (slice 2)
- `answers a cancellation of a sent marimo submission only once its run is cancelled or its process has exited` (slice 2)
- `fails the run and its started cell with the reason when a child runtime ends mid-run` (slice 2)
- `stops the child runtimes the preparation started, and publishes no runtime`, and in `@mori/core`, `cancels a preparation that a stop arrives during, and prepares afresh after its release` (slice 2)
- `publishes an input answered before what its answer led to` in `@mori/core` (slice 2)
- `keeps a cell current past a state update its own thread made after it completed`, and in `@mori/core`, `advances a completed result past an update its own code made, only from the revision just before` (slice 2)
- `has room reserved for it, which goes with what the program left`, and `stops at the room the spool reserved, and gives it back` (slice 2)
- `cancels a run whose engine never answers a read, and runs afterwards`, `ends a run whose engine goes down as it is read`, and `fails the reader of a function with the reason, and leaves the producer alone`

- `LinkLifecycle.integration.test.ts`: `keeps the sample a result read once its link runs again, so a chain can trace it`, `traces a result through the name its link bound before an edit renamed it`, `fails a cold chain of two notebooks at once, saying what to run first`, `fails a link that reads a name from its own notebook`, `ends a link's wait for a busy source at its bound, and follows other links meanwhile`, `names what a source never published once the link's bound passes`, `shows an edited link unresolved under the document that holds the edit`, and `releases the links and engines of a runtime whose engine exited`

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

## 7. Risks and open questions

**Risks.**

- The Python engine relies on marimo behavior beyond the protocol's text: lazy mode from
  `pyproject.toml`, the session rule for stdin, outputs from `_mime_`, and analysis that
  resolves only defined names. The pinned revision, the stdin probe, and the real-marimo
  suite catch drift.
- Two projections per engine double the private notebooks and the analysis work per edit.
  The benchmarks size it, and analysis of unchanged cells is cached by every engine.
- Values change shape at engine boundaries. The JSON contract and `records-v2` refuse what
  they cannot carry exactly, so a pipeline can fail where a looser conversion would run.
- The coordinator keeps a second account of each child's state. Records arrive in log
  order, an attempt ends only on its own child run's completion or the confirmed end of its
  runtime, and the invariants of [6.1](#61-cross-host-semantics) bound divergence.
- The embedded engines share the composite's process. A JavaScript cell that never yields
  ignores its cancellation until a stop terminates its worker, and a shutdown waits for each
  engine's stop to end.
- A child's records wait in its buffer while the coordinator's lock is held, as while an
  admission stages. The buffer holds at most 16 MiB, and a child that outgrows it costs its
  composite runtime, which faults, rather than memory. A single output or console record
  larger than the budget faults the runtime too. The soaks sampled at most two waiting records.
- A backend that waited, inside a command, for a command of its own notebook, directly
  or through other notebooks, would wait forever, since a notebook's commands go one at a
  time. The engines wait on no notebook's commands, and the coordinator waits only on its
  children's.
- A command's backend call runs to its end once decided, so a backend that never answers
  holds its notebook, and the notebook's removal and the host's shutdown wait for the call.
- A store that refuses a deletion is asked again for about a quarter of an hour. After that
  the file stays, and the host logs `mori.store.delete_abandoned`.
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
- Should a client choose the execution policy of a run? A `policy` member on run
  requests would let a client choose `autorun` or `lazy` per composite run.
