# Execution relations

A host that retains the rows behind a table output describes the table inside that output, so a client can page, sort, filter, profile, and export the rows without running the cell again. Every mori host answers these routes through `@mori/core`, whatever engine holds the rows. The [Effect module](../../src/extensions/relations.ts) defines the schemas and `Relations.attach` and `Relations.detach`, and the [stream example](fixtures/notebook-events.sse) shows complete messages.

## Table descriptor

The output's media is a [marimo mimebundle](../../src/Bundle.ts), media type `application/vnd.marimo+mimebundle`, whose data maps media types to representations and keeps metadata under `__metadata__`. The bundle's metadata describes the table under `mori.relation`, beside the HTML or text any client can draw. A bundle in marimo's other shape, `[representations, metadata]`, carries the descriptor in its metadata element. marimo's renderer draws every representation and leaves metadata it does not know alone, so a stock client shows the table's HTML or text unchanged.

```json
{
  "output": {
    "id": "it-1",
    "execution_id": "ex-1",
    "media": {
      "mimetype": "application/vnd.marimo+mimebundle",
      "data": "{\"text/plain\":\"region  revenue\\nEU      120.50\",\"__metadata__\":{\"mori.relation\":{\"revision\":\"r1\",\"columns\":[{\"name\":\"region\",\"type\":\"VARCHAR\"},{\"name\":\"revenue\",\"type\":\"DECIMAL(18,2)\"}],\"rows\":2,\"export\":[\"parquet\"]}}}"
    }
  }
}
```

`revision` names one immutable table: within an execution, the same revision always holds the same rows and columns. `columns` lists each column's display name and engine type, and requests address columns by their zero-based ordinal, since names may repeat or be empty. `rows` counts the retained rows. A host that kept only the leading rows of a larger result sets `truncated: true`, and `rows` then counts the rows it kept. `export` lists the formats `mori.relation.export` writes for this table, and a table without it can be paged and profiled but not exported. A composite notebook lists `parquet` for a table its SQL engine holds and nothing for one its JavaScript engine holds, because only the engine that holds the rows can write them. A client that does not know the key draws the HTML or text. A host that has no media for a table sends its column names and row count as `text/plain`, so every client draws something.

## Lifetime and reset

A table lives exactly as long as the output that shows it, because it is part of that output's record. A new display of the same execution replaces the output with the same `id` and a table with a new `revision`. A display that carries no table, such as plain media or a cleared output, replaces the output without one, and the table ends with it. An execution that leaves retention removes its output and so its table. A client replaces its copy of the output whole, so it never holds a table without the output that shows it, or the other way round, whatever order other records arrive in. A snapshot carries the current output of each retained execution, and a client that receives `reset` discards its records and rebuilds them from the snapshot.

## Query

`mori.relation.query` reads a page or a column profile at a revision.

```http
POST /extensions/mori.relation/notebooks/n1/executions/ex-1/query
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

`mori.relation.export` streams the selected rows as a complete Parquet file with its `Content-Length`. A client offers it for a table whose descriptor lists `parquet` in `export`, on a notebook that advertises the operation. The [export request](fixtures/export-request.json) carries the revision, `format: "parquet"`, and a selection with the page query's `columns`, `sort`, `search`, and `filters`. The host writes the whole file before it sends the first byte.

## Who answers what

The host checks the notebook's permission for the operation before it reads the request, then checks the revision against the execution's current record before the read starts and again once the read returns. The engine reads the rows, so a reply never mixes two revisions.

| Status | Condition                                                                                                   |
| ------ | ----------------------------------------------------------------------------------------------------------- |
| 400    | A malformed query, or a column ordinal outside the record, or a projection or sort key named twice.         |
| 403    | The notebook does not permit the operation.                                                                 |
| 404    | The execution has no retained table.                                                                        |
| 412    | The execution displays another revision. The [problem](fixtures/stale.json) carries the current `revision`. |
| 501    | The host does not offer the operation, or the table's descriptor does not list the format.                  |

A client that receives 412 waits for the output that describes the matching table on its stream and asks again at that revision.

The [conformance tests](conformance/test_relations.py) read a page and a profile of a displayed table, send a stale revision and an unknown column, export a table that lists Parquet and read its rows back with a Parquet reader, and check that a table without it is refused.
