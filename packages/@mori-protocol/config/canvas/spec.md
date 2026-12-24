# Canvas

mori's web client and agents lay a notebook's cells and frames out on a canvas, which the notebook keeps in `app_config["mori.canvas"]`. Clients write it with [`mori.notebook.configure`](../../extensions/config/spec.md) and read it from the `document` record, so every browser and agent sees the same arrangement. The canvas is a document configuration schema private to mori's clients: it travels in the app config that `mori.notebook.configure` writes and the `document` record carries, with no endpoint or stream object of its own, and only mori's clients read it. The [Effect module](../../src/config/canvas.ts) defines the schema and `placeFrames`.

## Shape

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

`arrangement` is one of `down`, `across`, `engines`, `document`, and `free`. `positions` holds places keyed by the cell's name, by its id when it has no name, or by `frame:<id>` for a frame. A point `{ "x", "y" }` places a node in the free arrangement. A frame's place may instead be relative, `{ "right_of": anchor }` or `{ "below": anchor }`, where the anchor is `cells` for the box around every cell, a cell's key, or `frame:<id>`. A relative place holds in every arrangement, 160 units to the right of the anchor and top-aligned, or 80 units below it and left-aligned. A frame without a place that holds, or whose relative place names no node, sits 80 units below the frame before it, or to the right of the cells when it comes first, and moves down to the first free room when another frame already takes that one. `placeFrames` in the [Effect module](../../src/config/canvas.ts) resolves these rules for every client. A frame's `layout` is a cell name, `{ "cell", "width" }`, or a `row`, `column`, or `grid` of layouts, where a grid takes `columns`. Frame ids are unique within the canvas. A frame that names a missing cell keeps it and shows it as missing, so renaming a cell never drops a frame.

A notebook without `mori.canvas` shows dependency layers down with no frames. Each viewer keeps their own pan and zoom.

## Notebooks a host cannot configure

A host that does not list `mori.notebook.configure`, such as `marimo edit`, keeps no canvas in its documents. A mori client then keeps the canvas of a notebook file at `layouts/<notebook stem>.canvas.json` beside the file, as marimo keeps grid and slide layouts, with the same JSON as `mori.canvas`.

Only a missing file is an empty canvas. A client that cannot read or decode the file, such as one a newer version wrote, reports it and leaves it as it is. A client replaces the file only while it is still the revision it read, and otherwise applies its change to the new one, so writers in different processes keep each other's changes.
