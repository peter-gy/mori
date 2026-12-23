# File import

A project that imports files accepts an upload and registers a notebook for it. `@mori/sql` serves these routes for CSV, TSV, JSON, Parquet, DuckDB, and SQLite files, and a host without them answers `404`.

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/files.ts) defines the schemas.

| Operation            | Route                                                       |
| -------------------- | ----------------------------------------------------------- |
| `mori.files.formats` | `GET /extensions/mori.files/projects/{id}/formats`          |
| `mori.files.import`  | `POST /extensions/mori.files/projects/{id}?filename={name}` |

A project lists each operation it grants in its `operations`. The host checks `mori.files.formats` before it lists formats and `mori.files.import` before it reads an upload, so a project may grant either alone.

## Formats

`mori.files.formats` answers the extensions the project imports, a name people know each format by, and `max_bytes`, the largest file it accepts, as in the [formats example](fixtures/formats.json). A client SHOULD offer only those extensions and refuse a larger file before it uploads.

## Import

```http
POST /extensions/mori.files/projects/sql?filename=orders.csv
Content-Type: application/octet-stream
Idempotency-Key: import-orders-1

<the file's bytes>
```

The body is the file itself, between one byte and `max_bytes`. The host MUST answer with the new notebook's record and status `201`, and MUST publish it on the catalog stream with the request's key. It MUST store the upload in the project without overwriting a file, and opens it read-only.

The host MUST answer a retry with the same key, filename, and bytes with the same notebook. The bytes are part of the request's identity, so it MUST refuse the key with other bytes as a `conflict`.

## Who answers what

The host checks the project's permission before it reads the body. A refused upload MUST NOT register a notebook.

| Status | Condition                                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | A body that is not `application/octet-stream` or is empty, a filename with a path or an extension the project does not import, or a database whose header does not match its extension. |
| 403    | The project does not grant the operation.                                                                                                                                               |
| 404    | No such project.                                                                                                                                                                        |
| 409    | A file with that name already exists in the project, or an idempotency key was reused with another file.                                                                                |
| 413    | The body is larger than `max_bytes`.                                                                                                                                                    |
| 501    | The host does not offer the operation.                                                                                                                                                  |

The [conformance tests](conformance/test_files.py) hold a host to these requirements.
