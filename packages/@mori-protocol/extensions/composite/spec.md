# Composite notebook state

A composite host publishes three objects for each composite notebook. `mori.composite`
reports the engines a document revision uses. `mori.links` reports the notebook's link
cells, the samples they hold, and where each sample derives from. `mori.segment` reports
one step of a run's plan. The [Effect module](../../src/extensions/composite.ts) defines
their schemas, and the [stream example](fixtures/notebook-events.sse) shows complete
messages.

| Object           | Streams            | Identity            | Removal                                               |
| ---------------- | ------------------ | ------------------- | ----------------------------------------------------- |
| `mori.composite` | catalog, notebook  | one per notebook    | with the notebook                                     |
| `mori.links`     | notebook           | one per notebook    | with the notebook                                     |
| `mori.segment`   | notebook, with run | `id` within its run | `mori.segment.removed` when the host releases the run |

## Engines

`mori.composite` names the notebook, the `document_etag` whose engine markers it describes,
and the status of each engine those markers select. The host publishes a new record in
full when an engine changes status or an edit changes the set of engines. A launcher reads
the catalog stream to show each notebook's engines without opening its notebook stream.

## Links

`mori.links` names the notebook, the `document_etag` whose link cells it describes, and
`host`, the instance of the composite host. The host mints `host` when it starts, as it
mints notebook ids, so a restarted host publishes a new one. Each entry of `links` is keyed
by link cell id and carries the cell's locator, the grant it reads under, the resolved
source notebook, a status, and per local name its source name, state, freshness, and
samples.

A link resolves its locator to a source notebook when it attaches. Ancestry identifies that
notebook by its id, and the resolved path stays a label for people.

Each sample carries the local revision it bound, the source revision it read, its digest,
how and when the source captured it, and its provenance:

- `ancestry` lists the source bindings the sampled revision derives from. A binding is a
  variable and the cell that bound it, identified by `host`, `notebook_id`, `cell_id`, and
  `name`. `host` is the source's `mori.links` instance, or null for a source host that
  publishes none, such as a SQL, JavaScript, or stock marimo host. `locator` is the
  absolute path the link resolved, for display.
- `depth` counts the links the revision crossed, one for a terminal source.

The reader traces provenance from the execution that bound the sampled revision through
the revisions that execution recorded in `depends_on`, then theirs. A revision a composite
source's link cell bound contributes the ancestry and depth published with that sample.
Two names imported through one link cell keep separate ancestry. A reader waits for the
source to publish the provenance of a revision before it commits a sample of it.

A sample whose ancestry contains the reader's own binding of that name, or a binding of a
cell that reads it, would feed the notebook its own output. The host refuses the sample and
reports the link `cyclic` with a `message` that names the cell. A link cell that is running
fails with `link-cycle`, and an update publishes nothing, so the previous sample stays. A
sample deeper than the host's limit is refused the same way.

The newest sample of a name is last. Older samples stay while a retained execution read
their local revision, so a client can show the exact sample any result read.

## Lifetime and reset

A record replaces the previous record of the same kind in full. A snapshot carries the
latest `mori.composite` and `mori.links` only when their `document_etag` matches the
notebook's document. A client that receives `reset` discards both and
rebuilds them from the snapshot that follows, which carries the current samples with their
provenance.

Stopping the runtime releases every link's binding, and the next record reports each link
cell unresolved with no samples until it runs again. A host that restarts
publishes a new `host` and new notebook ids, so ancestry it published earlier names
bindings no longer served.

`mori.segment` follows its run. A stream filtered by `run_id` carries the run's segments,
a snapshot rebuilds them while the host holds the run, and `mori.segment.removed` follows
when it releases the run.
