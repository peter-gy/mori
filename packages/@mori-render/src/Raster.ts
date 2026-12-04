/**
 * Turns SVG documents and rendered pages into PNG pixels.
 *
 * {@link Interface.svg} draws an SVG with resvg, which runs no script and loads no
 * file or URL the document names, using the Inter and JetBrains Mono faces this
 * package ships, so an SVG renders the same on every machine. {@link Interface.page}
 * draws a page the server rendered in a headless Chromium, which {@link layer} starts
 * on the first render that needs it. {@link layerSvg} draws SVG alone, and its pages
 * fail with a problem that says what to install.
 *
 * Every image is at most {@link longEdge} device pixels on its long edge. A taller
 * image is cut into bands: the result says it was clipped and at which CSS offset the
 * next band starts.
 *
 * @module
 */
import * as NodePath from "node:path";
import { Context, Effect, Layer, Schema } from "effect";
import type { Renderer } from "effect/ui";
import type * as Resvg from "@resvg/resvg-js";
import type * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Png from "./Png.ts";

/** The longest edge of an image, in device pixels, that a model reads without scaling it down. */
export const longEdge = 1568;

/** The largest SVG document the rasterizer reads. */
export const maxSvgBytes = 8 * 1024 * 1024;

/** Light or dark, as `prefers-color-scheme` emulates it. */
export const Theme = Schema.Literals(["light", "dark"]);
export type Theme = typeof Theme.Type;

/** The page colors each theme draws on, as `--surface` in `@mori/design`. */
export const surfaces: Record<Theme, string> = { light: "#ffffff", dark: "#161a22" };

/** A render failed, with what an agent or person can do next. */
export class RenderProblem extends Schema.TaggedError<RenderProblem>()(
  "RenderProblem",
  {
    title: Schema.String,
    detail: Schema.String,
    next: Schema.String,
  },
) {}

/** How to draw an image. */
export interface Options {
  /** The width the content lays out at, in CSS pixels. */
  readonly width: number;
  /** Device pixels per CSS pixel. */
  readonly scale: number;
  readonly theme: Theme;
  /** CSS pixels to skip from the top, for the band after a clipped one. */
  readonly offset: number;
}

/** A drawn image and where it was cut. */
export interface Image {
  readonly png: Uint8Array;
  /** Device pixels. */
  readonly width: number;
  readonly height: number;
  /** Device pixels per CSS pixel. */
  readonly scale: number;
  /** Whether content continues below this band. */
  readonly clipped: boolean;
  /** The CSS offset of the next band, when clipped. */
  readonly next: number | null;
  /** The content's full height in CSS pixels. */
  readonly total: number;
}

/** A relation query the render page sends, and the host's answer. */
export type Relay = (
  path: string,
  body: string,
) => Promise<{ readonly status: number; readonly type: string; readonly body: string }>;

/** A page the server rendered: its markup and the state that hydrates it. */
export interface Page {
  readonly html: string;
  readonly state: Renderer.State;
  /**
   * Answers the page's relation queries, a host path such as
   * `/notebooks/n1/executions/e1/relation/query`, from the host the server read. Tables
   * read their rows again once they hydrate. Without it, they fail to.
   */
  readonly relay?: Relay | undefined;
  /** A whole canvas, which the page lays out with the web's Canvas view. */
  readonly canvas?:
    | { readonly target: Notebook.Target; readonly snapshot: Snapshot.Snapshot }
    | undefined;
}

/** Draws SVG documents and pages. */
export interface Interface {
  readonly svg: (svg: string, options: Options) => Effect.Effect<Image, RenderProblem>;
  readonly page: (page: Page, options: Options) => Effect.Effect<Image, RenderProblem>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/render/Raster",
) {}

const fonts = NodePath.join(import.meta.dirname, "../fonts");

/** The faces resvg draws text with: Inter for sans-serif and JetBrains Mono for monospace. */
export const fontFiles = [
  "Inter-Regular.ttf",
  "Inter-Medium.ttf",
  "Inter-SemiBold.ttf",
  "Inter-Bold.ttf",
  "JetBrainsMono-Regular.ttf",
  "JetBrainsMono-Bold.ttf",
].map((file) => NodePath.join(fonts, file));

/** The band of `total` device rows an image shows from `offset`, at most {@link longEdge} tall. */
export function cut(total: number, scale: number, offset: number) {
  const top = Math.min(Math.round(offset * scale), Math.max(0, total - 1));
  const height = Math.max(1, Math.min(longEdge, total - top));
  const clipped = top + height < total;
  return {
    top,
    height,
    clipped,
    next: clipped ? Math.round((top + height) / scale) : null,
  };
}

/** The width an SVG's root declares in pixels, from `width` or else its view box. */
function declaredWidth(svg: string): number | undefined {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? "";
  const width = /\swidth\s*=\s*["']\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*["']/i.exec(
    root,
  )?.[1];
  return width === undefined ? undefined : Number.parseFloat(width);
}

const resvg = Effect.cached(
  Effect.tryPromise({
    try: () => import("@resvg/resvg-js"),
    catch: (cause) =>
      new RenderProblem({
        title: "SVG rendering is unavailable",
        detail: `resvg did not load: ${String(cause)}`,
        next: "Reinstall mori's dependencies with `bun install` and try again.",
      }),
  }),
);

/**
 * Draws `svg` at the width it declares, or the layout width when it declares none or
 * a wider one, as an `<img>` with `max-width: 100%` shows it.
 */
const svg = (loaded: Effect.Effect<typeof Resvg, RenderProblem>) =>
  Effect.fnUntraced(function* (document: string, options: Options) {
    if (document.length > maxSvgBytes) {
      return yield* new RenderProblem({
        title: "The SVG is too large",
        detail: `It has ${document.length} characters, and the renderer reads at most ${maxSvgBytes}.`,
        next: "Read the data behind the chart with relation_query or value_read.",
      });
    }
    const { Resvg } = yield* loaded;
    const css = Math.min(declaredWidth(document) ?? options.width, options.width);
    const drawn = yield* Effect.try({
      try: () =>
        new Resvg(document, {
          fitTo: { mode: "width", value: Math.max(1, Math.round(css * options.scale)) },
          background: surfaces[options.theme],
          font: {
            fontFiles,
            loadSystemFonts: false,
            defaultFontFamily: "Inter",
            sansSerifFamily: "Inter",
            serifFamily: "Inter",
            cursiveFamily: "Inter",
            fantasyFamily: "Inter",
            monospaceFamily: "JetBrains Mono",
          },
        }).render(),
      catch: (cause) =>
        new RenderProblem({
          title: "The SVG did not render",
          detail: String(cause),
          next: "Read the output's source with output_read.",
        }),
    });
    const band = cut(drawn.height, options.scale, options.offset);
    const png =
      band.top === 0 && !band.clipped
        ? new Uint8Array(drawn.asPng())
        : Png.encode(
            Png.band(new Uint8Array(drawn.pixels), drawn.width, band.top, band.height),
            drawn.width,
            band.height,
          );
    return {
      png,
      width: drawn.width,
      height: band.height,
      scale: options.scale,
      clipped: band.clipped,
      next: band.next,
      total: Math.round(drawn.height / options.scale),
    } satisfies Image;
  });

/** Pages need a browser this layer doesn't have. */
const noBrowser = (): Effect.Effect<Image, RenderProblem> =>
  Effect.fail(
    new RenderProblem({
      title: "This output needs a browser to render",
      detail:
        "HTML, tables, Markdown, text and layouts render in Chromium, which this renderer doesn't start.",
      next: "Render it with format html, or read it with output_read.",
    }),
  );

/** Draws SVG with resvg. Pages fail with a problem that names what to do instead. */
export const layerSvg: Layer.Layer<Service> = Layer.effect(
  Service,
  Effect.map(resvg, (loaded) => Service.of({ svg: svg(loaded), page: noBrowser })),
);

/** Builds a raster service whose pages go to `page`. */
export const make = (page: Interface["page"]) =>
  Effect.map(resvg, (loaded) => Service.of({ svg: svg(loaded), page }));
