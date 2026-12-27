# Runtime bindings

A runtime binding exposes a value that a client can change while an engine runs. A game can publish its gravity as a number and apply the next value to the same world. The source document keeps the starting gravity.

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/bindings.ts) defines the schemas.

A ready runtime publishes each binding on the notebook stream as a `mori.binding` record.

```json
{
  "id": "gravity",
  "runtime_id": "rt-example",
  "revision": 0,
  "control": { "kind": "number", "min": 0, "max": 20, "step": 0.1 },
  "value": 9.8
}
```

An id starts with an ASCII letter or underscore, followed by ASCII letters, digits, underscores, periods, or hyphens. It names one input from the moment its runtime is ready until the binding is removed or the runtime ends. A runtime declares its bindings when it becomes ready, which fixes each `control` and sets `revision` to zero.

| Control kind | Accepted value                                                                                                                                                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `number`     | A finite number between `min` and `max`, inclusive, on the grid `min + k × step` for a nonnegative integer `k`, or anywhere between them when the control is `continuous`. The positive step and the value use their decimal JSON representations, and a grid point no JSON number holds exactly counts as the nearest double. |
| `boolean`    | A JSON boolean.                                                                                                                                                                                                                                                                                                                |
| `text`       | A JSON string.                                                                                                                                                                                                                                                                                                                 |
| `json`       | Any JSON value, including an object, array, or null.                                                                                                                                                                                                                                                                           |

A structured control such as a matrix editor declares `json`, so a generic client can read and edit its value and a specialized one can draw it. A published `value` MUST be one its `control` accepts.

## Commit

A client checks for `mori.binding.commit` in the notebook's operations. It captures the runtime id and revision when a gesture starts, and sends the new value when the gesture ends.

```http
POST /extensions/mori.binding/notebooks/n1/bindings/gravity/commit
Content-Type: application/json
Idempotency-Key: adjust-gravity-1

{"runtime_id":"rt-example","revision":0,"value":10.5}
```

- A client MUST send the runtime id and revision the gesture started from, and MUST reuse its key when it sends the same commit again.
- The host MUST refuse a value the `control` does not accept, and MUST refuse a commit whose runtime or revision is no longer the binding's.
- When the engine accepted the value, the host MUST publish the binding with the next revision and the request's key, and MUST answer `200` with that binding. A bound variable of the same name advances its revision too, under the same key.
- A commit of the value the binding already holds MUST answer with the binding at its current revision.
- The host MUST answer a retry with the same key and body with the first answer, also after a newer revision was published. It MUST refuse the key with another body as a `conflict`.

The engine chooses which cells to evaluate again. The host queues them as a run of runtime origin, or leaves them to a run of the same cells that still waits to begin. It MUST publish that run with the commit's key either way, so a waiting run appears once more for each commit that joins it. A run keeps the key of the request that queued it on its later events and its executions, and `depends_on` says which revision each of them read.

A client finds the run of its commit by the first `run` event with its key. A commit causes no run when no cell reads the value, when the host leaves running to its clients, or when the cell that declares the value is running and binds the new one itself.

| Status | Problem                 | Condition                                                                                                                  |
| ------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 400    | `invalid-request`       | A malformed request, or a value the control or the engine refuses.                                                         |
| 403    | `forbidden`             | The host offers commits and this notebook does not permit them.                                                            |
| 404    | `not-found`             | No such notebook, or no such binding in the ready runtime.                                                                 |
| 409    | `no-runtime`            | The runtime is starting, stopping, or ended, or the notebook has none.                                                     |
| 409    | `conflict`              | The key was used with another commit.                                                                                      |
| 412    | `mori:stale-binding`    | The binding has another runtime or revision. `binding` is the binding as it now is, or null when the new runtime has none. |
| 500    | `internal`              | The engine failed without an answer. The host ends that runtime, because whether the value was applied is unknown.         |
| 501    | `unsupported-operation` | The host does not offer the operation.                                                                                     |

## Lifetime

- A notebook snapshot MUST carry the current bindings of the ready runtime.
- The host MUST send `mori.binding.removed` for each binding before it publishes the runtime as anything but `ready`.
- When a value stops being writable while its runtime goes on, as when its cell is deleted, the host MUST send `mori.binding.removed` for it, and MUST answer a later commit to it with `not-found`.
- A new runtime MAY declare the same id again at revision zero, so a client compares the runtime id and the revision.

A [model of commits](../../../@mori-core/specs/BindingCommit.tla.ts) checks competing edits, delayed delivery, retries, removal, and runtime replacement. The [conformance tests](conformance/test_bindings.py) hold a host to these requirements, and the [client tests](../../../@mori-view/tests/Bindings.test.ts) cover the captured revision and the reused key.
