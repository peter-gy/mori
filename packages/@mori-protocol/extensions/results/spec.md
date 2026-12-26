# Finding the input for a result

A slider answers what comes out of an input. `mori.result.solve` answers the question the other way around: which value of the input gives this result? The host runs the cells between the two with other values where nobody sees it, and answers the value to commit.

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/results.ts) defines the schemas.

## Results as data

An output that shows numbers or charts describes them in its mimebundle's metadata, under `mori.results`.

```json
{
  "text/html": "<dl>…</dl>",
  "__metadata__": {
    "mori.results": {
      "parts": [{ "kind": "number", "label": "After 30 years", "text": "$1,004,515" }],
      "inputs": ["monthly", "rate"]
    }
  }
}
```

- `parts` MUST hold everything the output shows, in order, so a client can draw it without the other representations.
- `inputs` MUST name the number bindings that `mori.result.solve` accepts for this output, and MUST be empty when there are none. A client offers to move a result only for these. In a composite notebook, an input that reaches the result through another engine is not among them.

## The question

```http
POST /extensions/mori.result/notebooks/n1/solve
Content-Type: application/json

{"cell_id":"savings","etag":"c3","place":{"part":0},"target":1000000,"input":"monthly"}
```

```json
{
  "kind": "found",
  "input": "monthly",
  "value": 995.505,
  "result": 1000000,
  "text": "$1,000,000"
}
```

`place` names a part, and for a chart also the series and the point. Without it the first part of the kind `number` is meant.

- A question MUST leave the document, the runtime's values, and every record of the stream as they were.
- `value` MUST be one the binding's `control` accepts. A `continuous` control accepts values between its steps.
- `found` MUST mean that a run with `value` gives `result`, no farther from the target than `within`. When several values do, the host SHOULD answer one near the present value.
- When the target lies beyond every result it finds, the host answers `most` or `least` with the farthest one. It answers `closest` when results jump over the target, or when its time ran out.
- `unrelated` means that every value it tried gives the same result.
- The host MUST answer `refused` rather than guess when a cell on the way has no current result, when a cell reads the clock or random numbers, or when one run takes too long. `inputs` names the bindings that lead to the result.
- A question without `input` MUST be refused as `several-inputs` when more than one leads there.
- The host SHOULD wait for runs that are queued or active, since the commit of the last answer has started one. A later question for the notebook stops one that has not begun, which answers `stopped`.

A client applies the answer with [`mori.binding.commit`](../bindings/spec.md), under the revision its gesture started from, so it never replaces someone else's change.

| Status | Problem                 | Condition                                                           |
| ------ | ----------------------- | ------------------------------------------------------------------- |
| 400    | `invalid-request`       | A malformed request.                                                |
| 403    | `forbidden`             | The host offers the operation and this notebook does not permit it. |
| 404    | `not-found`             | No such notebook.                                                   |
| 409    | `no-runtime`            | The notebook has no runtime.                                        |
| 409    | `conflict`              | The runtime is starting or stopping.                                |
| 412    | `precondition-failed`   | The cell changed or is gone. `cell` is the cell as it now is.       |
| 501    | `unsupported-operation` | The host does not offer the operation.                              |

The [conformance tests](conformance/test_results.py) hold a host to these requirements.
