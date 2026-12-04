# Execution relations

A host that retains the rows behind a table output publishes `mori.relation` beside the output, so a client can page, sort, filter, profile, and export the rows without running the cell again. Every mori host answers these routes through `@mori/core`, whatever engine holds the rows. The [Effect module](../../src/features/relations.ts) defines the schemas, and the [stream example](fixtures/notebook-events.sse) shows complete messages.

| Object          | Streams  | Identity                           | Removal                                                                                   |
| --------------- | -------- | ---------------------------------- | ----------------------------------------------------------------------------------------- |
| `mori.relation` | notebook | the `id` of the execution's output | `mori.relation.removed` when the output loses its table or the execution leaves retention |

## Record

```json
{
  "id": "it-1",
  "execution_id": "ex-1",
  "revision": "r1",
  "columns": [
    { "name": "region", "type": "VARCHAR" },
    { "name": "revenue", "type": "DECIMAL(18,2)" }
  ],
  "rows": 2
}
```

`id` is the id of the execution's `output` item, so a client pairs the table with the output it describes. `revision` names one immutable table: within an execution, the same revision always holds the same rows and columns. `columns` lists each column's display name and engine type, and requests address columns by their zero-based ordinal, since names may repeat or be empty. `rows` counts the retained rows. A host that kept only the leading rows of a larger result sets `truncated: true`, and `rows` then counts the rows it kept.

## Lifetime and reset

A client draws between any two events, so a host publishes `mori.relation` before the `output` it describes, and sends `mori.relation.removed` after the `output` that replaces the table. A client then never shows an output that carries a table without it. A new display of the same execution publishes a new record with the same `id` and a new `revision`. A display that carries no table, such as plain media or a cleared output, sends `mori.relation.removed`, and so does an execution that leaves retention, just before its `execution.removed`. A snapshot carries the current record of each retained execution. A client that receives `reset` discards its records and rebuilds them from the snapshot. Select `execution` with `mori.relation` in a `kinds` filter, because a record names its execution.

## Query

`mori.relation.query` reads a page or a column profile at a revision.

```http
POST /notebooks/n1/executions/ex-1/relation/query
Content-Type: application/json

{"revision":"r1","query":{"kind":"page","offset":0,"limit":100,"sort":[{"column":1,"direction":"desc"}]}}
```

The [page request](fixtures/page-request.json) answers a [page](fixtures/page.json), and the [profile request](fixtures/profile-request.json) a [profile](fixtures/profile.json). Both queries apply the same selection before they count:

- `search` keeps rows where some cell's display text contains the term, ignoring case.
- `filters` all hold. `is_null` and `not_null` test for null. `contains` tests display text, ignoring case. The comparisons `eq`, `ne`, `lt`, `lte`, `gt`, and `gte` compare numeric columns by exact decimal value, so `gt 1.5` on an integer column keeps 2 and above and `eq 1.5` keeps nothing, and other columns in the engine's order for their type. A null cell fails every comparison.
- `sort` orders by its keys in turn, and nulls sort last in both directions.

A page holds at most `limit` rows from `offset` and at most 4 MiB of row data, counting each row as the UTF-8 length of its JSON array. It ends before the row that would pass the budget and holds at least one row while `offset` is below `total`. Read the next rows at `offset + rows.length`. `columns` projects and orders the returned cells. Cells are display text or null. With `encoding: "json"`, a host that supports it echoes the encoding and each non-null cell is one JSON value.

A profile summarizes one column over the selected rows: the count of rows, distinct values, and nulls, the least and greatest values, the most frequent values, and for a numeric column up to 100 ordered bins.

## Export

`mori.relation.export` streams the selected rows as a complete Parquet file with its `Content-Length`. The [export request](fixtures/export-request.json) carries the revision, `format: "parquet"`, and a selection with the page query's `columns`, `sort`, `search`, and `filters`. The host writes the whole file before it sends the first byte.

## Who answers what

The host checks the notebook's permission for the operation before it reads the request, then checks the revision against the execution's current record before the read starts and again once the read returns. The engine reads the rows, so a reply never mixes two revisions.

| Status | Condition                                                                                                   |
| ------ | ----------------------------------------------------------------------------------------------------------- |
| 400    | A malformed query, or a column ordinal outside the record, or a projection or sort key named twice.         |
| 403    | The notebook does not permit the operation.                                                                 |
| 404    | The execution has no retained table.                                                                        |
| 412    | The execution displays another revision. The [problem](fixtures/stale.json) carries the current `revision`. |
| 501    | The host does not offer the operation.                                                                      |

A client that receives 412 waits for the matching `mori.relation` record on its stream and asks again at that revision.
