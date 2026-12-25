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

`fromRecords` takes an array of records and makes a column of every field, including fields that first appear in a later record. `fromCells` takes named and typed columns and reads each cell by row and column, as an engine with its own result format does. `fromColumns` takes whole columns, as an engine that keeps its tables by column has them. A capture holds each column in the form that suits it: numbers in a `Float64Array`, strings as they are, and other values as their display text beside their JSON for `encoding: "json"` pages. `Rows.textAt` and `Rows.jsonAt` spell one value, and `Rows.buffers` names the memory a worker can hand over without a copy.

A capture holds at most 1,000,000 rows, 2,048 columns, and 128 MiB, with no value over 1 MiB, and throws a `RangeError` past a limit. `Rows.refusal` says so before an engine writes a table nobody can keep. `present` from `@mori/relations/Html` gives an engine both forms of its output: the capture, and an HTML table of the first 50 rows, which names the limit when there is no capture.

`@mori/relations/Text` is the one rule for how a value reads. Tables, JSON outputs, `data_query`, and exports of every engine follow it, so a price of 1234.5678 never reads as 1,234.6, and a time without a zone never gains one.

`Query.query` filters, searches, sorts, and pages a capture, or profiles one column. It remembers the last selection of a capture, so the next page of a sorted table is not sorted again. Numeric column types compare by exact decimal value, and nulls sort last. A page stops at the protocol's 4 MiB page budget.

`@mori/relations/Inline` decodes table media that carries its own rows, such as CSV, TSV, JSON records, and `application/vnd.dataresource+json`, up to 8 MiB. Views use it to page a table output from a host that publishes no relation, stock marimo included.

```ts
import * as Inline from "@mori/relations/Inline";

const inline = Inline.decode({
  mimetype: "text/csv",
  data: "region,revenue\nEU,120.5",
});
inline?.query({ kind: "profile", column: 1 });
```
