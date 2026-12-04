/**
 * Renders what a notebook shows, a cell's output, a frame or the canvas, as an image
 * or as markup.
 *
 * {@link Interface.render} takes a notebook's {@link Snapshot.Snapshot} and a
 * {@link Request}, renders the {@link Root.Root} component on the server with
 * `HtmlServer.renderToHtml`, and plans how its pixels come about from the
 * {@link Media.Kinds} in it. A lone PNG or JPEG output passes through, a lone SVG
 * draws with resvg, and everything else draws in a browser. Tables read their rows
 * through the `@mori/view/Gateway` service in context, so the caller decides whose
 * connection a render uses.
 *
 * Images are at most {@link Raster.longEdge} device pixels on their long edge. A cell
 * renders at twice its CSS width while that fits, and a taller output comes in bands
 * that say where the next one starts.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import { HtmlServer } from "effect/ui/html";
import type * as Gateway from "@mori/view/Gateway";
import type * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import { Context, Effect, Layer, Schema } from "effect";
import * as Media from "./Media.ts";
import * as Png from "./Png.ts";
import * as Raster from "./Raster.ts";
import { RenderProblem } from "./Raster.ts";
import * as Root from "./Root.ts";
import * as Svg from "./Svg.ts";

export { RenderProblem } from "./Raster.ts";

/** What to render and how. Exactly one of `cell`, `frame` and `canvas` names the target. */
export const Request = Schema.Struct({
  cell: Schema.optionalKey(
    Schema.String.annotate({
      description: "A cell's id or name, or a variable it defines.",
    }),
  ),
  frame: Schema.optionalKey(
    Schema.String.annotate({ description: "A frame id from the notebook's canvas." }),
  ),
  canvas: Schema.optionalKey(
    Schema.Literal(true).annotate({ description: "Render the whole canvas." }),
  ),
  width: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 240, maximum: 1600 })).annotate({
      description: "CSS pixels a cell's output lays out at. Defaults to 720.",
    }),
  ),
  theme: Schema.optionalKey(
    Raster.Theme.annotate({ description: "Defaults to light." }),
  ),
  format: Schema.optionalKey(
    Schema.Literals(["png", "svg", "html"]).annotate({
      description:
        "png, svg for an SVG output, or html for the markup with its styles. Defaults to png.",
    }),
  ),
  offset: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "CSS pixels to skip from the top, the `next_offset` of a clipped render.",
    }),
  ),
});
export type Request = typeof Request.Type;

/** How a render's pixels came about. */
export const Renderer = Schema.Literals(["image", "resvg", "chromium", "server"]);

/** What a render shows and how, without its bytes. */
export const Metadata = Schema.Struct({
  target: Schema.Struct({
    kind: Schema.Literals(["cell", "frame", "canvas"]),
    id: Schema.String,
    label: Schema.String,
    /** The cell's freshness, so a picture of an outdated result says so. */
    status: Schema.optionalKey(Schema.String),
    execution: Schema.optionalKey(Schema.NullOr(Schema.String)),
    cells: Schema.optionalKey(Schema.Number),
  }),
  format: Schema.Literals(["png", "svg", "html"]),
  mime_type: Schema.String,
  /** Device pixels, for an image. */
  width: Schema.optionalKey(Schema.Number),
  height: Schema.optionalKey(Schema.Number),
  scale: Schema.optionalKey(Schema.Number),
  bytes: Schema.Number,
  alt: Schema.String,
  renderer: Renderer,
  clipped: Schema.Boolean,
  next_offset: Schema.optionalKey(Schema.Number),
  notes: Schema.Array(Schema.String),
  /** A digest of everything the image depends on, the same for the same picture. */
  key: Schema.String,
});
export type Metadata = typeof Metadata.Type;

/** A render's bytes and what they show. */
export interface Rendered {
  readonly metadata: Metadata;
  readonly data: Uint8Array;
}

/** What {@link Interface.render} reads. */
export interface Input {
  readonly target: Notebook.Target;
  readonly snapshot: Snapshot.Snapshot;
  readonly request: Request;
}

export interface Interface {
  readonly render: (
    input: Input,
  ) => Effect.Effect<Rendered, RenderProblem, Gateway.Service>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/render/Render",
) {}

/** The width a cell lays out at by default, in CSS pixels. */
export const defaultWidth = 720;

/** Device pixels per CSS pixel: 2 while the image fits the long edge, less for wide ones. */
export const scaleFor = (width: number) =>
  Math.min(2, Math.floor((Raster.longEdge / width) * 100) / 100);

/** Bumped when a change to the renderer changes its pictures, so cached ones expire. */
const version = "1";

/** The cell a reference names: its id, its name, or the one cell defining that variable. */
export function cellOf(
  snapshot: Snapshot.Snapshot,
  reference: string,
): Effect.Effect<Snapshot.Cell, RenderProblem> {
  const exact =
    snapshot.cells.find((cell) => cell.id === reference) ??
    snapshot.cells.find((cell) => cell.name === reference);
  if (exact !== undefined) {
    return Effect.succeed(exact);
  }
  const defining = snapshot.cells.filter((cell) => cell.defs.includes(reference));
  if (defining.length === 1 && defining[0] !== undefined) {
    return Effect.succeed(defining[0]);
  }
  return Effect.fail(
    new RenderProblem({
      title: defining.length > 1 ? "Which cell?" : "Unknown cell",
      detail:
        defining.length > 1
          ? `${defining.length} cells define \`${reference}\`.`
          : `No cell has the id or name \`${reference}\` or defines it.`,
      next: "Call notebook_read for every cell's id, name and the names it defines.",
    }),
  );
}

/** What a cell's result shows when it is a single image the renderer can draw alone. */
function leafOf(cell: Snapshot.Cell, operations: ReadonlyArray<string>) {
  const media = cell.output;
  if (
    cell.error !== null ||
    media === null ||
    Table.source(media, operations) !== null
  ) {
    return undefined;
  }
  const raster = Media.kindOf(media).raster(media);
  return raster === "browser" ? undefined : { media, raster };
}

const marimoWidget = /<marimo-([a-z0-9-]+)\b[^>]*>\s*<\/marimo-[a-z0-9-]+>/gi;

/** What the picture of `cells` can't show, such as widgets that need marimo. */
function notesOf(cells: ReadonlyArray<Snapshot.Cell>): ReadonlyArray<string> {
  const widgets = cells.flatMap((cell) =>
    cell.output !== null && Media.isHtml(cell.output)
      ? [...cell.output.data.matchAll(marimoWidget)].map((match) => match[1] ?? "")
      : [],
  );
  const notes: Array<string> = [];
  if (widgets.length > 0) {
    notes.push(
      `${widgets.length} interactive marimo ${widgets.length === 1 ? "widget appears" : "widgets appear"} as a placeholder (${[...new Set(widgets)].join(", ")}).`,
    );
  }
  for (const cell of cells) {
    if (cell.status === "outdated") {
      notes.push(`${cell.label} is outdated: the picture shows its last result.`);
    }
  }
  return notes;
}

/** The text an image stands for, from an SVG's own title and description or the cell. */
function altOf(cell: Snapshot.Cell): string {
  if (cell.output !== null) {
    const media = cell.output;
    const text = media.mimetype === "image/svg+xml" ? Media.svgText(media) : media.data;
    if (media.mimetype === "image/svg+xml" || Svg.only(text) !== undefined) {
      const declared = Svg.metadata(text);
      const parts = [declared.title, declared.description].filter(
        (part) => part !== undefined,
      );
      if (parts.length > 0) {
        return parts.join(". ");
      }
    }
  }
  return `The output of ${cell.label}`;
}

const digest = (value: unknown) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, 32);

/** The stylesheets a saved render carries inline, with their imports resolved. */
const stylesheet = Effect.promise(async () => {
  const inline = async (url: URL): Promise<string> => {
    const text = await NodeFs.readFile(url, "utf8");
    const parts: Array<string> = [];
    for (const line of text.split("\n")) {
      const imported = /^@import\s+"(\.[^"]+)";\s*$/.exec(line)?.[1];
      if (imported !== undefined) {
        parts.push(await inline(new URL(imported, url)));
      } else if (!line.startsWith("@import")) {
        parts.push(line);
      }
    }
    return parts.join("\n");
  };
  const design = await inline(new URL(import.meta.resolve("@mori/design/style.css")));
  const own = await inline(new URL("./style.css", import.meta.url));
  return `${design}\n${own}`;
});

/** A standalone HTML document of the server's markup, its styles inline and no script. */
const document = (html: string, theme: Raster.Theme, title: string, css: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="${theme}"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src about:; font-src data:"><title>${title.replaceAll("<", "&lt;")}</title><style>${css}\nhtml{color-scheme:${theme}}body{margin:0;background:var(--surface)}</style></head><body>${html}</body></html>`;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Builds the service over a raster. */
export const make = Effect.gen(function* () {
  const raster = yield* Raster.Service;
  const css = yield* stylesheet;

  const render = Effect.fnUntraced(function* ({ target, snapshot, request }: Input) {
    const width = request.width ?? defaultWidth;
    const theme = request.theme ?? "light";
    const format = request.format ?? "png";
    const offset = request.offset ?? 0;
    const scale = scaleFor(width);

    const named = [request.cell, request.frame, request.canvas].filter(
      (value) => value !== undefined,
    ).length;
    if (named !== 1 || request.cell === undefined) {
      return yield* new RenderProblem({
        title: "Name one target",
        detail: "A render takes exactly one of `cell`, `frame` and `canvas`.",
        next: "Pass a cell's id or name, a frame id, or canvas: true.",
      });
    }
    const cell = yield* cellOf(snapshot, request.cell);

    const shown = {
      kind: "cell" as const,
      id: cell.id,
      label: cell.label,
      status: cell.status,
      execution: cell.execution,
    };
    const key = digest({
      version,
      target,
      cell: cell.id,
      execution: cell.execution,
      status: cell.status,
      output: cell.output?.preview?.revision ?? cell.output?.data.length ?? null,
      relation: cell.output?.relation?.revision ?? null,
      error: cell.error,
      console: cell.console.map((entry) => entry.id),
      width,
      theme,
      format,
      offset,
    });
    const alt = altOf(cell);
    const notes = notesOf([cell]);
    const leaf = leafOf(cell, snapshot.operations);
    const base = { target: shown, alt, notes: [...notes], key };

    if (format === "svg") {
      if (leaf?.raster !== "svg") {
        return yield* new RenderProblem({
          title: "This output isn't an SVG",
          detail: `${cell.label} shows ${cell.output?.mimetype ?? "no output"}.`,
          next: "Render it as png or html.",
        });
      }
      const svg = Svg.only(Media.svgText(leaf.media)) ?? Media.svgText(leaf.media);
      const data = new TextEncoder().encode(svg);
      return {
        metadata: {
          ...base,
          format,
          mime_type: "image/svg+xml",
          bytes: data.length,
          renderer: "server",
          clipped: false,
        },
        data,
      } satisfies Rendered;
    }

    if (format === "png" && leaf?.raster === "none") {
      const data = Uint8Array.from(atob(leaf.media.data.replaceAll(/\s/g, "")), (c) =>
        c.charCodeAt(0),
      );
      const metadata: Mutable<Metadata> = {
        ...base,
        format,
        mime_type: leaf.media.mimetype,
        scale: 1,
        bytes: data.length,
        renderer: "image",
        clipped: false,
      };
      const size = Png.size(data);
      if (size !== undefined) {
        metadata.width = size.width;
        metadata.height = size.height;
      }
      return { metadata, data } satisfies Rendered;
    }

    if (format === "png" && leaf?.raster === "svg") {
      const text = Media.svgText(leaf.media);
      const image = yield* raster.svg(Svg.only(text) ?? text, {
        width,
        scale,
        theme,
        offset,
      });
      return imageResult(base, image, scale, "resvg");
    }

    const props = {
      target,
      operations: snapshot.operations,
      form: format === "html" ? ("static" as const) : ("live" as const),
      width,
      shown: { _tag: "Cell" as const, cell },
    };
    const rendered = yield* HtmlServer.renderToHtml(Root.Root, props, {
      budget: "2 seconds",
      includeProps: true,
    }).pipe(Effect.scoped);

    if (format === "html") {
      const data = new TextEncoder().encode(
        document(rendered.html, theme, cell.label, css),
      );
      return {
        metadata: {
          ...base,
          format,
          mime_type: "text/html",
          bytes: data.length,
          renderer: "server",
          clipped: false,
        },
        data,
      } satisfies Rendered;
    }

    const image = yield* raster.page(
      { html: rendered.html, state: rendered.state },
      { width, scale, theme, offset },
    );
    return imageResult(base, image, scale, "chromium");
  });

  return Service.of({ render });
});

function imageResult(
  base: Pick<Metadata, "target" | "alt" | "notes" | "key">,
  image: Raster.Image,
  scale: number,
  renderer: "resvg" | "chromium",
): Rendered {
  const metadata: Mutable<Metadata> = {
    ...base,
    format: "png",
    mime_type: "image/png",
    width: image.width,
    height: image.height,
    scale,
    bytes: image.png.length,
    renderer,
    clipped: image.clipped,
  };
  if (image.next !== null) {
    metadata.next_offset = image.next;
  }
  return { metadata, data: image.png };
}

/** Provides {@link Service} over the raster in context. */
export const layer: Layer.Layer<Service, never, Raster.Service> = Layer.effect(
  Service,
  make,
);
