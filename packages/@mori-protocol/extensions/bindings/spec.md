# Runtime bindings

A runtime binding exposes a value that a client can change while an engine runs. A game can publish its gravity as a number and apply the next value to the same world. The source document keeps the starting gravity.

A client opens the notebook event stream. A ready runtime can publish this object under the event name `mori.binding` and the matching data key.

```json
{
  "id": "gravity",
  "runtime_id": "rt-example",
  "revision": 0,
  "control": { "kind": "number", "min": 0, "max": 20, "step": 0.1 },
  "value": 9.8
}
```

A binding id starts with an ASCII letter or underscore, followed by ASCII letters, digits, underscores, periods or hyphens. It identifies one input throughout a runtime generation. A runtime declares its bindings when it first becomes ready. A declaration fixes the control and sets revision zero.

| Control kind | Accepted value                                                                                                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `number`     | A finite number between `min` and `max`, inclusive, on the grid `min + k × step` for a nonnegative integer `k`. The positive step and the value use their decimal JSON representations. |
| `boolean`    | A JSON boolean.                                                                                                                                                                         |
| `text`       | A JSON string.                                                                                                                                                                          |
| `json`       | Any JSON value, including an object, array or null.                                                                                                                                     |

Structured controls such as a matrix editor declare `kind: "json"` so a generic client can read and edit their value. A specialized client can present the same value with its own renderer. These four kinds are the closed set for this feature.

## Commit

A client checks for `mori.binding.commit` in the host and notebook operations. It captures the runtime id and revision when a gesture starts. Releasing the control sends the proposed value with a fresh request key.

```http
POST /extensions/mori.binding/notebooks/n1/bindings/gravity/commit
Content-Type: application/json
Idempotency-Key: adjust-gravity-1

{"runtime_id":"rt-example","revision":0,"value":10.5}
```

The host checks the binding and its declared domain, then asks the backend to apply the value. On success it publishes the new binding with the request key and responds with HTTP 200 and the same binding. A same-named bound variable advances its revision. The backend chooses whether it needs dependent evaluations, using the ordinary runtime-origin queue. A matching request for the current value returns it immediately and preserves its revision.

The host authorizes each call before validating the request or serving a receipt. Retrying the same request with its key within the host's retry window returns the original success, including after a newer revision is published. Reusing the key with different parameters is a conflict.

| Status | Condition                                                                                                                                                 |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | Invalid request or a value the control or engine rejects.                                                                                                 |
| 403    | The host offers commits and this notebook does not permit them.                                                                                           |
| 404    | Unknown notebook, or unknown binding in the requested ready runtime.                                                                                      |
| 409    | Runtime unavailable, starting or stopping, or an idempotency key collision.                                                                               |
| 412    | A different ready runtime or revision superseded the gesture. The problem includes the current binding, or null when the replacement has no such binding. |
| 500    | An unexpected backend failure. The host ends that runtime because the outcome of its mutation is unknown.                                                 |
| 501    | The host does not offer the operation.                                                                                                                    |

## Snapshot and reset

Each notebook snapshot includes the current bindings of its ready runtime, including for readers with read access. Commits update the object in place. Each binding emits `mori.binding.removed` before its runtime stops accepting input or is removed. A new runtime can reuse an id at revision zero. Clients must match both generation and revision. Stream reset discards the client's prior objects and rebuilds them from the new snapshot.

The [TLA+ model](Binding.tla) and its [finite configuration](Binding.cfg) exercise competing edits, delayed delivery, retry, and runtime replacement. The [core HTTP tests](../../../@mori-core/tests/Http.integration.test.ts) drive commits through the served API. The [conformance tests](conformance/test_bindings.py) commit a value, commit again from a superseded gesture, and commit a value outside the control on any host that advertises the operation.
