# Output previews

A host that caps a large text output sends its leading text and lets a client read the rest with `mori.output.read`. A terminal shows a query's whole result and an agent reads a long log without the host sending megabytes on every stream. The [Effect module](../../src/features/output.ts) defines the schemas and `Output.attach` and `Output.detach`.

## Preview

The capped output's media is a [marimo mimebundle](../../src/Bundle.ts) with two representations: the leading text as `text/plain`, which any client draws, and `application/vnd.mori.preview+json`, which names the full text.

```json
{
  "output": {
    "id": "it-7",
    "execution_id": "ex-7",
    "media": {
      "mimetype": "application/vnd.marimo+mimebundle",
      "data": "{\"text/plain\":\"order_id,total\\n1,20.00\\n…\",\"application/vnd.mori.preview+json\":{\"revision\":\"full-3\",\"bytes\":512000}}"
    }
  }
}
```

`revision` names the full text and changes whenever the output is replaced. `bytes` is its size in UTF-8 bytes. A mori host caps text outputs larger than 16 KiB. The preview is part of the output record, so it lives and ends with the output, and a client that replaces its copy of the output whole always holds the preview that matches the text it shows.

## Read

```http
GET /notebooks/n1/outputs/it-7/text?revision=full-3
```

The host answers `200` with the full text as a JSON string. An output that was replaced or has left retention answers `404 not-found`, and a client then reads the output record it now has. A host that does not offer the operation answers `501 unsupported-operation`.

The [conformance tests](conformance/test_output.py) run a cell that prints more than the cap, read the full text by the revision its preview names, and check that a replaced revision answers `404`.
