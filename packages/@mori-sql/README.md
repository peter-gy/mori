# @mori/sql

Open a DuckDB or SQLite database as a reactive notebook in any marimo host client. Each table and view has a cell, and foreign keys and direct view reads connect the cells. [Host protocol](../../vendor/host-protocol/README.md) · [DuckDB](https://duckdb.org/docs/stable/) · [SQLite](https://sqlite.org/docs.html)

```ts
import * as Http from "@mori/core/Http";
import { SqlHost } from "@mori/sql";

export function serveDatabase(path: string, token: string) {
  return Http.toWebHandler(SqlHost.layer({ files: [path] }), { token });
}
```

Mount the returned handler with `Http.nodeListener` and call `dispose()` when the server closes. The catalog includes the database filename. Opening its notebook shows the schema, and running a table cell displays its columns, constraints, row count, and up to 100 sample rows. [Serving a notebook](../@mori-core/README.md)

A SQL cell can bind a result for another cell to read. For example, running `totals = mo.sql("SELECT 42 AS revenue")` provides a session view named `totals`. A cell containing `SELECT revenue FROM totals` reruns when `totals` runs. Generated cells open in marimo's SQL and Markdown editors. Set `cellFormat: "raw"` to show generated SQL directly.

Set `onCellChange: "lazy"` to run only the requested cells and the stale cells they read from, leaving the readers' results outdated. A composite host passes a `spool`, through which two cell forms exchange scalars and relations. `rate = mori.load("<handle>")` binds a staged JSON scalar as a parameter or an Arrow table as a relation. `mori.export(threshold)` captures the binding with its native encoding. Without a spool, those forms fail with `spool-unavailable`. [Composite notebooks](../@mori-compose/README.md)

Files open read-only by default. Saving writes notebook edits to `<database>.mori.json`. Set `readWrite: true` to let SQL change the database itself. For an isolated writable copy, use `forkDatabase(notebookId)` on the workspace returned by `SqlHost.make`. Deleting a catalog notebook unregisters it.

SQLite runs queries in a Node.js child process so cancellation can interrupt synchronous queries. Use Node.js 24.16 or a newer release with `node:sqlite` database serialization for in-memory SQLite notebooks. The host checks SQLite's data version every second and compares table contents after a commit. Set `pollIntervalMs: 0` to drive checks explicitly with `checkExternalChanges()`. [Node.js SQLite API](https://nodejs.org/api/sqlite.html)

`mori.value.read` reads a named binding under its database session lock. Request
`/api/marimo/v1/notebooks/{id}/value` with the variable's `name`,
`execution_id`, and `update`. A parameter returns JSON. A relation returns an
Arrow IPC stream containing its rows, including rows beyond the display
preview. The response identifies the sample with its capture time and SHA-256
digest. A changed revision returns 412.

DuckDB relations can transfer integers through 64 bits as well as floating-point,
decimal, boolean, text, enum, date, microsecond timestamp, and binary columns. Lists, arrays, and
structs can contain fields of those types. For a `HUGEINT` or `TIMESTAMP_NS`
column, cast to `VARCHAR` when the consumer can use text and needs all digits.

```sql
SELECT CAST(large_id AS VARCHAR) AS large_id, CAST(observed_at AS VARCHAR) AS observed_at
FROM measurements
```
