# @mori/sql

Open a DuckDB or SQLite database as a reactive document in any marimo host client. Each table and view has a cell, and foreign keys and direct view reads connect the cells. [Host protocol](../../vendor/host-protocol/README.md) · [DuckDB](https://duckdb.org/docs/stable/) · [SQLite](https://sqlite.org/docs.html)

```ts
import * as Http from "@mori/core/Http";
import { make } from "@mori/sql/host";

export function serveDatabase(path: string, token: string) {
  return Http.toWebHandler(make().host({ root: path }), { token });
}
```

`@mori/sql` declares the engine and `@mori/sql/host` runs it. `make(settings)` takes the read-write, import, engine, and cell format settings, and its host serves the file or directory `root` names. `Workspace.layer` builds the same host from a list of files and a polling interval. The host serves the `mori.sql` and `mori.files` extensions through `Features.sql` and `Features.files`. Another host can serve them too by passing them to `Host.make` and giving its backends a `Features.SqlEngine` in `services`, as the composite host does to forward Selection SQL from its SQL cells.

Mount the returned handler with `Http.nodeListener` and call `dispose()` when the server closes. The catalog includes the database filename. Opening its document shows the schema, and running a table cell displays its columns, constraints, row count, and up to 100 sample rows. [Serving a document](../@mori-core/README.md)

A SQL cell can bind a result for another cell to read. For example, running `totals = mo.sql("SELECT 42 AS revenue")` provides a session view named `totals`. A cell containing `SELECT revenue FROM totals` reruns when `totals` runs. Generated cells open in marimo's SQL and Markdown editors. Set `cellFormat: "raw"` to show generated SQL directly.

Set `onCellChange: "lazy"` to run only the requested cells and the stale cells they read from, leaving the readers' results outdated. A composite host passes a `spool`, through which two cell forms exchange scalars and relations. `rate = mori.load("<handle>")` binds a staged JSON scalar as a parameter or an Arrow table as a relation. `mori.export(threshold)` captures the binding with its native encoding. Without a spool, those forms fail with `spool-unavailable`. [Composite documents](../@mori-compose/README.md)

Files open read-only by default. Saving writes document edits to `<database>.mori.json`. Set `readWrite: true` to let SQL change the database itself. For an isolated writable copy of a database, use `forkDatabase(notebookId)` on the workspace returned by `Workspace.make`.

Choose **New document** to write queries in a scratch document with its own in-memory database. Set `scratchEngine: "sqlite"` to use SQLite for scratch documents. The default is DuckDB, regardless of which databases the workspace serves. In a project directory the scratch document’s path stores its cells and settings. Restart the host with the same scratch engine to reopen those documents. Each scratch database starts empty after a host restart. A workspace serving a single database accepts named scratch documents in memory for the lifetime of the host.

Open a listed database document to query that database and save the document to its sidecar. Rename and delete apply to scratch documents. Database and imported data files keep their paths.

`FileHost.examples(directory, implementation.examples)` writes the databases that `mori demo` serves: `ecommerce_analytics.duckdb`, `city_bikes.duckdb`, and `research_graph.sqlite`. Each comes with a sidecar whose Markdown, parameter, and query cells explore it, so opening one shows a document ready to run.

## Temporary relations

The catalog includes temporary tables and views from the active SQL execution connection under the `temp` schema. Stop or restart the document's runtime to clear them.

Cancelling a DuckDB cell keeps its session. A running SQLite statement stops only with the process that runs it, so cancelling a SQLite cell ends the session and the next cell starts a new one. The new session restores the committed temporary views, which include the results other cells read by name. Everything the database committed is still there, also in a scratch document, whose database is a private file in the temporary directory. That file belongs to several processes, so `PRAGMA journal_mode` and `PRAGMA locking_mode` succeed there and change nothing. It loses temporary tables and triggers, `PRAGMA` settings, and the work of an open transaction. Mori unbinds the names whose cells made those tables or ran inside that transaction, so the results that read them become outdated, and running a cell that needs one runs its source cell again. Run a cell that sets a `PRAGMA` again after such a cancellation. Results stored in the database file stay current.

Choosing a relation in the **Database** pane reads its rows and column profiles through the catalog. Reads of persistent relations run beside a running cell on their own connection and see the database's committed state. A DuckDB read opens a new connection in a read transaction. In SQLite, reads of a database file, a join document's attachments, or a scratch document's `main` schema run in a separate reader process, and cancelling one stops that process at once. A `temp` relation exists only on the session connection, so its reads wait for the running cell and then run there. While a cell runs, the Database pane lists the temp relations from before the run. A cancelled read of a `temp` relation leaves the session as it is and finishes before the document's next query starts. A client that leaves during `mori.value.read` ends that read within a few thousand rows. **Interrupt** stops either one at once, at the cost of the session.

## Changes and transactions

A cell or scratch query that changes a table outdates the results that read it, whether it succeeds, fails, or is cancelled. A cell of several statements that change the database runs in a transaction of its own, so a failure undoes all of them and leaves other results current. The exceptions are the statements that keep work by design. A cell that runs `COMMIT` before it fails has changed the database, and so has a SQLite `INSERT OR FAIL` that stored rows before the one it refused. For SQLite, Mori asks the engine which tables a statement wrote, so changes made by triggers and `ON DELETE CASCADE` count as well.

A cell can also leave a transaction open with `BEGIN`, and later cells then run inside it. Their results stay current when a later cell runs `COMMIT`. When the transaction is rolled back, or the session ends with it open, Mori unbinds the names those cells bound and outdates the results that read what changed. `ROLLBACK TO` a SQLite savepoint does the same for the cells that ran since the savepoint.

A cell that creates a table shows its rows as they were when the cell ran, and stays current when another cell changes them, as in any marimo host. Its table then says that it has changed since the run, or that it may have when Mori cannot tell. A rollback that undoes the change takes that back.

In DuckDB an error or a cancellation inside an open transaction aborts it, and every statement fails until a cell runs `ROLLBACK`. A cell that runs `COMMIT` at that point fails too, because DuckDB rolls the transaction back. A read of a `temp` relation from the **Database** pane or another client runs inside the same transaction, so a read that fails, as on a value it cannot convert, aborts it as well. The results that read its changes become outdated at once. A client that leaves a read keeps the transaction, and the read ends with its next rows. DuckDB can stop a longer read only by aborting the transaction. So while one is open, the **Database** pane shows the rows of temporary tables without sorting, filtering, or profiles, and no temporary views. A run that waits for a read says so, and **Interrupt** ends the read together with the transaction.

A statement such as `SET TimeZone`, `SET VARIABLE`, `USE`, or SQLite's `PRAGMA case_sensitive_like` changes what other queries answer, so it outdates every result of the session. A change of a macro outdates the results that call it.

## Data sources

Pass a CSV, TSV, JSON, NDJSON, or Parquet path in `files`, or let `directory` discover sources directly inside a directory. Each tabular file becomes a document with a read-only table named `data`. The host materializes a new database when it opens the source and saves document edits beside the source as `<filename>.mori.json`.

Set `dataEngine: "sqlite"` to query tabular data in SQLite. SQLite stores integers, floating-point values, and binary data in native columns. Dates, decimals, nested values, and integers wider than signed 64 bits are stored as text. `dataEngine` defaults to the scratch engine, which is DuckDB by default. Database files open in their original engines.

Set `allowImport: true` on a rooted SQL project to expose `mori.files.import`. Send up to 16 MiB as `application/octet-stream` to `POST /api/marimo/v1/extensions/mori.files/projects/{project_id}?filename={filename}`. The response contains the registered notebook. Send the same filename, bytes, and `Idempotency-Key` to retry within the host's receipt window. Uploads stay in `.mori-imports` under the project root and open read-only. When exporting a database for upload, checkpoint and close it to include changes that may be in its write-ahead log. [Browser walkthrough](../../apps/@mori-cli/README.md#open-data)

## Join data

**Join data** creates a scratch document with two read-only attachments from one SQL project. The picker lists database and tabular documents registered by `files`, directory discovery, or browser import. Choose two different sources served by the same engine. The Database pane shows each source's relations and their quoted SQL names. DuckDB names include the catalog alias and native schema, such as `"source_1"."main"."orders"`. SQLite uses the database alias as its schema, such as `"source_1"."orders"`. [Workbench example](../../apps/@mori-cli/README.md#join-project-data)

Native database files attach directly under the engine's normal transaction and file-locking rules. A SQLite join reads the source's committed writes, including writes from its own read-write document. A DuckDB database served with `readWrite: true` is not a join source, because a second DuckDB instance that attaches the file keeps reading the state it opened and misses later commits. Serve the database read-only to join it. An uploaded database attaches the copy stored in the project's `.mori-imports` directory. Each tabular source attaches its existing `data` snapshot, materialized when Mori opened the source. Restart the SQL host to materialize changes to the original tabular file. Each SQL result captures rows at execution time. Rerun a query to read current rows from the attached databases.

The attachments have fixed aliases for the document's lifetime. The document survives browser reconnection and runtime restart while the host is running. Stop the runtime, then delete the scratch document to close its attachments. Host restart ends the scratch document and its attachments.

`GET /api/marimo/v1/extensions/mori.sql/projects/{project_id}/sources` lists eligible source notebook IDs, their engines, and their storage modes. Send the selected IDs as `{ "left": "...", "right": "..." }` with an `Idempotency-Key` to `POST /api/marimo/v1/extensions/mori.sql/projects/{project_id}/join`.

## Retained results

A SQL host retains each displayed result so the viewer can page, sort, filter, profile, and export it without rerunning the query. A result keeps its first 1,000,000 rows and stops growing once its stored copy passes about 256 MiB. When a longer result stops early, its `mori.relation` record carries `truncated: true` and `rows` counts the retained rows. The cell then reads **First 1,000,000 rows of a larger result**, or the retained count for a byte-bound result. Sorts, filters, profiles, and exports cover the retained rows. Selection SQL replays the source query, so it covers every row. A read of an older revision returns 412.

Pages, profiles, and exports of retained results run beside a running cell and beside each other, because each result's stored copy never changes. SQLite serves pages and profiles from one reader process and exports from another, so a long export leaves scrolling responsive. Selection SQL checks the source against the session's definitions, so it waits for the running cell. The generated query is plain SQL for its engine, with one exception. A search or a `contains` filter in SQLite calls `mori_contains`, which matches the text the viewer shows in any script's upper and lower case. Mori registers that function on its own connections, and SQLite has no built-in equal to it for use elsewhere.

## Parquet export

Choose **Export → Parquet** in a DuckDB or SQLite result. The export reads the
retained execution and applies the viewer's search, filters, sort, and visible
columns. DuckDB writes the completed file before the host starts streaming it. A
quoted column label retains its characters. For duplicate labels, DuckDB assigns
suffixes such as `_1` so Parquet readers can address each column.

DuckDB uses native Parquet types where they preserve the value. It writes
`HUGEINT`, `UHUGEINT`, `INTERVAL`, and `TIME WITH TIME ZONE` as text to
preserve all digits, components, or the original offset. A compound column
containing one of those types is written as DuckDB's text representation.
`BIGNUM`, `BIT`, and `ENUM` also read back as text. Decimal and nanosecond
timestamp columns retain their precision.

SQLite does not enforce declared types, so Mori chooses a Parquet type for each
column from the values in the selected rows. Integer, real, text, and blob
values become `BIGINT`, `DOUBLE`, `VARCHAR`, and `BLOB`, respectively. Integers
and reals in one column become `DOUBLE` while every integer is within ±2⁵³,
where a double is exact. Any other mixture becomes a struct with `integer`,
`real`, `text`, and `blob` fields, and each value fills the field of its
storage class. A SQL null remains null. For an empty or all-null column, the SQL
result's declared or inferred type supplies the schema. Other empty or all-null
columns use `VARCHAR`.

## SQLite execution

SQLite runs queries in a Node.js child process so cancellation can interrupt synchronous queries. Use Node.js 24.16 or a newer release. The host checks SQLite's data version every second, and when another program committed, it compares the contents of each table with those of the last check. A table with more than 4,096 rows or 4 MiB is not compared, so any commit of another program outdates the results that read it. Set `pollIntervalMs: 0` to drive checks explicitly with `checkExternalChanges()`. [Node.js SQLite API](https://nodejs.org/api/sqlite.html)

`mori.value.read` reads a named binding under its database session lock. Request
`/api/marimo/v1/extensions/mori.value/notebooks/{id}/value` with the variable's `name`,
`execution_id`, and `update`. A parameter returns JSON. A relation returns an
Arrow IPC stream containing its rows, including rows beyond the display
preview. The response identifies the sample with its capture time and SHA-256
digest. A changed revision returns 412.

DuckDB relations can transfer integers through 64 bits as well as floating-point,
decimal, boolean, text, enum, date, microsecond timestamp, and binary columns. Lists, arrays, and
structs can contain fields of those types. For a `HUGEINT` or `TIMESTAMP_NS`
column, cast to `VARCHAR` when the consumer can use text and needs all digits.

A SQLite relation follows the [Parquet rules](#parquet-export), so a `DATE` column
that holds text transfers as text and a mixed column as a struct. A cell in another
engine that imports a mixed column asks for a cast to one type first. A table
imported into SQLite keeps integers, reals, text, and blobs. Its dates,
timestamps, decimals, and integers past 64 signed bits arrive as text.

A `TIMESTAMP` transfers as a clock time without a zone and a `TIMESTAMP WITH TIME ZONE`
as an instant, which reads in UTC whatever the session's zone is. A DuckDB session starts
in UTC, so casts between the two do not depend on the server, and `SET TimeZone` changes
it. SQLite's `localtime` is UTC as well.

```sql
SELECT CAST(large_id AS VARCHAR) AS large_id, CAST(observed_at AS VARCHAR) AS observed_at
FROM measurements
```
