# Notebook app config

A notebook's document carries `app_config`, the settings that travel with the file. The host protocol publishes it on the `document` record and leaves changing it to features. `mori.notebook.configure` replaces top-level keys under the app config's own etag, so clients can keep shared values there, such as the notebook's guidance for agents under [`mori.guide`](../guide/spec.md) and mori's canvas under [`mori.canvas`](../../extensions/canvas/spec.md).

```http
POST /notebooks/n1/app-config
Content-Type: application/json
Idempotency-Key: arrange-1

{"base_etag":"ac-7f31","set":{"mori.canvas":{"version":1,"arrangement":"engines","positions":{},"frames":[]}}}
```

`set` replaces the named top-level keys and leaves the others as they are. A null value removes its key. `base_etag` is the document's `app_config_etag` as the client last read it, or `*` to skip the check. The app config has its own etag, so a configure never conflicts with an edit to cells or the order, and an edit never conflicts with a configure.

The host answers `200` with the same edit response `notebook.edit` returns, and publishes the new `document` with the request key on the notebook stream. Every attached client sees the change in that event, so a canvas arranged in one browser or by an agent moves in every other browser at once. The change counts like any other: the document's `etag` and `version` advance, and a host that saves explicitly writes it with the next `notebook.save`.

A stale `base_etag` answers `412 precondition-failed` with `index` 0, a null `cell`, and the document as it now is. A client that changed only some keys rebases by applying its change to the app config in that document and sending it again with the new `app_config_etag`.

## Keys the host checks

| Key            | Value                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `mori.canvas`  | A canvas as the [canvas extension](../../extensions/canvas/spec.md) defines it, or null. Anything else answers `400 invalid-request`. |
| `mori.guide`   | Markdown text, or null. Anything else answers `400 invalid-request`.                                                                  |
| other `mori.*` | Owned by the host, such as the link state a composite host keeps in `mori.links`. Answers `403`.                                      |

Other keys, such as marimo's `width` or `app_title`, take any JSON value.

The [conformance tests](conformance/test_config.py) replace and remove a key, send a stale etag, and send a malformed and a reserved key.
