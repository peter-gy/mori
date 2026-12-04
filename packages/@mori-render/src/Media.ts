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
import type { View } from "effect/ui";
import type { Scope } from "effect";
import type { Html } from "effect/ui/html";
import { Markdown, MarkdownParser } from "effect/ui/html";
import type { Accepted, Target } from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import { RenderFrame, staticDocument } from "./Frame.ts";
import { RelationTable } from "./relation/RelationTable.ts";
import * as Svg from "./Svg.ts";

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

const pretty = (data: string) => {
  try {
    return JSON.stringify(JSON.parse(data), null, 2);
  } catch {
    return data;
  }
};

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
      h.img.class("media media-image").attrs({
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
    view: (h, { data }) => h.pre.class("media media-json").children(pretty(data)),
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

/** A cell's output or console media, drawn by its kind. */
const MediaView = <M>(h: Html.H<M>, media: Snapshot.Media, form: Form) =>
  kindOf(media).view(h, media, form);

/** Renders a cell's current relation or its ordinary media output. */
export const CellOutputView = <M>(
  h: Html.H<M>,
  target: typeof Target.Type,
  cell: Pick<Snapshot.Cell, "id" | "output" | "label">,
  operations: ReadonlyArray<string>,
  addQuery?: (event: { cell: string; accepted: Accepted }) => M,
  after: string | null = cell.id,
  form: Form = "live",
) => {
  if (cell.output === null) {
    return null;
  }
  const data = Table.source(cell.output, operations);
  if (data === null) {
    return MediaView(h, cell.output, form);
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
