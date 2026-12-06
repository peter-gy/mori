import { describe, expect, it } from "@effect/vitest";
import { Html, HtmlServer } from "effect/ui/html";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import { Effect, Layer, Schema } from "effect";
import * as Chart from "@mori/design/Chart";
import * as Media from "../src/Media.ts";
import * as Svg from "../src/Svg.ts";

const scene =
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" role="img"><title>Fireflies &amp; dusk</title><desc>12 lights\n  over a field</desc><g><title>a nested label</title></g><circle r="4"/></svg>';
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR42mNk+M9QzwAEjDAGACCDAv8cI7IoAAAAAElFTkSuQmCC";

const Root = Html.component({
  name: "Root",
  props: Schema.Struct({
    outputs: Schema.Array(
      Schema.Struct({ mimetype: Schema.String, data: Schema.String }),
    ),
    form: Schema.Literals(["live", "static"]),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div.children(
      h.props.outputs.map((output, index) =>
        Media.CellOutputView(
          h,
          { host: "h", notebook: "n" },
          { id: `c${index}`, label: `cell ${index}`, output },
          [],
          undefined,
          null,
          h.props.form,
        ),
      ),
    ),
});

/** The markup the server renders for `outputs`, without hydration comments. */
const render = (outputs: ReadonlyArray<Snapshot.Media>, form: Media.Form = "live") =>
  HtmlServer.renderToHtml(Root, { outputs, form }, { budget: "2 seconds" }).pipe(
    Effect.provide(
      Layer.mergeAll(Notebook.Live.layer, Notebook.Edit.layer).pipe(
        Layer.provideMerge(Gateway.layer({ origin: "http://127.0.0.1:9" })),
      ),
    ),
    Effect.scoped,
    Effect.map((rendered) => rendered.html.replaceAll(/<!--[^>]*-->/g, "")),
  );

describe("output kinds on the server", () => {
  it.effect("labels an SVG image with its title and description and sizes it", () =>
    Effect.gen(function* () {
      const html = yield* render([{ mimetype: "image/svg+xml", data: scene }]);
      expect(html).toContain('alt="Fireflies &amp; dusk"');
      expect(html).toContain('aria-description="12 lights over a field"');
      expect(html).toContain('width="320"');
      expect(html).toContain('height="180"');
    }),
  );

  it.effect("reads the labels of a base64 SVG", () =>
    Effect.gen(function* () {
      const html = yield* render([
        { mimetype: "image/svg+xml", data: Buffer.from(scene).toString("base64") },
      ]);
      expect(html).toContain('alt="Fireflies &amp; dusk"');
    }),
  );

  it.effect("sizes a PNG from its header", () =>
    Effect.gen(function* () {
      const html = yield* render([{ mimetype: "image/png", data: png }]);
      expect(html).toMatch(/<img[^>]*width="2"[^>]*height="3"/);
    }),
  );

  it.effect("renders Markdown source as headings and tables", () =>
    Effect.gen(function* () {
      const html = yield* render([
        {
          mimetype: "text/markdown",
          data: "# Coffee\n\n| kind | cups |\n|---|---|\n| latte | 12 |",
        },
      ]);
      expect(html).toMatch(/<h1[^>]*>Coffee<\/h1>/);
      expect(html).toMatch(/<td[^>]*>latte<\/td>/);
    }),
  );

  it.effect("leaves a live HTML output to its frame and embeds a static one", () =>
    Effect.gen(function* () {
      const output = {
        mimetype: "text/html",
        data: "<b>bold</b><marimo-slider></marimo-slider>",
      };
      const live = yield* render([output]);
      expect(live).toMatch(/<div class="media media-frame"><\/div>/);
      const fixed = yield* render([output], "static");
      expect(fixed).toMatch(/<iframe[^>]*\ssandbox[\s>]/);
      expect(fixed).toContain("&lt;b&gt;bold&lt;/b&gt;");
      expect(fixed).toContain("Interactive slider");
      expect(fixed).not.toContain("script-src");
    }),
  );

  it.effect("indents JSON", () =>
    Effect.gen(function* () {
      const html = yield* render([{ mimetype: "application/json", data: '{"a":1}' }]);
      expect(html).toContain('<pre class="media media-json">{\n  "a": 1\n}</pre>');
    }),
  );

  it.effect("renders an inline table's rows as grid cells", () =>
    Effect.gen(function* () {
      const resource = {
        schema: {
          fields: [
            { name: "drink", type: "string" },
            { name: "cups", type: "integer" },
          ],
        },
        data: [
          { drink: "latte", cups: 12 },
          { drink: "tea", cups: 7 },
        ],
      };
      const html = yield* render([
        {
          mimetype: "application/vnd.dataresource+json",
          data: JSON.stringify(resource),
        },
      ]);
      const cells = [...html.matchAll(/role="gridcell"[^>]*>(?:<[^>]*>)*([^<]*)/g)].map(
        (match) => match[1],
      );
      expect(cells).toEqual(expect.arrayContaining(["latte", "tea"]));
    }),
  );
});

const raster = (media: Snapshot.Media) => Media.kindOf(media).raster(media);

describe("how each kind becomes pixels", () => {
  it("passes images through, rasterizes SVG and leaves the rest to a browser", () => {
    expect(raster({ mimetype: "image/png", data: png })).toBe("none");
    expect(raster({ mimetype: "image/svg+xml", data: scene })).toBe("svg");
    expect(raster({ mimetype: "text/html", data: scene })).toBe("svg");
    expect(raster({ mimetype: "text/html", data: `<p>Hi</p>${scene}` })).toBe(
      "browser",
    );
    expect(raster({ mimetype: "text/markdown", data: "# Hi" })).toBe("browser");
    expect(
      raster({
        mimetype: "image/svg+xml",
        data: '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>',
      }),
    ).toBe("browser");
  });
});

const bundle = (representations: Record<string, string>) =>
  Media.pick({
    mimetype: "application/vnd.marimo+mimebundle",
    data: JSON.stringify(representations),
  });

describe("bundles", () => {
  it("picks an SVG over the HTML around it", () => {
    expect(
      bundle({ "text/html": `<div>${scene}</div>`, "image/svg+xml": scene }),
    ).toEqual({
      mimetype: "image/svg+xml",
      data: scene,
    });
  });

  it("picks Markdown source over its HTML, unless the source holds raw HTML", () => {
    expect(
      bundle({ "text/html": "<h1>Hi</h1>", "text/markdown": "# Hi" }).mimetype,
    ).toBe("text/markdown");
    expect(
      bundle({ "text/html": "<h1>Hi</h1><img>", "text/markdown": "# Hi\n\n<img>" })
        .mimetype,
    ).toBe("text/html");
  });

  it("leaves media that isn't a bundle as it is", () => {
    const media = { mimetype: "text/plain", data: "3" };
    expect(Media.pick(media)).toBe(media);
  });
});

describe("SVG metadata", () => {
  it("reads only the root's own title and description", () => {
    expect(Svg.metadata(scene)).toEqual({
      title: "Fireflies & dusk",
      description: "12 lights over a field",
      width: 320,
      height: 180,
    });
  });

  it("skips a prolog and comments", () => {
    expect(
      Svg.metadata(
        '<?xml version="1.0"?>\n<!-- made by hand --><svg viewBox="0 0 4 4"><title>&#x2192; east</title></svg>',
      ),
    ).toEqual({ title: "→ east" });
  });

  it("takes a root's aria-label when it has no title", () => {
    expect(Svg.metadata('<svg aria-label="Waits &amp; queues"><g/></svg>')).toEqual({
      title: "Waits & queues",
    });
  });

  it("declares nothing for a document whose root isn't svg", () => {
    expect(Svg.metadata("<div><svg><title>inner</title></svg></div>")).toEqual({});
  });

  it("finds an HTML fragment that is only an SVG", () => {
    expect(Svg.only(`  ${scene}\n`)?.replace(Chart.style, "")).toBe(scene);
    expect(Svg.only('<svg width="2"><rect/></svg>')?.replace(Chart.style, "")).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="2"><rect/></svg>',
    );
    expect(Svg.only(`${scene}${scene}`)).toBeUndefined();
    expect(Svg.only(`<p>${scene}</p>`)).toBeUndefined();
  });

  it("gives an SVG lifted out of HTML the chart theme its frame carries", () => {
    const image = Svg.only(scene) ?? "";
    expect(
      image.startsWith(
        `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" role="img">${Chart.style}`,
      ),
    ).toBe(true);
    expect(Svg.metadata(image)).toEqual(Svg.metadata(scene));
    expect(Svg.only(image)).toBe(image);
  });

  it("resolves an SVG's color scheme rules for the theme a rasterizer draws", () => {
    const document =
      "<svg><style>rect{fill:#fff}@media (prefers-color-scheme: dark){rect{fill:#000}g{stroke:#111}}@media (prefers-color-scheme:light){circle{fill:red}}</style><rect/></svg>";
    expect(Svg.scheme(document, "dark")).toBe(
      "<svg><style>rect{fill:#fff}rect{fill:#000}g{stroke:#111}</style><rect/></svg>",
    );
    expect(Svg.scheme(document, "light")).toBe(
      "<svg><style>rect{fill:#fff}circle{fill:red}</style><rect/></svg>",
    );
    expect(Svg.scheme("<svg><rect/></svg>", "dark")).toBe("<svg><rect/></svg>");
  });
});
