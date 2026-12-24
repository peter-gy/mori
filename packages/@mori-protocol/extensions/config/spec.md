# Notebook app config

A notebook's document carries `app_config`, the settings that travel with the file. The host protocol publishes it on the `document` record and offers no way to change it. The `mori.notebook` extension adds `mori.notebook.configure`, which sets and removes top-level keys under the app config's own etag. Clients keep values they share there, such as the notebook's guidance for agents under [`mori.guide`](../guide/spec.md) and mori's canvas under [`mori.canvas`](../../config/canvas/spec.md).

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/config.ts) defines the schemas.

## Request

```http
POST /extensions/mori.notebook/notebooks/n1/app-config
Content-Type: application/json
Idempotency-Key: arrange-1

{"base_etag":"ac-7f31","set":{"width":null,"mori.guide":"Keep costs in euros."},"remove":["app_title"]}
```

`base_etag` is the document's `app_config_etag` as the client last read it, or `*` to change whatever is there. `set` maps keys to their new values, and null is a value like any other. `remove` lists keys to take out.

- A request MUST name `set`, `remove`, or both, and MUST NOT name a key in both. The host MUST answer `invalid-request` otherwise.
- The host MUST replace the keys in `set`, remove those in `remove`, and leave every other key as it is. A key in `remove` that the app config lacks is ignored.
- The host MUST answer `200` with the edit response `notebook.edit` returns, and MUST publish the new `document` with the request's key.
- The host MUST answer a retry with the same key and body with the first answer, and MUST refuse the key with another body as a `conflict`.
- The host MUST add the header `Mori-Replay: superseded` to that answer once a key the request named no longer has the value it was given, or a key it removed is back, and MUST leave the header out while the change stands. A client that asks for the change anew sends it again with a new key.

The change counts like any other: the document's `etag` and `version` advance, and a host that saves explicitly writes it with the next `notebook.save`.

## Concurrent changes

- The host MUST refuse a `base_etag` that is neither `*` nor the current one with `412 precondition-failed`. The problem carries `index` 0, a null `cell`, and the document as it now is.
- The app config has an etag of its own. An edit to cells or the order MUST NOT change it, and a configure MUST NOT change a cell's etag or the order's.

A client that receives `412` SHOULD apply its change to the app config in the problem's document and send it again with that document's `app_config_etag`.

## Keys the host checks

| Key            | Value                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------- |
| `mori.canvas`  | A canvas as the [canvas schema](../../config/canvas/spec.md) defines it. Anything else MUST answer `invalid-request`. |
| `mori.guide`   | Markdown text. Anything else MUST answer `invalid-request`.                                                           |
| other `mori.*` | Owned by the host, such as the link state in `mori.links`. Setting or removing one MUST answer `forbidden`.           |

Other keys, such as marimo's `width` or `app_title`, take any JSON value.

The [conformance tests](conformance/test_config.py) hold a host to these requirements.
