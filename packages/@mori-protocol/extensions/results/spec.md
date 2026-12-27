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
- `found` MUST mean that a run with `value` gives `result`, no farther from the target than `within`. Without `within`, the result has to show the target: a number in a text with all the digits the text has, and a point of a chart exactly, apart from the last digits of floating-point arithmetic.
- When several values do, the host SHOULD take the one whose result is nearest to the target, then the one with the fewest decimals, and then the one nearest to the present value.
- When no value that was tried gives the target, the host answers the one that comes nearest: `most` when every result lies below the target, `least` when every one lies above it, and `closest` otherwise. It MUST NOT answer a value whose result is farther from the target than the present one.
- `unrelated` means that every value that was tried gives the same result.
- `shown` says what stands behind an answer without the target. The host MUST answer `proven` only when it tried every value the `control` accepts, and MUST answer `rushed` when time ran out.
- A client that tells a person what came of a question MUST NOT claim more than `shown` does, such as that a result is the most there is when it was not proven. `say` in the Effect module builds the words from the `kind`, `shown`, and `text` of the answer and the `label` of the binding, and every mori client uses it.
- The host SHOULD end its search after `time_ms`, which defaults to 250. A client gives a number that someone typed longer than a step of a drag.
- The host MUST answer `refused` rather than guess, with the bindings that lead to the result in `inputs` and one of these as the `reason`: `outdated` when a cell on the way has no current result, `no-number` when the place holds none, `no-input` when the input does not lead there, `several-inputs` when the question has to name one, `fails` when a cell throws, `too-long` when one run takes too long, and `varies` when a cell reads the clock or random numbers or each run differs. `message` says why in words, with what the program said when a cell throws.
- A question without `input` MUST be refused as `several-inputs` when more than one leads there.
- The host SHOULD wait for runs that are queued or active, since the commit of the last answer has started one. A later question for the notebook stops the one before, which answers `stopped`, and so does anyone who waits long for the runtime.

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

The [conformance tests](conformance/test_results.py) hold a host to these requirements, and a [test of random searches](../../../@mori-core/tests/Search.test.ts) holds `say` to what each answer stands for.
