/**
 * Turns SVG documents and rendered pages into PNG pixels.
 *
 * {@link Interface.svg} draws an SVG with resvg, which runs no script and loads no
 * file or URL the document names, using the Inter and JetBrains Mono faces this
 * package ships, so an SVG renders the same on every machine. Its
 * `prefers-color-scheme` rules resolve for the theme drawn, so a chart in
 * `@mori/design/Chart`'s colors shows that theme. resvg runs in a process
 * of its own for each SVG, because a document that makes its native code panic aborts
 * the process it runs in. That draw fails with {@link Crashed}, and the renderer stays
 * up. A few of these processes run at once, and more draws wait in a bounded queue, past
 * which they fail with a problem that says the renderer is busy. A draw whose caller
 * leaves gives up its process or its place.
 *
 * {@link Interface.page} draws a page the server rendered in a headless Chromium, which
 * `Chromium.layer` starts on the first render that needs it. {@link layerSvg} draws SVG
 * alone, and its pages fail with a problem that says what to do instead.
 *
 * Every image is at most `Png.longEdge` device pixels on its long edge. A taller
 * image is cut into bands: the result says it was clipped and at which CSS offset the
 * next band starts.
 *
 * @module
 */
import * as NodeChild from "node:child_process";
import * as NodePath from "node:path";
import { Context, Effect, Layer, Schema } from "effect";
import type { Duration } from "effect";
import type { Renderer } from "effect/ui";
import type * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Chart from "@mori/design/Chart";
import type * as Resvg from "./internal/resvg.ts";
import * as Turns from "./internal/turns.ts";
import { RenderProblem } from "./Problem.ts";
import * as Svg from "./Svg.ts";
import type { Theme } from "./Api.ts";

/** The largest SVG document the rasterizer reads. */
export const maxSvgBytes = 8 * 1024 * 1024;

/** The zoom at which a canvas's text reads in an image at one device pixel per CSS pixel. */
export const readableZoom = 0.8;

/** The page colors each theme draws on, the chart theme's `paper`. */
export const surfaces: Record<Theme, string> = {
  light: Chart.light.paper,
  dark: Chart.dark.paper,
};

/**
 * resvg's process ended without drawing an SVG, as when the document made its native
 * code panic. A browser may still draw the document.
 */
export class Crashed extends Schema.TaggedError<Crashed>()("@mori/render/Crashed", {
  detail: Schema.String,
}) {}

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
  /** Why parts of the page show no data, empty when everything loaded. */
  readonly missing: ReadonlyArray<string>;
  /** The zoom a whole canvas was drawn at, as its Zoom control reads it. */
  readonly zoom?: number | undefined;
}

/**
 * A relation query the render page sends, and the host's answer. The signal aborts when
 * the capture ends.
 */
export type Relay = (
  path: string,
  body: string,
  signal: AbortSignal,
) => Promise<{ readonly status: number; readonly type: string; readonly body: string }>;

/** A page the server rendered: its markup and the state that hydrates it. */
export interface Page {
  readonly html: string;
  readonly state: Renderer.State;
  /** The time zone the page runs in. Defaults to the browser's. */
  readonly zone?: string | undefined;
  /**
   * Answers the page's relation queries, a host path such as
   * `/extensions/mori.relation/notebooks/n1/executions/e1/query`, from the host the server read. Tables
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
  readonly svg: (
    svg: string,
    options: Options,
  ) => Effect.Effect<Image, RenderProblem | Crashed>;
  readonly page: (page: Page, options: Options) => Effect.Effect<Image, RenderProblem>;
  /** Names the build that draws pages, and changes with it. */
  readonly build: Effect.Effect<string>;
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

/** CSS pixels in each absolute unit. */
const pixelsIn = new Map([
  ["px", 1],
  ["pt", 96 / 72],
  ["pc", 16],
  ["in", 96],
  ["cm", 96 / 2.54],
  ["mm", 96 / 25.4],
]);

/**
 * The width an SVG's root declares, in CSS pixels, or undefined without an absolute one.
 * matplotlib declares points.
 */
function declaredWidth(svg: string): number | undefined {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? "";
  const width =
    /\swidth\s*=\s*["']\s*(\d+(?:\.\d+)?)\s*(px|pt|pc|in|cm|mm)?\s*["']/i.exec(root);
  const unit = pixelsIn.get(width?.[2]?.toLowerCase() ?? "px");
  return width === null || unit === undefined ? undefined : Number(width[1]) * unit;
}

/** How long resvg may take to draw one SVG. */
const drawTimeout = 30_000;

const child = new URL("./internal/resvg.ts", import.meta.url);

/** The message of a panic resvg printed to stderr before its process aborts. */
const panicked = (errors: string) => /panicked at [^\n]*\n([^\n]+)/.exec(errors)?.[1];

/** Draws `request` in a new resvg process, which ends after its one reply. */
const drawn = (request: Resvg.Request) =>
  Effect.callback<Image, RenderProblem | Crashed>((resume) => {
    const worker = NodeChild.fork(child, [], {
      execPath: process.execPath,
      execArgv: [],
      // Bun and Node.js share only the JSON wire format.
      serialization: "json",
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let errors = "";
    let replied = false;
    let late = false;
    // An abort can take long to end the process, so a panic answers once it is printed.
    worker.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      errors = (errors + chunk).slice(-4096);
      const panic = panicked(errors);
      if (panic !== undefined && !replied) {
        replied = true;
        clearTimeout(timer);
        worker.kill("SIGKILL");
        resume(Effect.fail(new Crashed({ detail: `resvg panicked: ${panic.trim()}` })));
      }
    });
    const timer = setTimeout(() => {
      late = true;
      worker.kill("SIGKILL");
    }, drawTimeout);
    worker.once("message", (reply: Resvg.Reply) => {
      replied = true;
      clearTimeout(timer);
      if ("error" in reply) {
        resume(
          Effect.fail(
            new RenderProblem({
              title: "The SVG did not render",
              detail: reply.error,
              next: "Read the output's source with notebook_read (`output`).",
            }),
          ),
        );
        return;
      }
      const { png, ...image } = reply.image;
      resume(
        Effect.succeed({
          ...image,
          png: new Uint8Array(Buffer.from(png, "base64")),
          scale: request.scale,
          missing: [],
        }),
      );
    });
    worker.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (replied) {
        return;
      }
      const panic = panicked(errors);
      resume(
        Effect.fail(
          new Crashed({
            detail: late
              ? `resvg took longer than ${drawTimeout / 1000} seconds.`
              : panic === undefined
                ? `resvg exited with ${signal ?? `code ${code}`}.`
                : `resvg panicked: ${panic.trim()}`,
          }),
        ),
      );
    });
    worker.once("error", (cause) => {
      clearTimeout(timer);
      if (!replied) {
        replied = true;
        resume(
          Effect.fail(
            new RenderProblem({
              title: "SVG rendering is unavailable",
              detail: `resvg did not start: ${cause.message}`,
              next: "Reinstall mori's dependencies with `bun install` and try again.",
            }),
          ),
        );
      }
    });
    worker.send(request);
    return Effect.sync(() => {
      clearTimeout(timer);
      worker.kill("SIGKILL");
    });
  });

/**
 * Draws `svg` at the width it declares, or the layout width when it declares none or
 * a wider one, as an `<img>` with `max-width: 100%` shows it.
 */
const svg = (turns: Turns.Turns, document: string, options: Options) => {
  if (document.length > maxSvgBytes) {
    return Effect.fail(
      new RenderProblem({
        title: "The SVG is too large",
        detail: `It has ${document.length} characters, and the renderer reads at most ${maxSvgBytes}.`,
        next: "Read the data behind the chart with data_query.",
      }),
    );
  }
  const css = Math.min(declaredWidth(document) ?? options.width, options.width);
  return turns.admit((turn) =>
    turn.pipe(
      Effect.andThen(
        drawn({
          // resvg has no media queries, so the document's theme rules resolve here.
          svg: Svg.scheme(document, options.theme),
          width: Math.max(1, Math.round(css * options.scale)),
          background: surfaces[options.theme],
          fonts: fontFiles,
          scale: options.scale,
          offset: options.offset,
        }),
      ),
      Effect.scoped,
    ),
  );
};

/** Pages need a browser this layer doesn't have. */
const noBrowser = (): Effect.Effect<Image, RenderProblem> =>
  Effect.fail(
    new RenderProblem({
      title: "This output needs a browser to render",
      detail:
        "HTML, tables, Markdown, text and layouts render in Chromium, which this renderer doesn't start.",
      next: "Render it with format html, or read it with notebook_read (`output`).",
    }),
  );

/** How a raster service draws pages, and how many SVGs it draws at once. */
export interface MakeOptions extends Pick<Interface, "page" | "build"> {
  /** resvg processes that run at once. Defaults to 4. */
  readonly processes?: number | undefined;
  /** SVGs that wait for a process before more are refused. Defaults to 64. */
  readonly queue?: number | undefined;
  /** How long an SVG waits for a process. Defaults to 60 seconds. */
  readonly wait?: Duration.Input | undefined;
}

/** Builds a raster service whose pages go to `page`, which draws them with `build`. */
export const make = Effect.fnUntraced(function* (options: MakeOptions) {
  const turns = yield* Turns.make({
    name: "resvg process",
    slots: options.processes ?? 4,
    queue: options.queue ?? 64,
    wait: options.wait ?? "60 seconds",
  });

  return Service.of({
    svg: (document, drawing) => svg(turns, document, drawing),
    page: options.page,
    build: options.build,
  });
});

/** Draws SVG with resvg. Pages fail with a problem that names what to do instead. */
export const layerSvg: Layer.Layer<Service> = Layer.effect(
  Service,
  make({ page: noBrowser, build: Effect.succeed("none") }),
);
