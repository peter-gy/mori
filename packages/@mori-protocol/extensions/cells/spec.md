# Trying a cell

A client runs code while someone types it, and most of what is typed on the way does not work yet. `mori.cell.try` tries a cell's code first. Code that works becomes an edit and a run like any other, and other code leaves no trace, so the last good result stays.

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/cells.ts) defines the schemas.

A try edits the document and runs a cell, so a host MUST list `mori.cell.try` only for a notebook that also lists `notebook.edit` and `runtime.run`. A client checks for `mori.cell.try` in the notebook's operations and for `reversible` in the cell's [syntax](../syntax/spec.md). It sends the code with the etag of the cell it was typed over.

```http
POST /extensions/mori.cell/notebooks/n1/cells/rate/try
Content-Type: application/json
Idempotency-Key: rate-17

{"base_etag":"c3","code":"double rate = 4;"}
```

## What a host tries

- The host MUST refuse code whose run could not be taken back as an `invalid-request`.
- The host MUST answer `refused` when the code does not compile, when it fails as it runs, or when another cell that could run would no longer be able to. `cell_id` names the cell the error is in, and `error` is a diagnostic of that cell's code.
- A `refused` or `stopped` try MUST leave the document, the runtime's values, and every record of the stream as they were, apart from the run of an earlier try that made room for it, whose remaining cells run again.
- Code that fits MUST become one edit of the cell and one run of it, with the request's key, as if the client had sent `notebook.edit` and `runtime.run`. The answer is `accepted`, with the edit's answer in `edit` and the run in `run_id`.
- The run SHOULD report what the trial did as its first execution, so the code runs once.
- Code the cell already has MUST answer `accepted` with a null `run_id`, whatever `base_etag` says, and changes nothing.
- A try whose cell has another etag than `base_etag` MUST answer `precondition-failed` with the cell as it now is, also when the cell changed while the code was tried.

## Which try goes first

- A later try of the same cell MUST stop the earlier one, which answers `stopped`. A client therefore sends the next text beside a try that takes long.
- A try MUST NOT keep others waiting for long who want to run cells or change a binding. The host stops it and answers `stopped`.
- Interrupting, stopping, or restarting the runtime MUST stop every try.
- `by` MUST name what stopped the try first: `interrupt` for someone who interrupted, stopped, or restarted the runtime, `newer-try` for a later try of the same cell, and `other-work` for anything else that needed the runtime.
- A run that an earlier try started makes room for the next one. The cells it did not get to MUST run again, whatever comes of that try, unless someone stopped it.
- A host SHOULD end a try that takes more than some seconds and answer `refused`, since nobody may be typing any more.

The host says what happened, and the client decides whether to try again. After an `interrupt` somebody wants nothing to run, so a client MUST NOT send the code again before someone changes it or asks for it. After `other-work` a client MAY send the code again once a moment passed. After `newer-try` it MAY do so when it has no later try of its own out.

| Status | Problem                 | Condition                                                                                                                                     |
| ------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `invalid-request`       | A malformed request, or code whose run could not be taken back.                                                                               |
| 403    | `forbidden`             | The host offers tries and this notebook does not permit them, or permits no edits or runs.                                                    |
| 404    | `not-found`             | No such notebook.                                                                                                                             |
| 409    | `no-runtime`            | The notebook has no runtime. A client MAY start one for a notebook that never had one, and SHOULD leave a runtime that someone stopped alone. |
| 409    | `conflict`              | The runtime is starting or stopping, or the key was used with another try.                                                                    |
| 412    | `precondition-failed`   | The cell changed or is gone. `cell` is the cell as it now is, or null.                                                                        |
| 501    | `unsupported-operation` | The host does not offer the operation.                                                                                                        |

A [model of the client](../../../../apps/@mori-web/specs/Typing.tla.ts) checks answers that come late, out of order, or never, and that code someone interrupted rests. A [model of the backend](../../../@mori-core/specs/CellTrial.tla.ts) checks a trial beside a slider that moves. The [conformance tests](conformance/test_cells.py) hold a host to these requirements.
