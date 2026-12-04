/**
 * Draws one SVG with resvg in a process of its own and exits.
 *
 * resvg is native code, and some documents make it panic, which aborts the process it
 * runs in. `Raster` forks this module for every SVG, so a panic ends this process, and
 * the renderer reads its exit as a failed draw.
 *
 * @module
 */
import { Resvg } from "@resvg/resvg-js";
import * as Png from "../Png.ts";

/** What to draw. */
export interface Request {
  readonly svg: string;
  /** Device pixels the drawing is fitted to across. */
  readonly width: number;
  readonly background: string;
  readonly fonts: ReadonlyArray<string>;
  /** Device pixels per CSS pixel. */
  readonly scale: number;
  /** CSS pixels to skip from the top. */
  readonly offset: number;
}

/** The band drawn, its PNG in base64, or why resvg refused the document. */
export type Reply =
  | {
      readonly image: {
        readonly png: string;
        readonly width: number;
        readonly height: number;
        readonly clipped: boolean;
        readonly next: number | null;
        readonly total: number;
      };
    }
  | { readonly error: string };

const draw = (request: Request): Reply => {
  const drawn = new Resvg(request.svg, {
    fitTo: { mode: "width", value: request.width },
    background: request.background,
    font: {
      fontFiles: [...request.fonts],
      loadSystemFonts: false,
      defaultFontFamily: "Inter",
      sansSerifFamily: "Inter",
      serifFamily: "Inter",
      cursiveFamily: "Inter",
      fantasyFamily: "Inter",
      monospaceFamily: "JetBrains Mono",
    },
  }).render();
  const band = Png.cut(drawn.height, request.scale, request.offset);
  const png =
    band.top === 0 && !band.clipped
      ? new Uint8Array(drawn.asPng())
      : Png.encode(
          Png.band(new Uint8Array(drawn.pixels), drawn.width, band.top, band.height),
          drawn.width,
          band.height,
        );
  return {
    image: {
      png: Buffer.from(png).toString("base64"),
      width: drawn.width,
      height: band.height,
      clipped: band.clipped,
      next: band.next,
      total: Math.round(drawn.height / request.scale),
    },
  };
};

process.once("message", (request: Request) => {
  let reply: Reply;
  try {
    reply = draw(request);
  } catch (error) {
    reply = { error: error instanceof Error ? error.message : String(error) };
  }
  process.send?.(reply, () => process.exit(0));
});
