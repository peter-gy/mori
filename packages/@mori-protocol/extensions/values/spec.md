# Variable values

A client reads the value a variable held at one revision with `mori.value.read`. A link in a composite notebook reads its source this way, and an agent reads a number or a table without parsing an output's HTML.

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/values.ts) defines the schemas.

```http
GET /extensions/mori.value/notebooks/n1/value?name=price&execution_id=e12&update=0
Accept: application/json
```

`name` is the variable's name. `execution_id` and `update` are the revision the notebook stream published in its `variable` record.

```http
HTTP/1.1 200 OK
Content-Type: application/json
Mori-Capture: sample
Mori-Digest: 4523540f1504cd17100c4835e85b7eefd49911580f8efff0599a8f283be6b9e3
Mori-Captured-At: 2026-11-27T12:00:03.000Z

17
```

A JSON value is a scalar, an array, or an object. A host MAY also send a table as an [Apache Arrow IPC stream](https://arrow.apache.org/docs/format/Columnar.html#ipc-streaming-format), the columnar wire format DuckDB and pandas exchange tables in, for `Accept: application/vnd.apache.arrow.stream`.

- `Mori-Digest` MUST be the SHA-256 of the response bytes in lowercase hexadecimal, so a reader can tell whether two reads returned the same bytes.
- `Mori-Capture` MUST be `sample` when the live runtime gave the value and `snapshot` when the host kept it for that revision.
- `Mori-Captured-At` MUST say when the host captured the bytes.

## Replies

The host MUST answer with the value of the requested revision or with a problem. It checks the revision before and after it reads, so a value that changes during the read answers `mori:stale-revision`.

| Status | Problem                 | Condition                                                                                                     |
| ------ | ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| 200    |                         | The value at the requested revision, in a media type the request accepts.                                     |
| 404    | `not-found`             | No such notebook.                                                                                             |
| 406    | `mori:not-acceptable`   | The host cannot encode the value in an accepted media type. `encodings` MUST list the ones it can, or none.   |
| 409    | `no-runtime`            | The notebook has no live runtime and the host kept no snapshot of the revision.                               |
| 412    | `mori:stale-revision`   | The name holds another revision. `variable` MUST be the variable bound to the name now, or null when none is. |
| 501    | `unsupported-operation` | The notebook's engine cannot read values.                                                                     |

A reader that receives `412` follows the notebook stream until it sees the new revision and reads again.

## Lifetime

A read publishes nothing. A revision stays readable while its variable holds it and the runtime is live. After that a host MAY serve a `snapshot` of it.

The [conformance tests](conformance/test_values.py) hold a host to these requirements.
