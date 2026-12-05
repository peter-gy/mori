# File import

A project that imports files accepts an upload and registers a notebook for it. The [Effect module](../../src/extensions/files.ts) defines the schemas. The host that imports files supplies these routes, so a host without them answers `404`. `@mori/sql` serves them for CSV, TSV, JSON, Parquet, DuckDB, and SQLite files.

| Operation            | Route                                                       |
| -------------------- | ----------------------------------------------------------- |
| `mori.files.formats` | `GET /extensions/mori.files/projects/{id}/formats`          |
| `mori.files.import`  | `POST /extensions/mori.files/projects/{id}?filename={name}` |

A project lists each operation it grants in its `operations`. The host checks `mori.files.formats` before it lists formats and `mori.files.import` before it reads an upload, so a project may grant either alone.

## Formats

`mori.files.formats` answers the extensions the project imports, a name people know each format by, and `max_bytes`, the largest file it accepts, as in the [formats example](fixtures/formats.json). A client offers only those extensions and refuses a larger file before it uploads.

## Import

```http
POST /extensions/mori.files/projects/sql?filename=orders.csv
Content-Type: application/octet-stream
Idempotency-Key: import-orders-1

<the file's bytes>
```

The body is the file itself, between one byte and `max_bytes`. The reply is the new notebook's record with status `201`, which the catalog stream also publishes with the request's key. The host stores the upload beside the project's files without overwriting any, and opens it read-only.

A retry with the same key, filename, and bytes answers the same record within the host's retry window. The bytes are part of the request's identity, so reusing a key for other bytes is a conflict.

## Who answers what

The host checks the project's permission before it reads the body, so a refused upload is never read.

| Status | Condition                                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | A body that is not `application/octet-stream` or is empty, a filename with a path or an extension the project does not import, or a database whose header does not match its extension. |
| 403    | The project does not grant the operation.                                                                                                                                               |
| 404    | No such project.                                                                                                                                                                        |
| 409    | A file with that name already exists in the project, or an idempotency key was reused with another file.                                                                                |
| 413    | The body is larger than `max_bytes`.                                                                                                                                                    |
| 501    | The host does not offer the operation.                                                                                                                                                  |
