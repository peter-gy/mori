# Variable values

A client reads the value a variable held at one revision with `mori.value.read`. A link in a composite notebook reads its source this way, and an agent reads a number or a table without parsing an output's HTML. The [Effect module](../../src/extensions/values.ts) defines the schemas.

```http
GET /extensions/mori.value/notebooks/n1/value?name=price&execution_id=e12&update=0
Accept: application/json
```

`name` is the variable's name and `execution_id` and `update` are the parts of the revision the notebook stream published in its `variable` record. A client compares the whole revision, so a value read always describes the revision the client saw.

```http
HTTP/1.1 200 OK
Content-Type: application/json
Mori-Capture: sample
Mori-Digest: 4ec9599fc203d176a301536c2e091a19bc852759b255bd6818810a42c5fed14a
Mori-Captured-At: 2026-11-27T12:00:03.000Z

17
```

A JSON value is a scalar, an array, or an object. A table can also be read as an [Apache Arrow IPC stream](https://arrow.apache.org/docs/format/Columnar.html#ipc-streaming-format), the columnar wire format DuckDB and pandas exchange tables in, by sending `Accept: application/vnd.apache.arrow.stream`. `Mori-Digest` is the SHA-256 of the response bytes in lowercase hexadecimal, which lets a reader tell whether two reads returned the same bytes. `Mori-Captured-At` says when the host captured them. `Mori-Capture` is `sample` when the host read the value from the live runtime, and `snapshot` when it serves bytes it kept for that revision, which it may do without a runtime.

## Replies

| Status | Problem                 | Condition                                                                                                |
| ------ | ----------------------- | -------------------------------------------------------------------------------------------------------- |
| 200    |                         | The value at the requested revision, in a media type the request accepts.                                |
| 404    | `not-found`             | Unknown notebook.                                                                                        |
| 406    | `mori:not-acceptable`   | The host cannot encode the value in an accepted media type. `encodings` lists the ones it can, or none.  |
| 409    | `no-runtime`            | The notebook has no live runtime and the host kept no snapshot of the revision.                          |
| 412    | `mori:stale-revision`   | The name holds another revision now. `variable` is the variable bound to the name, or null when none is. |
| 501    | `unsupported-operation` | The notebook's engine cannot read values.                                                                |

A reader that receives `412` follows the notebook stream until it sees the new revision and reads again. The host checks the revision before and after it reads, so a value that changed while it was being read answers `412` and never returns bytes of a revision the stream no longer names.

## Lifetime

A value read takes no part in the notebook's state, so it publishes nothing. A revision stays readable while its variable holds it and the runtime is live, and afterwards for as long as the host keeps a snapshot of it. The [conformance tests](conformance/test_values.py) read a value a run bound, read it again under a stale revision, and ask for an encoding the host cannot produce.
