/**
 * Renders what a notebook shows, a cell's output, a frame or the canvas, as an image
 * or as markup.
 *
 * {@link Interface.render} takes a notebook's {@link Snapshot.Snapshot} and a
 * {@link Api.Request}, resolves them to the {@link Scene.Scene} it draws from, renders the
 * {@link Root.Root} component on the server with `HtmlServer.renderToHtml`, and plans how
 * its pixels come about from the {@link Media.Kinds} in it. A lone PNG or JPEG output passes through, a lone SVG
 * draws with resvg, and everything else draws in a browser. Tables read their rows
 * through the `@mori/view/Gateway` service in context, so the caller decides whose
 * connection a render uses.
 *
 * Images are at most {@link Png.longEdge} device pixels on their long edge. A cell
 * renders at twice its CSS width while that fits, and a taller output comes in bands
 * that say where the next one starts.
 *
 * Pictures are kept under a digest of the scene and of the code that draws it, so a kept
 * picture is the one a fresh render would draw. A picture whose data did not all load
 * says so and is never kept. Interrupting the last render that waits for a picture stops
 * drawing it.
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
import { Clock, Context, Effect, Layer, Schema } from "effect";
import * as Api from "./Api.ts";
import * as Cache from "./Cache.ts";
import * as Media from "./Media.ts";
import * as Png from "./Png.ts";
import * as Raster from "./Raster.ts";
import { RenderProblem } from "./Problem.ts";
import * as Result from "./Result.ts";
import * as Root from "./Root.ts";
import * as Scene from "./Scene.ts";
import * as Svg from "./Svg.ts";
import * as Vega from "./Vega.ts";
import * as Version from "./internal/version.ts";

export { RenderProblem } from "./Problem.ts";

/** A render's bytes and what they show. */
export interface Rendered {
  readonly metadata: Api.Metadata;
  readonly data: Uint8Array;
}

/** What {@link Interface.render} reads. */
export interface Input {
  readonly target: Notebook.Target;
  readonly snapshot: Snapshot.Snapshot;
  readonly request: Api.Request;
  /** Answers the relation queries of tables a browser draws. */
  readonly relay?: Raster.Relay | undefined;
}

export interface Interface {
  readonly render: (
    input: Input,
  ) => Effect.Effect<Rendered, RenderProblem, Gateway.Service>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/render/Render",
) {}

/** Device pixels per CSS pixel: 2 while the image fits the long edge, less for wide ones. */
export const scaleFor = (width: number) =>
  Math.min(2, Math.floor((Png.longEdge / width) * 100) / 100);

/** What a cell's result shows when it is a single image the renderer can draw alone. */
function leafOf(cell: Snapshot.Cell, operations: ReadonlyArray<string>) {
  if (
    cell.error !== null ||
    cell.output === null ||
    Table.source(cell.output, operations) !== null
  ) {
    return undefined;
  }
  const media = Media.pick(cell.output);
  const raster = Media.kindOf(media).raster(media);
  return raster === "browser" ? undefined : { media, raster };
}

const marimoWidget = /<marimo-([a-z0-9-]+)\b[^>]*>\s*<\/marimo-[a-z0-9-]+>/gi;

/** What the picture of `cells` can't show, such as widgets that need marimo. */
function notesOf(cells: ReadonlyArray<Snapshot.Cell>): ReadonlyArray<string> {
  const widgets = cells.flatMap((cell) => {
    const shown = cell.output === null ? null : Media.pick(cell.output);
    return shown !== null && Media.isHtml(shown)
      ? [...shown.data.matchAll(marimoWidget)].map((match) => match[1] ?? "")
      : [];
  });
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
    if (cell.status === "cancelled") {
      notes.push(
        `${cell.label} has no complete result. ${Result.cancelledText(cell)}.`,
      );
    }
    if (cell.status === "skipped") {
      notes.push(`${cell.label} did not run. ${Result.skippedText(cell)}.`);
    }
  }
  return notes;
}

/** The text an image stands for, from an SVG's own title and description or the cell. */
function altOf(cell: Snapshot.Cell, operations: ReadonlyArray<string>): string {
  if (cell.error !== null) {
    const error =
      cell.error.name === null
        ? cell.error.message
        : `${cell.error.name}: ${cell.error.message}`;
    return `${cell.label} failed with ${clip(error)}`;
  }
  if (cell.status === "skipped") {
    return `${cell.label}: ${Result.skippedText(cell)}`;
  }
  if (cell.output === null && cell.status === "cancelled") {
    return `${cell.label}: ${Result.cancelledText(cell)}`;
  }
  if (cell.output === null) {
    return `${cell.label} shows no output`;
  }
  const table = Table.source(cell.output, operations);
  if (table !== null) {
    const names = table.columns.map((column) => column.name);
    const rows =
      table.rows === null ? "" : `${table.rows.toLocaleString("en")} rows of `;
    return `${cell.label}: a table of ${rows}${names.length} columns, ${clip(names.join(", "))}`;
  }
  const media = Media.pick(cell.output);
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
  if (media.mimetype.startsWith("text/") || Media.isHtml(media)) {
    const words = Svg.decodeText(text.replaceAll(/<[^>]*>/g, " "))
      .replaceAll(/[#*_`>|-]+/g, " ")
      .replaceAll(/\s+/g, " ")
      .trim();
    if (words !== "") {
      return `${cell.label}: ${clip(words)}`;
    }
  }
  return `The output of ${cell.label}`;
}

/** At most a sentence's worth of `text`. */
const clip = (text: string, length = 160) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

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
const document = (html: string, theme: Api.Theme, title: string, css: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="${theme}"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src about:; font-src data:"><title>${title.replaceAll("<", "&lt;")}</title><style>${css}\nhtml{color-scheme:${theme}}body{margin:0;background:var(--surface)}</style></head><body>${html}</body></html>`;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** What a scene's metadata says before it is drawn. */
interface Caption {
  readonly target: Api.Metadata["target"];
  readonly alt: string;
  readonly notes: ReadonlyArray<string>;
}

/** Names what `scene` shows. */
function captionOf({ operations, shown }: Scene.Scene): Caption {
  if (shown._tag === "Cell") {
    const { cell } = shown;
    return {
      target: {
        kind: "cell",
        id: cell.id,
        label: cell.label,
        status: cell.status,
        execution: cell.execution,
      },
      alt: altOf(cell, operations),
      notes: [...notesOf([cell]), ...tableNotes([cell], operations)],
    };
  }
  if (shown._tag === "Frame") {
    const { frame, cells } = shown;
    return {
      target: { kind: "frame", id: frame.id, label: frame.title, cells: cells.length },
      alt: `${frame.title}: ${cells.map((cell) => cell.label).join(", ")}`,
      notes: [...notesOf(cells), ...tableNotes(cells, operations)],
    };
  }
  const { name, cells, canvas } = shown.snapshot;
  const frames = canvas.frames.length;
  return {
    target: {
      kind: "canvas",
      id: name ?? "canvas",
      label: name ?? "canvas",
      cells: cells.length,
    },
    alt: `The canvas of ${name ?? "the notebook"}: ${cells.length} cells and ${frames} ${frames === 1 ? "frame" : "frames"}, arranged ${canvas.arrangement}.`,
    notes: notesOf(cells),
  };
}

/** The rows a table shows at least, in a cell or in a frame's tile. */
const shownRows = 8;

/**
 * What a scene shows with each Vega and Vega-Lite chart drawn as the SVG a browser would
 * show, so the server renders and rasterizes it as an image.
 */
const drawCharts = Effect.fnUntraced(function* (shown: Scene.Shown) {
  const notes: Array<string> = [];
  const charts = new Map<string, Snapshot.Media>();
  yield* Effect.forEach(Scene.cells(shown), (cell) => {
    const media = cell.output === null ? null : Media.pick(cell.output);
    if (media === null || !Vega.matches(media)) {
      return Effect.void;
    }
    return Effect.tryPromise(() => Vega.svg(media)).pipe(
      Effect.match({
        onSuccess: (data) => {
          charts.set(cell.id, { ...media, mimetype: "image/svg+xml", data });
        },
        onFailure: (error) => {
          notes.push(`${cell.label}'s chart did not render: ${String(error.cause)}`);
        },
      }),
    );
  });
  return {
    shown: Scene.mapCells(shown, (cell) => ({
      ...cell,
      output: charts.get(cell.id) ?? cell.output,
    })),
    notes,
  };
});

/** Tables show their first rows, and the rest are a query away. */
const tableNotes = (
  cells: ReadonlyArray<Snapshot.Cell>,
  operations: ReadonlyArray<string>,
) =>
  cells.flatMap((cell) => {
    const table = Table.source(cell.output, operations);
    return table === null || (table.rows !== null && table.rows <= shownRows)
      ? []
      : [
          `${cell.label} shows the first rows of ${table.rows === null ? "its" : table.rows.toLocaleString("en")} rows. Read every row with data_query.`,
        ];
  });

/** The most bytes an image keeps before it draws again at one device pixel per CSS pixel. */
export const maxBytes = 1024 * 1024;

/** Builds the service over a raster and a cache. */
export const make = Effect.gen(function* () {
  const raster = yield* Raster.Service;
  const cache = yield* Cache.Service;
  // Read as the renderer starts, while the files on disk are the ones it runs.
  const [css, sources] = yield* Effect.all([stylesheet, Version.sources], {
    concurrency: "unbounded",
  });

  /** Draws a band no larger than {@link maxBytes}, smaller when it must be. */
  const fitted = <E>(
    draw: (scale: number) => Effect.Effect<Raster.Image, E>,
    scale: number,
  ) =>
    Effect.flatMap(draw(scale), (image) =>
      image.png.length > maxBytes && scale > 1
        ? Effect.map(draw(1), (smaller) => ({ image: smaller, shrunk: true }))
        : Effect.succeed({ image, shrunk: false }),
    );

  const shrunkNote = `Drawn at one device pixel per CSS pixel to stay under ${maxBytes / 1024 / 1024} MB.`;

  /** Draws `scene` after the cache missed `key`, the digest of all it may read. */
  const draw = Effect.fnUntraced(function* (
    scene: Scene.Scene,
    relay: Raster.Relay | undefined,
    key: string,
  ): Effect.fn.Return<Rendered, RenderProblem, Gateway.Service> {
    const { target, operations, width, theme, format, offset } = scene;
    const { zone } = scene.clock;
    const scale = scaleFor(width);

    const { shown, notes } = yield* drawCharts(scene.shown);
    const caption = captionOf({ ...scene, shown });
    const leaf = shown._tag === "Cell" ? leafOf(shown.cell, operations) : undefined;
    const base = {
      ...caption,
      notes: [...notes, ...caption.notes],
      key,
      cached: false,
      partial: false,
    };
    const label = caption.target.label;

    if (format === "svg") {
      if (leaf?.raster !== "svg") {
        return yield* new RenderProblem({
          title: "This output isn't an SVG",
          detail: `${label} shows no SVG output.`,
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

    const passed =
      format === "png" && leaf?.raster === "none"
        ? Uint8Array.from(atob(leaf.media.data.replaceAll(/\s/g, "")), (c) =>
            c.charCodeAt(0),
          )
        : undefined;
    if (leaf !== undefined && passed !== undefined && passed.length <= maxBytes) {
      const metadata: Mutable<Api.Metadata> = {
        ...base,
        format: "png",
        mime_type: leaf.media.mimetype,
        scale: 1,
        bytes: passed.length,
        renderer: "image",
        clipped: false,
      };
      const size = Png.size(passed);
      if (size !== undefined) {
        metadata.width = size.width;
        metadata.height = size.height;
      }
      return { metadata, data: passed } satisfies Rendered;
    }

    // An SVG resvg crashed on draws in the browser instead, as any other output does.
    let crashed: Raster.Crashed | undefined;
    if (format === "png" && leaf?.raster === "svg") {
      const text = Svg.only(Media.svgText(leaf.media)) ?? Media.svgText(leaf.media);
      const drawn = yield* fitted(
        (at) => raster.svg(text, { width, scale: at, theme, offset }),
        scale,
      ).pipe(
        Effect.map((fit) => ({ fit, crash: undefined })),
        Effect.catchTag("@mori/render/Crashed", (crash) =>
          Effect.succeed({ fit: undefined, crash }),
        ),
      );
      if (drawn.fit !== undefined) {
        return imageResult(
          {
            ...base,
            notes: drawn.fit.shrunk ? [...base.notes, shrunkNote] : base.notes,
          },
          drawn.fit.image,
          "resvg",
        );
      }
      crashed = drawn.crash;
    }

    if (shown._tag === "Canvas") {
      const image = yield* raster.page(
        {
          html: "",
          state: {},
          zone,
          relay,
          canvas: { target, snapshot: shown.snapshot },
        },
        { width, scale: 1, theme, offset },
      );
      const zoom = image.zoom ?? 1;
      return imageResult(
        {
          ...base,
          notes: [
            ...base.notes,
            zoom < Raster.readableZoom - 0.01
              ? `Drawn at ${Math.round(zoom * 100)}% zoom so the whole canvas fits. Render a frame or a cell to read small text.`
              : `Drawn at ${Math.round(zoom * 100)}% zoom.`,
          ],
        },
        image,
        "chromium",
      );
    }
    const props = {
      target,
      operations,
      form: format === "html" ? ("static" as const) : ("live" as const),
      zone,
      width,
      shown,
    };
    const rendered = yield* HtmlServer.renderToHtml(Root.Root, props, {
      budget: "2 seconds",
      includeProps: true,
    }).pipe(Effect.scoped);

    if (format === "html") {
      const data = new TextEncoder().encode(document(rendered.html, theme, label, css));
      const partial = Media.isIncomplete(rendered.html);
      return {
        metadata: {
          ...base,
          notes: partial
            ? [...base.notes, missingNote(["a table never showed its rows"])]
            : base.notes,
          partial,
          format,
          mime_type: "text/html",
          bytes: data.length,
          renderer: "server",
          clipped: false,
        },
        data,
      } satisfies Rendered;
    }

    // An image too large to pass through draws again in the browser, at one device
    // pixel per CSS pixel when that keeps it small enough.
    const drawn = yield* fitted(
      (at) =>
        raster.page(
          { html: rendered.html, state: rendered.state, zone, relay },
          { width, scale: at, theme, offset },
        ),
      passed === undefined ? scale : 1,
    ).pipe(
      Effect.mapError((problem) =>
        crashed === undefined
          ? problem
          : new RenderProblem({
              title: "The SVG did not render",
              detail: `${crashed.detail} ${problem.title}: ${problem.detail}`,
              next: "Read the output's source with notebook_read (`output`).",
            }),
      ),
    );
    return imageResult(
      {
        ...base,
        notes: [
          ...base.notes,
          ...(drawn.shrunk || passed !== undefined ? [shrunkNote] : []),
          ...(crashed === undefined
            ? []
            : [
                `Drawn in Chromium because resvg failed on this SVG. ${crashed.detail}`,
              ]),
        ],
      },
      drawn.image,
      "chromium",
    );
  });

  const render: Interface["render"] = (input) =>
    Effect.gen(function* () {
      const now = new Date(yield* Clock.currentTimeMillis);
      const scene = yield* Scene.of(input, now);
      const key = digest({ sources, build: yield* raster.build, scene });
      const found = yield* cache.lookup(
        key,
        Effect.map(draw(scene, input.relay, key), ({ metadata, data }) => ({
          picture: {
            metadata: encodeMetadata(metadata),
            mimeType: metadata.mime_type,
            data,
          },
          keep: !metadata.partial,
        })),
      );
      return {
        metadata: { ...decodeMetadata(found.picture.metadata), cached: found.cached },
        data: found.picture.data,
      } satisfies Rendered;
    });

  return Service.of({ render });
});

const encodeMetadata = Schema.encodeSync(Api.Metadata);
const decodeMetadata = Schema.decodeUnknownSync(Api.Metadata);

/** What a render says when some of its data did not load. */
const missingNote = (missing: ReadonlyArray<string>) =>
  `Part of the picture could not load: ${missing.join(", ")}. Render again to read it again.`;

function imageResult(
  base: Pick<Api.Metadata, "target" | "alt" | "notes" | "key" | "cached" | "partial">,
  image: Raster.Image,
  renderer: "resvg" | "chromium",
): Rendered {
  const metadata: Mutable<Api.Metadata> = {
    ...base,
    notes:
      image.missing.length === 0
        ? base.notes
        : [...base.notes, missingNote(image.missing)],
    partial: image.missing.length > 0,
    format: "png",
    mime_type: "image/png",
    width: image.width,
    height: image.height,
    scale: image.scale,
    bytes: image.png.length,
    renderer,
    clipped: image.clipped,
  };
  if (image.next !== null) {
    metadata.next_offset = image.next;
  }
  return { metadata, data: image.png };
}

/** Provides {@link Service} over the raster and the cache in context. */
export const layer: Layer.Layer<Service, never, Raster.Service | Cache.Service> =
  Layer.effect(Service, make);
