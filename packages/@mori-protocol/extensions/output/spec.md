# Output previews

A host that caps a large text output sends its leading text and lets a client read the rest with `mori.output.read`. A terminal can then show a query's whole result, and an agent can read a long log, while the stream carries at most the capped text.

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/output.ts) defines the schemas and `Output.attach` and `Output.detach`.

## Preview

The capped output's media is a [marimo mimebundle](../../src/Bundle.ts) with the leading text as `text/plain`, which any client draws, and metadata under `mori.preview`, which names the full text.

```json
{
  "output": {
    "id": "it-7",
    "execution_id": "ex-7",
    "media": {
      "mimetype": "application/vnd.marimo+mimebundle",
      "data": "{\"text/plain\":\"order_id,total\\n1,20.00\\n…\",\"__metadata__\":{\"mori.preview\":{\"revision\":\"full-3\",\"bytes\":512000}}}"
    }
  }
}
```

`revision` is an opaque name of the full text. `bytes` MUST be the full text's size in UTF-8 bytes. mori's hosts cap text outputs larger than 16 KiB.

The preview is part of the output record, so it lives and ends with the output. A client that replaces its copy of an output whole always holds the preview that matches the text it shows.

## Read

```http
GET /extensions/mori.output/notebooks/n1/outputs/it-7/text?revision=full-3
```

- While the host retains the output at that revision, it MUST answer `200` with the full text as a JSON string.
- The host MUST answer `404 not-found` for any other revision, also after the output was replaced or left retention. A client then reads the output record it now has.
- A host that does not offer the operation answers `501 unsupported-operation`.

The [conformance tests](conformance/test_output.py) hold a host to these requirements.
