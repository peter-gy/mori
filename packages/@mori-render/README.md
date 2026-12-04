# @mori/render

`@mori/render` draws what a notebook shows, a cell's output, a frame of tiles, or the whole canvas, with the same components in the web app and on a server, and turns a server render into a PNG, an SVG, or a standalone HTML page.

```ts
import { Effect, Layer } from "effect";
import * as Chromium from "@mori/render/Chromium";
import * as Render from "@mori/render/Render";
import * as Gateway from "@mori/view/Gateway";
import type * as Snapshot from "@mori/view/Snapshot";

declare const snapshot: Snapshot.Snapshot;

const program = Effect.gen(function* () {
  const renderer = yield* Render.Service;
  const rendered = yield* renderer.render({
    target: { host: "mori-compose", notebook: "coffee.mori" },
    snapshot,
    request: { cell: "chart", width: 720 },
  });
  return rendered.metadata; // { format: "png", width: 1440, renderer: "resvg", alt: "…" }
}).pipe(
  Effect.provide(
    Render.layer.pipe(Layer.provide(Chromium.layer({ web: "apps/@mori-web/dist" }))),
  ),
  Effect.provide(Gateway.layer({ origin: "http://127.0.0.1:2780" })),
);
```

`Media.Kinds` is the one registry of output kinds. Each kind matches media by its MIME type, draws it as an `effect/ui` view, and says how it becomes pixels: a PNG or JPEG already is pixels, an SVG rasterizes with resvg, and HTML, Markdown, text and tables need a browser's layout. A host that can show an output more simply than as HTML sends both in a marimo mimebundle, such as a chart's SVG beside its HTML or a Markdown cell's source beside the page it renders, and `Media.pick` draws the simplest one. Vega and Vega-Lite specs, as marimo sends Altair charts, draw as SVG. The web app loads `@mori/render/style.css` once and mounts the views in its panes.

`Render.render` takes a notebook snapshot and a request that names one target: a `cell` by id, name, or a variable it defines, a `frame` by its id in the notebook's canvas, or `canvas: true`. It renders the target on the server with `HtmlServer.renderToHtml`, reading table rows through the `@mori/view/Gateway` service in context, and plans the pixels from the output's kind. `format` is `png` by default, `svg` for an SVG output, or `html` for the server markup as a page with its styles inline and no script. A cell lays out at `width` CSS pixels, 720 by default, and draws at twice that while the image fits 1568 device pixels on its long edge. A frame lays out at its own size and scales to fit. The canvas lays out on a board as large as its nodes at 80% zoom, the zoom at which its text reads, as wide as an image may be, and only a canvas wider than that draws smaller, with a note that says so. A taller image comes in bands: the metadata says `clipped` and gives `next_offset` for the next band. Every render reports its target and the cell's freshness, its `alt` text from an SVG's `<title>` and `<desc>` or the cell, and `notes` on what the picture can't show, such as marimo widgets or the rows a table leaves out.

resvg draws each SVG in a short-lived process of its own, because some documents make its native code panic, which aborts the process it runs in. Such a draw fails with `Raster.Crashed`, and the render draws that output in Chromium instead, with a note that says so.

`Chromium.layer` draws pages in one headless Chromium per process, through the web build's `render.html`, which hydrates the server's markup and runs the web's sandboxed frames for output HTML. The first page that needs it installs Playwright's headless shell into mori's cache, `$XDG_CACHE_HOME/mori/browsers`, and a render that needs no browser never installs or starts one. Two pages draw at once, and the browser closes a minute after its last render. Each page gets a fresh browser context that answers its own files and its tables' relation queries and aborts every other request, so output never reaches the network. `Raster.layerSvg` draws images and SVG alone.

`Endpoint.make` answers the gateway's `POST /api/hosts/<id>/render`, whose body is a notebook and a render request, by opening the notebook's stream with the host's own credentials. `Cache` keeps renders by a key that digests what `Key.dependencies` says the picture depends on, the cells' results, a frame's layout with its tiles' widths, the whole canvas for a canvas render, and the request's width, theme, format and offset, in memory and, for `mori agent`, in `$XDG_CACHE_HOME/mori/renders`, so the same picture draws once and a canvas patch draws a frame again.

`specs/Browser.tla.ts` and `specs/Cache.tla.ts` model the browser's lifecycle and the cache, which the tests drive against their models.
