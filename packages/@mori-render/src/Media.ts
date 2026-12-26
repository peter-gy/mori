/**
 * Renders what a cell produced, by the kind of media it is, for the web and for the
 * renderer alike.
 *
 * {@link Kinds} is the one registry of output kinds. Each {@link Kind} matches media by
 * its MIME type, draws it as an `effect/ui` view, and says how its pixels come about:
 * an image is already pixels, an SVG rasterizes without a browser, and HTML, Markdown
 * and text need a browser's layout. The web mounts these views in its panes, and the
 * renderer renders the same views on a server and rasterizes them, so an agent sees
 * what a person sees.
 *
 * Output is untrusted. HTML, and the HTML marimo sends for `mo.md` under
 * `text/markdown`, renders in a sandboxed {@link Frame.RenderFrame}. SVG and other
 * images render as `<img>`, which never runs script, Markdown text through
 * `effect/ui`'s parser, which keeps raw HTML as text, JSON indented, and other text as
 * it came.
 *
 * @module
 */
import { Component, Mount } from "effect/ui";
import type { View } from "effect/ui";
import { Effect, Schema, Stream } from "effect";
import type { Scope } from "effect";
import * as Bundle from "@mori/protocol/Bundle";
import * as Http from "@mori/protocol/Http";
import type { Part } from "@mori/protocol/Results";
import * as Json from "@mori/relations/Json";
import type { Html } from "effect/ui/html";
import { Markdown, MarkdownParser } from "effect/ui/html";
import type { Accepted, Target } from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import * as Approach from "./Approach.ts";
import { RenderFrame, staticDocument } from "./Frame.ts";
import { RelationOutline } from "./relation/outline.ts";
import { RelationTable } from "./relation/RelationTable.ts";
import * as Parts from "./Parts.ts";
import * as Svg from "./Svg.ts";
import * as Vega from "./Vega.ts";

/**
 * How a kind's view becomes pixels: `none` for bytes that are already an image, `svg`
 * for an SVG document a rasterizer draws without a browser, and `browser` for a view
 * that needs layout, fonts, or a frame.
 */
export type Raster = "none" | "svg" | "browser";

/**
 * How a view draws: `live` for a page that runs mori's code, as the web does, and
 * `static` for markup that must show its content with no code running, such as a
 * render saved as HTML. Only HTML differs: live, it loads into a frame once it comes
 * near, and static, the frame comes with its document and runs no script.
 */
export type Form = "live" | "static";

/** One kind of output: which media it takes, how it draws, and how it rasterizes. */
export interface Kind {
  /** A short name, such as `svg` or `markdown`, that render results report. */
  readonly id: string;
  readonly matches: (media: Snapshot.Media) => boolean;
  readonly view: <M>(
    h: Html.H<M>,
    media: Snapshot.Media,
    form: Form,
  ) => View.Content<M, Scope.Scope>;
  /** How this media becomes pixels. */
  readonly raster: (media: Snapshot.Media) => Raster;
}

const isBase64 = (data: string) => /^[A-Za-z0-9+/=\s]+$/.test(data.slice(0, 200));

/** An image's size in CSS pixels, as `<img>` width and height attributes. */
type Size = { width?: string; height?: string };

/** An SVG output's document text, decoded when it came in base64. */
export function svgText(media: Snapshot.Media): string {
  if (!isBase64(media.data) || media.data.trimStart().startsWith("<")) {
    return media.data;
  }
  try {
    const bytes = Uint8Array.from(atob(media.data.replaceAll(/\s/g, "")), (c) =>
      c.charCodeAt(0),
    );
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

type SvgImage = Size & {
  src: string;
  alt: string;
  "aria-description"?: string;
};
const svgImages = new WeakMap<Snapshot.Media, SvgImage>();

/** The `<img>` attributes of an SVG output, labelled and sized as its root declares. */
function svgImage(media: Snapshot.Media) {
  const cached = svgImages.get(media);
  if (cached) {
    return cached;
  }
  const encoded = isBase64(media.data) && !media.data.trimStart().startsWith("<");
  const payload = encoded ? media.data.replaceAll(/\s/g, "") : media.data;
  const src = encoded
    ? `data:image/svg+xml;base64,${payload}`
    : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(payload.toWellFormed())}`;
  // Read the head even for large plots, leaving the drawing in its image context.
  const head = encoded
    ? svgText({ ...media, data: payload.slice(0, (Svg.headLimit / 3) * 4) })
    : payload;
  const declared = Svg.metadata(head);
  const attributes: SvgImage = { src, alt: declared.title ?? "SVG output" };
  if (declared.description !== undefined) {
    attributes["aria-description"] = declared.description;
  }
  if (declared.width !== undefined && declared.height !== undefined) {
    attributes.width = String(declared.width);
    attributes.height = String(declared.height);
  }
  svgImages.set(media, attributes);
  return attributes;
}

/** A PNG's pixel size from its header, which reserves the image's box as an SVG's size does. */
export function imageSize(mimetype: string, data: string): Size {
  if (mimetype !== "image/png") {
    return {};
  }
  try {
    const header = atob(data.slice(0, 32));
    if (!header.startsWith("\u0089PNG")) {
      return {};
    }
    const read = (at: number) =>
      ((header.charCodeAt(at) << 24) |
        (header.charCodeAt(at + 1) << 16) |
        (header.charCodeAt(at + 2) << 8) |
        header.charCodeAt(at + 3)) >>>
      0;
    const width = read(16);
    const height = read(20);
    return width > 0 && height > 0
      ? { width: String(width), height: String(height) }
      : {};
  } catch {
    return {};
  }
}

const laidOut = new WeakMap<Snapshot.Media, string>();

/** JSON media over indented lines, or as it came when it is not JSON. */
const pretty = (media: Snapshot.Media) => {
  let text = laidOut.get(media);
  if (text === undefined) {
    try {
      text = Json.pretty(media.data);
    } catch {
      text = media.data;
    }
    laidOut.set(media, text);
  }
  return text;
};

/** Whether Markdown source parses, which it doesn't when it holds raw HTML. */
const parses = (source: string) => {
  try {
    MarkdownParser.parseMarkdown(source);
    return true;
  } catch {
    return false;
  }
};

/** The representations of a bundle mori draws best, most preferred first. */
const preferred: ReadonlyArray<(type: string, data: string) => boolean> = [
  (type) => type === "image/png" || type === "image/jpeg",
  (type) => type === "image/svg+xml",
  (type) => Vega.matches({ mimetype: type }),
  (type, data) =>
    type === "text/markdown" && !data.trimStart().startsWith("<") && parses(data),
  (type) => type === "text/html",
];

/**
 * The one representation of a bundle that mori draws: an image, then SVG, then a
 * Vega chart, then Markdown source, then HTML, then the bundle's first. Media that
 * isn't a bundle comes back as it is.
 */
export function pick(media: Snapshot.Media): Snapshot.Media {
  const all = Bundle.representations(media);
  if (all === undefined || all.size === 0) {
    return media;
  }
  for (const accepts of preferred) {
    for (const [mimetype, data] of all) {
      if (accepts(mimetype, data)) {
        return { ...media, mimetype, data };
      }
    }
  }
  const [mimetype, data] = [...all][0] ?? [media.mimetype, media.data];
  return { ...media, mimetype, data };
}

/**
 * Draws a Vega or Vega-Lite spec as an SVG image once it comes near the visible part of
 * the pane, as {@link Approach.Near} decides, and Vega has loaded. Marks the node
 * `data-settled` when it shows the chart or why it can't.
 */
export const RenderVega = Mount.make(
  "RenderVega",
  { args: { mimetype: Schema.String, data: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    Effect.gen(function* () {
      const near = yield* Approach.Near;
      yield* near(node);
      yield* Stream.runForEach(changes, (spec) =>
        Effect.promise(() =>
          Vega.svg(spec).then(
            (drawn) => {
              const image = document.createElement("img");
              image.className = "media media-image";
              image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawn)}`;
              image.alt = Svg.metadata(drawn).title ?? "Chart";
              node.replaceChildren(image);
            },
            (error: unknown) => {
              const note = document.createElement("p");
              note.className = "media media-other md-caption";
              note.textContent = `The chart did not render: ${String(error)}`;
              node.replaceChildren(note);
            },
          ),
        ).pipe(
          Effect.andThen(Effect.sync(() => node.setAttribute("data-settled", ""))),
        ),
      );
      return Component.noop;
    }),
);

/** Whether media is HTML: `text/html`, or marimo's `mo.md`, which it sends rendered. */
export const isHtml = ({ mimetype, data }: Snapshot.Media) =>
  mimetype === "text/html" ||
  (mimetype === "text/markdown" && data.trimStart().startsWith("<"));

/** Media no other kind takes, described by its type and size. */
const other: Kind = {
  id: "other",
  matches: () => true,
  view: (h, { mimetype, data }) =>
    h.p
      .class("media media-other md-caption")
      .children(`${mimetype} output, ${data.length} bytes`),
  raster: () => "browser",
};

/** The output kinds mori draws, in the order they are tried. The last takes anything. */
export const Kinds: ReadonlyArray<Kind> = [
  {
    id: "html",
    matches: isHtml,
    view: (h, media, form) =>
      form === "live"
        ? h.div.class("media media-frame").onMount(RenderFrame({ html: media.data }))
        : h.div.class("media media-frame").children(
            h.iframe.class("media media-html").attrs({
              title: "Cell output",
              sandbox: "",
              referrerpolicy: "no-referrer",
              srcdoc: staticDocument(media.data),
            }),
          ),
    raster: (media) =>
      media.mimetype === "text/html" && Svg.only(media.data) !== undefined
        ? "svg"
        : "browser",
  },
  {
    id: "svg",
    matches: (media) => media.mimetype === "image/svg+xml",
    view: (h, media) => h.img.class("media media-image").attrs(svgImage(media)),
    raster: (media) =>
      /<foreignObject[\s/>]/i.test(svgText(media)) ? "browser" : "svg",
  },
  {
    id: "image",
    matches: (media) => media.mimetype.startsWith("image/"),
    view: (h, { mimetype, data }) =>
      h.img.class("media media-image media-raster").attrs({
        src: `data:${mimetype};base64,${data}`,
        alt: "Image output",
        ...imageSize(mimetype, data),
      }),
    raster: (media) =>
      media.mimetype === "image/png" || media.mimetype === "image/jpeg"
        ? "none"
        : "browser",
  },
  {
    id: "vega",
    matches: Vega.matches,
    view: (h, media, form) =>
      form === "live"
        ? h.div
            .class("media media-vega")
            .onMount(RenderVega({ mimetype: media.mimetype, data: media.data }))
        : h.pre.class("media media-json").children(pretty(media)),
    raster: () => "browser",
  },
  {
    id: "markdown",
    matches: (media) => media.mimetype === "text/markdown",
    view: (h, { data }) => {
      // Raw HTML in the source makes the parser throw, so such Markdown shows as text.
      try {
        return Markdown.view(h, MarkdownParser.parseMarkdown(data)).class(
          "media media-markdown md-prose",
        );
      } catch {
        return h.pre.class("media media-text").children(data);
      }
    },
    raster: () => "browser",
  },
  {
    id: "json",
    matches: ({ mimetype }) =>
      mimetype === "application/json" || mimetype.endsWith("+json"),
    view: (h, media) => h.pre.class("media media-json").children(pretty(media)),
    raster: () => "browser",
  },
  {
    id: "text",
    matches: ({ mimetype }) => mimetype.startsWith("text/"),
    view: (h, { data }) => h.pre.class("media media-text").children(data),
    raster: () => "browser",
  },
  other,
];

/** The kind that draws `media`. */
export const kindOf = (media: Snapshot.Media): Kind =>
  Kinds.find((kind) => kind.matches(media)) ?? other;

/** A cell's output or console media, drawn by its kind, a bundle by the one it picks. */
export const MediaView = <M>(h: Html.H<M>, media: Snapshot.Media, form: Form) => {
  const shown = pick(media);
  return kindOf(shown).view(h, shown, form);
};

/** Renders a cell's current relation or its ordinary media output. */
/** A size such as `2.1 kB`. */
const size = (bytes: number) =>
  bytes < 1000
    ? `${bytes} B`
    : bytes < 1_000_000
      ? `${(bytes / 1000).toFixed(1)} kB`
      : `${(bytes / 1_000_000).toFixed(1)} MB`;

/** A clock time such as `09:14:32` in `zone`, or in the one of this process without it. */
const clock = (at: string, zone: string | undefined) =>
  new Date(at).toLocaleTimeString("en-GB", { hour12: false, timeZone: zone });

/**
 * The request and response behind an HTTP output, above it: the method and path, the
 * status, how long it took and how large it was, and what its validators and lifetime
 * say about the server's copy now. A page shows times in its own zone, and a server
 * passes the `zone` of whoever looks at what it renders.
 */
export const ExchangeView = <M>(
  h: Html.H<M>,
  exchange: Http.Exchange,
  zone?: string,
  now: Date = new Date(),
) => {
  const url = new URL(exchange.url, "http://host.invalid");
  const { cache } = exchange;
  const lifetime = cache.revalidated
    ? "304, the copy is still the server's"
    : cache.expires_at === null
      ? null
      : Http.expired(exchange, now)
        ? `may have changed since ${clock(cache.expires_at, zone)}`
        : `fresh until ${clock(cache.expires_at, zone)}`;

  return h.div
    .class("media-http")
    .attrs({
      "data-status": String(Math.floor(exchange.status / 100)) + "xx",
      "data-expired": Http.expired(exchange, now) ? "" : undefined,
    })
    .children(
      h.span.class("media-http-method").children(exchange.method),
      h.span
        .class("media-http-url")
        .attr("title", exchange.url)
        .children(url.pathname + url.search),
      h.span.class("media-http-status").children(String(exchange.status)),
      h.span.children(
        `${exchange.duration_ms.toFixed(exchange.duration_ms < 10 ? 1 : 0)} ms`,
      ),
      h.span.children(size(exchange.bytes)),
      cache.etag !== null &&
        h.span.class("media-http-etag").attr("title", "ETag").children(cache.etag),
      lifetime !== null && h.span.class("media-http-cache").children(lifetime),
    );
};

export const CellOutputView = <M>(
  h: Html.H<M>,
  target: typeof Target.Type,
  cell: Pick<Snapshot.Cell, "id" | "output" | "label">,
  operations: ReadonlyArray<string>,
  addQuery?: (event: { cell: string; accepted: Accepted }) => M,
  after: string | null = cell.id,
  form: Form = "live",
  zone?: string,
) => {
  if (cell.output === null) {
    return null;
  }
  const exchange = cell.output.exchange;
  const body = OutputBody(h, target, cell, operations, addQuery, after, form);

  return exchange === undefined
    ? body
    : h.div.class("media-exchange").children(ExchangeView(h, exchange, zone), body);
};

/** The numbers, charts and media of an output that describes them as data. */
export const ResultParts = <M>(
  h: Html.H<M>,
  parts: ReadonlyArray<Part>,
  form: Form = "live",
) => Parts.PartsView(h, parts, (part) => MediaView(h, part, form));

/** What an output shows: its media, or the table it describes. */
const OutputBody = <M>(
  h: Html.H<M>,
  target: typeof Target.Type,
  cell: Pick<Snapshot.Cell, "id" | "output" | "label">,
  operations: ReadonlyArray<string>,
  addQuery: ((event: { cell: string; accepted: Accepted }) => M) | undefined,
  after: string | null,
  form: Form,
) => {
  if (cell.output === null) {
    return null;
  }
  const data = Table.source(cell.output, operations);
  if (data === null) {
    return cell.output.results === undefined
      ? MediaView(h, cell.output, form)
      : ResultParts(h, cell.output.results.parts, form);
  }
  const props = { target, data, label: cell.label };
  // A rerun that returns the same columns updates the mounted grid, which keeps its
  // column widths, scroll and filters and shows the earlier rows until the new
  // ones load. A result with other columns starts a fresh grid.
  return RelationTable(h, {
    key: JSON.stringify([
      cell.id,
      target.host,
      target.notebook,
      data.source.kind,
      data.columns,
    ]),
    props:
      data.source.kind === "host" && operations.includes("mori.sql.selection")
        ? {
            ...props,
            sqlSelection: {
              after,
              editable: addQuery !== undefined && operations.includes("notebook.edit"),
            },
          }
        : props,
    onEmit: { AddedQueryCell: (event) => addQuery?.(event) },
  });
};

/**
 * The place of an output nobody is near, or null for one that is drawn as it is: a table's
 * outline at its size, and an empty frame for HTML and charts, which wait anyway.
 */
export const WaitingOutputView = <M>(
  h: Html.H<M>,
  cell: Pick<Snapshot.Cell, "output" | "label">,
  operations: ReadonlyArray<string>,
) => {
  if (cell.output === null) {
    return null;
  }
  const data = Table.source(cell.output, operations);
  if (data !== null) {
    return RelationOutline(h, { data, label: cell.label });
  }
  const { id } = kindOf(pick(cell.output));
  if (cell.output.results !== undefined) {
    return null;
  }
  return cell.output.exchange === undefined && (id === "html" || id === "vega")
    ? h.div.class("media media-frame")
    : null;
};

/** Finds the tables on a page that show no rows yet or could not read them. */
export const incomplete = ".relation-table[data-incomplete]";

/**
 * Whether server markup holds a table {@link incomplete} finds. Output can't write this
 * tag, because its text escapes `<` and its attributes escape quotes.
 */
export const isIncomplete = (html: string) =>
  html.includes('<section class="relation-table" data-incomplete');

/** One entry an execution wrote: a line of stdout or stderr, or media. */
export const ConsoleEntryView = <M>(
  h: Html.H<M>,
  entry: Snapshot.ConsoleEntry,
  form: Form = "live",
) =>
  entry.media === null
    ? h.pre
        .key(entry.id)
        .class("console-line")
        .attr("data-stream", entry.stream)
        .children(entry.text)
    : h.div
        .key(entry.id)
        .class("console-media")
        .children(MediaView(h, entry.media, form));
