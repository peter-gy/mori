# @mori/render

The output components every mori surface draws a notebook's results with: the kinds of media a cell can produce, the sandboxed frame that holds untrusted HTML, and the relation table.

```ts
import { Html } from "effect/ui/html";
import { Schema } from "effect";
import * as Media from "@mori/render/Media";
import type * as Snapshot from "@mori/view/Snapshot";

const Result = Html.component({
  name: "Result",
  props: Schema.Struct({ cell: Schema.Any }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    Media.CellOutputView(
      h,
      { host: "mori-sql", notebook: "n1" },
      h.props.cell as Snapshot.Cell,
      ["mori.relation.query"],
    ),
});
```

Load `@mori/render/style.css` once in the page that mounts these components.

`Media.Kinds` is the one registry of output kinds. Each kind matches media by its MIME type, draws it, and says how it becomes pixels: an image already is, an SVG rasterizes without a browser, and HTML, Markdown and text need a browser's layout. HTML renders in a frame whose document has an opaque origin and a policy that runs no script of the output's own, so an output never acts on the page that shows it.
