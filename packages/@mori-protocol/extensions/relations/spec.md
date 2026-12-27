# Execution relations

A host that retains the rows behind a table output describes the table inside that output, so a client can page, sort, filter, profile, and export the rows without running the cell again.

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/relations.ts) defines the schemas and `Relations.attach` and `Relations.detach`, and the [stream example](fixtures/notebook-events.sse) shows complete messages.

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

- `revision` names one immutable table. Within an execution, the same revision always holds the same rows and columns.
- `columns` lists each column's display name and engine type. Requests address columns by zero-based ordinal, because names may repeat or be empty.
- `rows` MUST count the rows the host retained. When it retained only the leading rows of a larger result, it sets `truncated: true`.
- `since_run` says that the relation behind the rows is no longer as the run read it: `changed`, or `may-have-changed` when the host cannot tell. A cell that defines a table and shows it stays current when another cell writes to the table, so the host SHOULD set the field then, and drop it when the change is undone. It republishes the output with the same `revision`, because the rows stay those of the run. A client that draws the table SHOULD say so beside it.
- `export` lists what `mori.relation.export` writes for this table: `parquet` for a file with its rows, and `sql` for the query that selects them from their source again. Only the engine that holds a table can write it, so a composite notebook lists what the engine of the cell does: `parquet` for each query of its SQL engine, and neither for a table its JavaScript engine holds. The SQL engine adds `sql` when it can tell which tables and views the query reads, so it leaves it out for `SELECT * FROM range(3)` and for a query that calls `random()`. A client offers what the table lists.

The output MUST carry HTML or text beside the descriptor, so a client that does not know `mori.relation` draws something. `Relations.attach` writes the column names and row count as `text/plain` for a table without media.

## Lifetime and reset

The table is part of the output's record and lives exactly as long as that output. A new display of the same execution replaces the output under the same `id`, with a new `revision` or with no table. An execution that leaves retention takes its output and table along.

A client MUST replace its copy of an output whole. It then never holds a table without the output that shows it, whatever order other records arrive in. On `reset` it discards its records and rebuilds them from the snapshot, which carries the current output of each retained execution.

## Query

`mori.relation.query` reads a page or a column profile at a revision.

```http
POST /extensions/mori.relation/notebooks/n1/executions/ex-1/query
Content-Type: application/json

{"revision":"r1","query":{"kind":"page","offset":0,"limit":100,"sort":[{"column":1,"direction":"desc"}]}}
```

The [page request](fixtures/page-request.json) answers a [page](fixtures/page.json), and the [profile request](fixtures/profile-request.json) a [profile](fixtures/profile.json). Both apply the same selection before they count:

- `search` MUST keep the rows where some cell's display text contains the term, ignoring case.
- A row MUST meet every entry of `filters`. `is_null` and `not_null` test for null. `contains` tests display text, ignoring case. The comparisons `eq`, `ne`, `lt`, `lte`, `gt`, and `gte` compare numeric columns by exact decimal value, so `gt 1.5` on an integer column keeps 2 and above and `eq 1.5` keeps nothing, and other columns in the engine's order for their type. A null cell MUST fail every comparison.
- `sort` orders by its keys in turn. Nulls MUST come last in both directions.

A page MUST hold at most `limit` rows from `offset` and at most 4 MiB of row data, counting each row as the UTF-8 length of its JSON array. It ends before the row that would pass the budget, and MUST hold at least one row while `offset` is below `total`. A client reads the next rows at `offset + rows.length`. `columns` projects and orders the returned cells. Cells are display text or null. A number reads with every digit, a time without a zone as `2026-01-02 03:04:05.678`, an instant in UTC as `2026-01-02T03:04:05.678Z`, and bytes as `0x61ff`, whatever the engine, as [`@mori/relations/Text`](../../../@mori-relations/src/Text.ts) spells them. With `encoding: "json"`, a host that supports it echoes the encoding and each non-null cell is one JSON value.

A profile summarizes one column over the selected rows: the count of rows, distinct values, and nulls, the least and greatest values, the most frequent values, and for a numeric column up to 100 ordered bins.

## Export

`mori.relation.export` writes the selected rows in one of the table's formats, on a notebook that advertises the operation. The [export request](fixtures/export-request.json) carries the revision, the `format`, and a selection with the page query's `columns`, `sort`, `search`, and `filters`. The host MUST write the whole answer before it sends the first byte, so a failed export is a problem and never a cut-off file. An export MUST leave the notebook unchanged.

| Format    | `Content-Type`                   | Answer                                                                           |
| --------- | -------------------------------- | -------------------------------------------------------------------------------- |
| `parquet` | `application/vnd.apache.parquet` | A complete Parquet file with its `Content-Length`                                |
| `sql`     | `application/sql`                | The text of a query, which a new cell of the engine that shows the table can run |

The query reads the table's source as it is when the query runs, and covers all of its rows, also those past the end of a truncated table. Once the source is no longer what the table was read from, as after a restart, the host MUST answer 409 with the reason. The rows themselves can still be exported as `parquet`.

## Who answers what

The host MUST check the notebook's permission before it reads the request. It checks the revision against the execution's current output before the read starts and again once it returns, so a reply describes the revision the request names.

| Status | Problem                 | Condition                                                                                                   |
| ------ | ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| 400    | `invalid-request`       | A malformed query, a column ordinal outside the table, or a projection or sort key named twice.             |
| 403    | `forbidden`             | The host offers the operation and this notebook does not permit it.                                         |
| 404    | `not-found`             | No such notebook or execution, or the execution shows no table.                                             |
| 409    | `conflict`              | The query of a `sql` export would not select these rows any more. The `detail` says why.                    |
| 412    | `mori:stale-relation`   | The execution shows another revision. The [problem](fixtures/stale.json) MUST carry the current `revision`. |
| 501    | `unsupported-operation` | The host does not offer the operation, or the table's descriptor does not list the format.                  |

A client that receives 412 waits for the output that describes the matching table on its stream and asks again at that revision.

The [conformance tests](conformance/test_relations.py) hold a host to these requirements, and the [record tests](../../../@mori-core/tests/WholeRecords.test.ts) replace outputs whole in every order.
