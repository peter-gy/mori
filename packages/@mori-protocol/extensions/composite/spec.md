# Composite notebook state

A composite host publishes three objects for each composite notebook. `mori.composite`
tells a launcher the engines a document uses. `mori.links` reports the notebook's link
cells, the samples they hold, and where each sample derives from. `mori.segment` reports
one step of a run's plan. The [Effect module](../../src/extensions/composite.ts) defines
their schemas. The [catalog](fixtures/catalog-events.sse) and
[notebook](fixtures/notebook-events.sse) stream examples show complete messages.

| Object           | Streams            | Identity            | Removal                                               |
| ---------------- | ------------------ | ------------------- | ----------------------------------------------------- |
| `mori.composite` | catalog            | the notebook's `id` | `mori.composite.removed` when the notebook is removed |
| `mori.links`     | notebook           | one per notebook    | with the notebook                                     |
| `mori.segment`   | notebook, with run | `id` within its run | `mori.segment.removed` when the host releases the run |

MUST, SHOULD, and MAY have the meanings of [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

## Engines

`mori.composite` names the notebook, the `document_etag` whose cells it describes, and in
`engines` the kind of each engine the cells belong to, once each, in the order of the cells.
The host MUST publish a new record in full for each document revision. A launcher MAY read it
to show each notebook's engines without opening its notebook stream. On the notebook stream,
[`mori.syntax`](../syntax/spec.md) names the engine of each cell, and `engines` MUST list the
same kinds.

The notebook's one `runtime` stands for the engines it started, so the record does not say
whether one runs. An engine that is not on the machine is an error in the `analysis` of its
cells. One that cannot start fails the runtime, or the cells of the run that needed it, with
the reason.

## Links

`mori.links` names the notebook, the `document_etag` whose link cells it describes, and
`host_id`, the instance of the composite host. The host MUST mint a new `host_id` each time
it starts, as it mints notebook ids. Each entry of `links` is keyed by link cell id and
carries the cell's locator, the grant it reads under, the resolved source notebook, a
status, and per local name its source name, state, freshness, and samples.

An entry MUST describe the code its cell holds in the document the record names. A cell
whose link ran other code is `unresolved`, with no grant and no notebook, until it runs
again.

A link resolves its locator to a source notebook when it attaches. Ancestry identifies that
notebook by its id, and the resolved path stays a label for people.

Each sample carries the local revision it bound, the source revision it read, its digest,
how and when the source captured it, and its provenance:

- `ancestry` lists the source bindings the sampled revision derives from. A binding is a
  variable and the cell that bound it, identified by `host_id`, `notebook_id`, `cell_id`,
  and `name`. `host_id` is the source's `mori.links` instance, or null for a source host
  that publishes none, such as a SQL, JavaScript, or stock marimo host. `locator` is the
  absolute path the link resolved, for display.
- `depth` counts the links the revision crossed, one for a terminal source.

The reader traces provenance from the execution that bound the sampled revision through
the revisions that execution recorded in `depends_on`, then theirs. A revision a composite
source's link cell bound contributes the ancestry and depth published with that sample.
Two names imported through one link cell MUST keep separate ancestry.

The newest sample of a name MUST be last. The host MUST keep publishing an older sample
while a retained execution read its local revision or the name still holds it, whether the
link cell ran again or was edited since. A name an edited cell no longer binds keeps its
entry for as long as such a sample stays. So a client can show the exact sample any result
read, and a composite that links this one can trace the result. The sample's bytes stay
readable while the host retains the execution that bound them.

### Waits and cycles

A reader MUST NOT commit a sample before the source has published its provenance. Each wait
of a link on its source MUST end: with what the link waited for, with the source's stream,
or at a bound the host sets. A link that gives up SHOULD fail with an error that names the
source and what the source had not done.

Two composites on one host can link each other. When a link needs its source to run while
the source waits, directly or through other notebooks, for the link's own notebook, the
host MUST fail the link at once, unless the source already binds every name. The error
SHOULD say which notebook waits for which and what to run first.

A sample whose ancestry contains the reader's own binding of that name, or a binding of a
cell that reads it, would feed the notebook its own output. The host MUST refuse the sample
and report the link `cyclic` with a `message` that names the cell. A link cell that is
running fails with `link-cycle`, and an update publishes nothing, so the previous sample
stays. A sample deeper than the host's limit MUST be refused the same way.

## Segments

`mori.segment` names its run, the engine that evaluates it or null when nothing does, its public executions in plan
order, and the values it read from other engines. The host MUST publish every segment of a
run once it planned the run, and again when it adds an execution or an input changes.

How far a segment is and how it ended follow from the executions it names, so the record
does not say so. A client derives them:

| A segment is | When of its executions              | Times and outcome                                                                                                                                         |
| ------------ | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| queued       | none started, and not all completed |                                                                                                                                                           |
| running      | one started, and not all completed  | It began when the first of them started.                                                                                                                  |
| completed    | all completed                       | It ended when the last one did, `cancelled` if one was cancelled, or else `failed` if one failed, and `succeeded` otherwise, skipped executions included. |

An execution can complete without having started, with `started_at` null, so a completed
segment whose executions all did never began. It is `failed` when one of its cells has an
error in the analysis or its engine could not start, and `cancelled` when the run never
reached it. The work before the first execution starts, which hands values from one engine
to the other, is in `inputs`: `capture_ms` and `materialize_ms` say how long each value took.

The host keeps the latest execution of each cell, so a segment of an earlier run can name
executions that are gone. Each of those completed. A client MUST NOT call such a segment
succeeded unless its run did, since a missing execution may have failed.

## Lifetime and reset

A record replaces the previous record of the same kind in full. A catalog snapshot carries
the latest `mori.composite` and a notebook snapshot the latest `mori.links`, as it carries the
latest `analysis`, and either MAY describe an earlier document than the notebook's own. A client MUST compare `document_etag`
with the notebook's document before it reads a record as a description of the current cells.
A client that receives `reset` MUST discard the record that stream carried and rebuild it
from the snapshot that follows. A notebook's carries the current samples with their
provenance.

When a composite notebook is removed, the host MUST send `mori.composite.removed` before
`notebook.removed`, so a catalog stream filtered to `mori.composite` drops the record too.

A runtime that stops or fails releases every link's binding. The host MUST then report each
link cell `unresolved` with no samples until it runs again. A host that restarts publishes a
new `host_id` and new notebook ids, so ancestry it published earlier names bindings no
longer served.

`mori.segment` follows its run. A stream filtered by `run_id` carries the run's segments,
a snapshot rebuilds them while the host holds the run, and the host MUST send
`mori.segment.removed` when it releases the run.

## Tests

The [schema tests](../../tests/Composite.test.ts) decode the stream example. Against a composite host,
[LinkLifecycle](../../../@mori-compose/tests/LinkLifecycle.integration.test.ts) covers edited
links, retained samples, bounded waits, and the records of a failed runtime,
[Chains](../../../@mori-compose/tests/Chains.integration.test.ts) covers ancestry, depth, and
refused samples, and [Segments](../../../@mori-compose/tests/Segments.integration.test.ts)
covers what a segment names, when it is published, and its removal.
[Composite.test.ts](../../../@mori-view/tests/Composite.test.ts) in `@mori/view` covers the
comparison a client makes and what it derives for a segment.
