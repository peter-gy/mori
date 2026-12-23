# SQL notebooks

A SQL host describes its database to clients and lets them read it, preview a query, turn a selected result into SQL, and join two data notebooks. `@mori/sql` serves these routes for DuckDB and SQLite, and a host without them answers `404`.

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/sql.ts) defines the schemas.

| Operation                | Route                                                                          | Scope    |
| ------------------------ | ------------------------------------------------------------------------------ | -------- |
| `mori.sql.catalog`       | `GET /extensions/mori.sql/notebooks/{id}/catalog`                              | notebook |
| `mori.sql.catalog.query` | `POST /extensions/mori.sql/notebooks/{id}/catalog/query`                       | notebook |
| `mori.sql.preview`       | `POST /extensions/mori.sql/notebooks/{id}/preview`                             | notebook |
| `mori.sql.selection`     | `POST /extensions/mori.sql/notebooks/{id}/executions/{execution_id}/selection` | notebook |
| `mori.sql.sources`       | `GET /extensions/mori.sql/projects/{id}/sources`                               | project  |
| `mori.sql.join`          | `POST /extensions/mori.sql/projects/{id}/join`                                 | project  |

A notebook lists a notebook operation only when its engine serves it, so a client reads the notebook's `operations` to decide which controls to show. A composite notebook whose SQL cells run in a SQL host lists `mori.sql.selection` alone. A project lists `mori.sql.sources` and `mori.sql.join` when it joins its data notebooks.

## Catalog

`mori.sql.catalog` answers the database's schemas and relations, as in the [catalog example](fixtures/catalog.json). It reads the database's metadata, so it MUST answer without a runtime and MUST NOT start one. `dialect` names the engine, such as `duckdb` or `sqlite`, and `reference` is the relation's name quoted in that dialect, ready to paste into a query. `definition` is the relation's SQL, and `cell` names the cell that the host generated for the relation and its etag, or null.

`temp` lists the temporary tables and views of the runtime's session. While a cell runs, the host lists the temporary relations from before the run. Stopping the runtime clears them.

`revision` is present when the notebook serves `mori.sql.catalog.query`. It is opaque and MUST change when the relation's definition or columns change, and for a temporary relation when the session restarts. It says nothing about the rows.

## Catalog query

`mori.sql.catalog.query` reads a page or a profile of a live relation. The [request](fixtures/catalog-query-request.json) names the relation by `reference` and `revision` and carries a [relation query](../relations/spec.md#query) with the same selection, page budget, and replies. A read reflects the database as the read finds it, unlike an execution's retained table. The host checks the relation's revision before and after the read, and MUST answer another one with `mori:stale-catalog-relation`.

A persistent relation is read on a connection of its own, beside a running cell, and sees the committed state. A temporary relation exists only on the session's connection, so its read waits for the running cell.

## Preview

`mori.sql.preview` evaluates an editor draft of at most 16,384 characters and answers its display as [media](fixtures/preview.json). The [request](fixtures/preview-request.json) carries the draft in `code`. The host MUST refuse a draft that is not exactly one `SELECT` statement. A draft in marimo's `f"..."` form reads each `{name}` field as the literal that the notebook's parameter cell for `name` holds in the current document, so a draft follows a parameter edit before the runtime runs it. The host MUST run it read-only on a connection of its own and MUST leave the notebook, its runtime, and its bindings unchanged. It stops a draft after two seconds. The preview connection sees the committed database and not the session's temporary relations. A notebook runs one preview at a time.

## Selection SQL

`mori.sql.selection` turns a selection of an execution's retained table into SQL. The [request](fixtures/selection-request.json) carries the relation `revision` and an [export selection](../relations/spec.md#export). The reply is either [runnable SQL](fixtures/selection.json), whose `code` is the source of a new cell that runs it in this notebook, or a [snapshot](fixtures/selection-snapshot.json) with the `reason` the host could not replay the result's source. A replayed query covers every row of the source, including rows past a truncated table. For a snapshot, export the retained rows instead. Generating SQL MUST leave the notebook unchanged.

## Joins

`mori.sql.sources` lists the project's data notebooks that a join can attach, as in the [sources example](fixtures/sources.json). `mode` is `database` for a database file the join attaches as it is, and `snapshot` for a tabular file whose rows the host materialized when it opened the file.

`mori.sql.join` creates a notebook that attaches two sources read-only. The [request](fixtures/join-request.json) names them, and the reply is the new notebook's record with status `201`, which the catalog stream also publishes with the request's key. The host MUST answer a retry with the same key and body with the same notebook, and MUST refuse the key with another body as a `conflict`.

## Lifetime

The catalog and the sources are read on request, and the stream carries none of them. A client reads the catalog again after a run, since a run may change the database. A join notebook lives until it is deleted or the host restarts.

## Who answers what

The host checks the notebook's or the project's permission before it reads the request. For `mori.sql.selection` it checks the revision against the execution's current table before and after the engine compiles the query, as for a relation query.

| Status | Condition                                                                                                                                                                                                     |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | A malformed request, column ordinals outside the relation, a draft that is not one `SELECT` or reads a name no parameter cell assigns, or a join of one source, of two engines, or of a source with no table. |
| 403    | The notebook or project does not permit the operation, or a join names a notebook that is not one of the project's sources.                                                                                   |
| 404    | No such notebook, catalog relation, or retained table.                                                                                                                                                        |
| 409    | Another preview of the notebook is running, or an idempotency key was reused with another body.                                                                                                               |
| 412    | `mori:stale-catalog-relation` for a catalog relation with another revision, `mori:stale-relation` for an execution's table. Both MUST carry the current `revision`.                                           |
| 501    | The host does not offer the operation.                                                                                                                                                                        |

The [conformance tests](conformance/test_sql.py) hold a host to these requirements.
