# Notebook app config

A notebook's document carries `app_config`, the settings that travel with the file. mori clients keep two shared values there: the canvas, under `mori.canvas`, and the notebook's own guidance for agents, under `mori.guide`. Every client reads them from the `document` record on the notebook stream, and changes them with `mori.notebook.configure`.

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

| Key            | Value                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| `mori.canvas`  | A canvas as `@mori/protocol/Canvas` defines it, or null. Anything else answers `400 invalid-request`. |
| `mori.guide`   | Markdown text, or null. Anything else answers `400 invalid-request`.                                  |
| other `mori.*` | Owned by the host, such as the link state a composite host keeps in `mori.links`. Answers `403`.      |

Other keys, such as marimo's `width` or `app_title`, take any JSON value.

## The canvas

```json
{
  "version": 1,
  "arrangement": "free",
  "positions": {
    "community": { "x": 0, "y": 0 },
    "frame:bill": { "right_of": "cells" }
  },
  "frames": [
    {
      "id": "bill",
      "title": "What the conference costs",
      "layout": {
        "row": [
          { "cell": "travel", "width": 620 },
          { "column": ["journeys", "verdict"] }
        ]
      }
    }
  ]
}
```

`arrangement` is one of `down`, `across`, `engines`, `document`, and `free`. `positions` holds places keyed by the cell's name, by its id when it has no name, or by `frame:<id>` for a frame. A point `{ "x", "y" }` places a node in the free arrangement. A frame's place may instead be relative, `{ "right_of": anchor }` or `{ "below": anchor }`, where the anchor is `cells` for the box around every cell, a cell's key, or `frame:<id>`. A relative place holds in every arrangement, 160 units to the right of the anchor and top-aligned, or 80 units below it and left-aligned. A frame without a place that holds, or whose relative place names no node, sits 80 units below the frame before it, or to the right of the cells when it comes first. `placeFrames` in the [Effect module](../../src/extensions/canvas.ts) resolves these rules for every client. A frame's `layout` is a cell name, `{ "cell", "width" }`, or a `row`, `column`, or `grid` of layouts, where a grid takes `columns`. Frame ids are unique within the canvas. A frame that names a missing cell keeps it and shows it as missing, so renaming a cell never drops a frame.

A notebook without `mori.canvas` shows dependency layers down with no frames. Each viewer keeps their own pan and zoom.

## Notebooks a host cannot configure

A host that does not list `mori.notebook.configure`, such as `marimo edit`, keeps no canvas in its documents. A mori client then keeps the canvas of a notebook file at `layouts/<notebook stem>.canvas.json` beside the file, as marimo keeps grid and slide layouts, with the same JSON as `mori.canvas`.
