# @mori/relations

`@mori/relations` captures a table's rows in memory and answers the [relation queries](../@mori-protocol/extensions/relations/spec.md#query) of the `mori.relation` extension over them, so a host without a database engine can serve table pages and profiles.

```ts
import * as Rows from "@mori/relations";
import * as Query from "@mori/relations/Query";

const table = Rows.fromRecords([
  { region: "EU", revenue: 120.5 },
  { region: "US", revenue: 98 },
]);

Query.query(table, {
  kind: "page",
  offset: 0,
  limit: 10,
  sort: [{ column: 1, direction: "desc" }],
});
// { kind: "page", offset: 0, total: 2, rows: [["EU", "120.5"], ["US", "98"]] }
```

`fromRecords` takes an array of records and makes a column of every field, including fields that first appear in a later record. `fromCells` takes named and typed columns and reads each cell by row and column, as an engine with its own result format does. Both store each cell as display text or null, beside the cell's JSON value for `encoding: "json"` pages. A capture holds at most 1,000,000 rows, 2,048 columns, 2,000,000 cells, and 32 MiB of text, with no value over 1 MiB, and throws a `RangeError` past a limit. The JavaScript host catches it and leaves the output without a relation.

`@mori/relations/Text` is the one rule for how a value reads. Tables, JSON outputs, `data_query`, and exports of every engine follow it, so a price of 1234.5678 never reads as 1,234.6, and a time without a zone never gains one.

`Query.query` filters, searches, sorts, and pages a capture, or profiles one column. Numeric column types compare by exact decimal value, and nulls sort last. A page stops at the protocol's 4 MiB page budget.

`@mori/relations/Inline` decodes table media that carries its own rows, such as CSV, TSV, JSON records, and `application/vnd.dataresource+json`, up to 8 MiB. Views use it to page a table output from a host that publishes no relation, stock marimo included.

```ts
import * as Inline from "@mori/relations/Inline";

const inline = Inline.decode({
  mimetype: "text/csv",
  data: "region,revenue\nEU,120.5",
});
inline?.query({ kind: "profile", column: 1 });
```
