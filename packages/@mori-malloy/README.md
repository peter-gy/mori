# @mori/malloy

Serve a directory of [Malloy](https://www.malloydata.dev/) documents and models to any marimo host client, with reactive execution over DuckDB. Malloy is a semantic modeling and query language that compiles to SQL, so a document reads named sources, measures, and views instead of repeating joins and aggregates. [Host protocol](../../vendor/host-protocol/README.md) · [Serving a document](../@mori-core/README.md) · [Malloy documentation](https://docs.malloydata.dev/documentation/)

```ts
import * as FileHost from "@mori/core/FileHost";
import * as Http from "@mori/core/Http";
import { implementation } from "@mori/malloy/host";

await FileHost.examples("shop", implementation.examples);
const app = Http.toWebHandler(implementation.host({ root: "shop" }), {
  token: "secret",
});
```

Mount the handler with `Http.nodeListener` or `Bun.serve` and call `dispose()` when the server closes, or run `mori serve malloy shop`. The catalog has one project for the root, with a document for each `.malloynb` and `.malloy` file the host finds there. `@mori/malloy` declares the engine, which [`@mori/compose/Engines`](../@mori-compose/README.md#engines) registers, and `@mori/malloy/host` runs it. `FileHost.examples` writes a coffee shop's year of orders as Parquet files in `data/`, two models in `models/`, and `shop.malloynb`, which queries them.

## Documents and models

A document is a `.malloynb` file in Malloy's own notebook format, which the Malloy VS Code extension also opens. A `>>>malloy` or `>>>markdown` line starts a cell. A comment after the delimiter may name the cell and carry its settings as JSON.

```text
>>>markdown
# Orders by month
>>>malloy // @cell model
import "models/orders.malloy"
>>>malloy // @cell monthly
run: orders -> by_month
```

A Markdown cell's code keeps its `>>>markdown` line, so typing that line at the top of a new cell turns it into Markdown. A Malloy cell's code is plain Malloy.

A model is a plain `.malloy` file. It opens as a document with a cell for each top-level statement and the comments above it, named after the source or query the statement defines. Saving writes the cells back with one blank line between them, so an unchanged model keeps its bytes. Running a cell that defines sources shows each source's dimensions, measures, views, and joins.

`import "models/orders.malloy"` resolves against the importing file, as in Malloy, so a document composes several models and a model builds on another. An import brings in the names the imported file defines itself: `orders.malloy` in the example imports `catalog.malloy` and joins its `customers` and `products`, and a document that imports `orders.malloy` reads `orders`. Each run reads imported files again, so rerunning a cell picks up a model saved in another document or editor.

Each runtime holds an in-memory [DuckDB](https://duckdb.org/docs/stable/) database. A relative path in `duckdb.table('data/orders.parquet')` or `duckdb.sql("""…""")` resolves against the project root, so a model reads the same files whichever document imports it. Reading a published value never waits for a run or disturbs one, since each read has a connection of its own. A read and a scratch query see the definitions as each cell last ran them, with the imported files of that run, so an edit or a saved model reaches them with the next run.

## Cells and the graph

A cell defines the sources and queries its `source:` and `query:` statements name, the givens its `given:` statements declare, and the names its imports bring in. It reads each name it writes where Malloy expects a source or a query, such as the start of a `run:` expression or the source of a join, and each given it writes as `$name`. Field names, views after `->`, and connection calls read no cell. The cells that define what a cell reads are its parents. Two cells that define the same name, cells that read from each other, an import of a file the host cannot read, and a cell Malloy cannot parse get error diagnostics with their positions, and such a cell fails without running.

A cell's model is the chain of its ancestors in dependency order, then the cell itself, as Malloy layers documents with `extendModel`. A cell with model annotations such as `##! experimental.givens` joins the chain of every cell below it, so its flags hold for them.

Running a cell also runs every cell that reads from it, and first runs any ancestor whose result is not current, by the [rules every language shares](../../docs/principles.md#give-every-language-the-same-rules). Pass `onCellChange: "lazy"` to run only the requested cells and those ancestors. A Malloy compile error fails the cell with the message and the range Malloy reports, or with the imported file and line when the problem lies there, and the cells that read it are skipped as `upstream-failed`.

## Results

A cell that ends with `run:`, or whose last statement is a `query:`, runs that query. The result opens in the document's table viewer, which pages, sorts, filters, profiles, and exports Parquet from a retained copy, with the SQL host's [limits](../@mori-sql/README.md#retained-results). Nested queries keep their nesting as DuckDB lists and structs. The SQL Malloy wrote appears in the execution's console. Each execution binds the names its cell defines: a source with a count of its fields, a query with its row count, and a given with its default.

`runtime.execute` runs scratch Malloy, such as `run: orders -> { aggregate: order_count }`, on the model of every cell with a current result.

## Parameters

A `given:` declares a model parameter that queries read as `$name`. Malloy marks givens experimental, so a cell above them enables the flag.

```text
>>>malloy // @cell parameters
##! experimental.givens
given:
  region :: string is 'West'
  min_orders :: number is 40
```

The host publishes `mori.syntax` with language `malloy`. Each given whose default is one number, string, or boolean literal is a source parameter, so a client's Inputs pane edits `'West'` in place and running the cell reruns every query that reads `$region`. A given cannot reuse the name of a Malloy function such as `floor`.

## Composite documents

A composite host supplies a spool, and `%%malloy` cells run in a private Malloy host. The cell form `orders = mori.load("<handle>")` binds a value another engine staged. A table becomes a DuckDB table and a source named `orders`, and a number, string, or boolean becomes a given that cells read as `$orders`. The host reads a query's or a source's rows through `mori.value.read` as an Arrow table, and a given's value as JSON. [Composite documents](../@mori-compose/README.md)

Read a published variable with `GET /api/marimo/v1/extensions/mori.value/notebooks/{id}/value`. A source or a query is served as Arrow IPC and a given as JSON.
