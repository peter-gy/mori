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
 * Images are at most {@link Png.longEdge} device pixels on their long edge. A cell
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
import * as Canvas from "@mori/protocol/Canvas";
import * as Cards from "./Cards.ts";
import * as Cache from "./Cache.ts";
import * as Media from "./Media.ts";
import * as Png from "./Png.ts";
import * as Raster from "./Raster.ts";
import { RenderProblem } from "./Raster.ts";
import * as Root from "./Root.ts";
import * as Svg from "./Svg.ts";
import * as Vega from "./Vega.ts";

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
        "png, the image to look at, which every output renders as. svg returns an SVG output's document and html the page's markup with its styles, both as text. Defaults to png.",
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
  /** Whether the picture was drawn before, for an earlier request with the same key. */
  cached: Schema.Boolean,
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

/** The width a cell lays out at by default, in CSS pixels. */
export const defaultWidth = 720;

/** Device pixels per CSS pixel: 2 while the image fits the long edge, less for wide ones. */
export const scaleFor = (width: number) =>
  Math.min(2, Math.floor((Png.longEdge / width) * 100) / 100);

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
const document = (html: string, theme: Raster.Theme, title: string, css: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="${theme}"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src about:; font-src data:"><title>${title.replaceAll("<", "&lt;")}</title><style>${css}\nhtml{color-scheme:${theme}}body{margin:0;background:var(--surface)}</style></head><body>${html}</body></html>`;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Everything a cell's picture depends on. */
const revisionOf = (cell: Snapshot.Cell) => ({
  id: cell.id,
  label: cell.label,
  status: cell.status,
  execution: cell.execution,
  output:
    cell.output === null
      ? null
      : [
          cell.output.mimetype,
          cell.output.relation?.revision ?? digest(cell.output.data),
        ],
  error: cell.error,
  console: cell.console.map((entry) => entry.id),
});

/** What a request shows: the target it names, its cells, and what the server renders. */
interface Plan {
  readonly target: Metadata["target"];
  readonly cells: ReadonlyArray<Snapshot.Cell>;
  /** What {@link Root.Root} shows, or undefined for the canvas, which a browser lays out. */
  readonly shown: Root.Shown | undefined;
  readonly alt: string;
  readonly notes: ReadonlyArray<string>;
}

/** Resolves the one target a request names. */
const planOf = Effect.fnUntraced(function* (
  snapshot: Snapshot.Snapshot,
  request: Request,
): Effect.fn.Return<Plan, RenderProblem> {
  const named = [request.cell, request.frame, request.canvas].filter(
    (value) => value !== undefined,
  ).length;
  if (named !== 1) {
    return yield* new RenderProblem({
      title: "Name one target",
      detail: "A render takes exactly one of `cell`, `frame` and `canvas`.",
      next: "Pass a cell's id or name, a frame id, or canvas: true.",
    });
  }
  if (request.cell !== undefined) {
    const cell = yield* cellOf(snapshot, request.cell);
    return {
      target: {
        kind: "cell",
        id: cell.id,
        label: cell.label,
        status: cell.status,
        execution: cell.execution,
      },
      cells: [cell],
      shown: { _tag: "Cell", cell },
      alt: altOf(cell, snapshot.operations),
      notes: [...notesOf([cell]), ...tableNotes([cell], snapshot.operations)],
    };
  }
  if (request.frame !== undefined) {
    const frame = snapshot.canvas.frames.find((entry) => entry.id === request.frame);
    if (frame === undefined) {
      const ids = snapshot.canvas.frames.map((entry) => entry.id);
      return yield* new RenderProblem({
        title: "Unknown frame",
        detail:
          ids.length === 0
            ? "This notebook's canvas has no frames."
            : `The canvas has the frames ${ids.join(", ")}.`,
        next: "Call notebook_read for the canvas and its frames.",
      });
    }
    const names = Canvas.cells(frame.layout);
    const cells = names.flatMap((name) => {
      const cell = Cards.resolve(snapshot.cells, name);
      return cell === undefined ? [] : [cell];
    });
    const unique = [...new Map(cells.map((cell) => [cell.id, cell])).values()];
    return {
      target: { kind: "frame", id: frame.id, label: frame.title, cells: unique.length },
      cells: unique,
      shown: { _tag: "Frame", frame, cells: unique },
      alt: `${frame.title}: ${unique.map((cell) => cell.label).join(", ")}`,
      notes: [...notesOf(unique), ...tableNotes(unique, snapshot.operations)],
    };
  }
  const frames = snapshot.canvas.frames.length;
  return {
    target: {
      kind: "canvas",
      id: snapshot.name ?? "canvas",
      label: snapshot.name ?? "canvas",
      cells: snapshot.cells.length,
    },
    cells: snapshot.cells,
    shown: undefined,
    alt: `The canvas of ${snapshot.name ?? "the notebook"}: ${snapshot.cells.length} cells and ${frames} ${frames === 1 ? "frame" : "frames"}, arranged ${snapshot.canvas.arrangement}.`,
    notes: notesOf(snapshot.cells),
  };
});

/** The rows a table shows at least, in a cell or in a frame's tile. */
const shownRows = 8;

/**
 * The snapshot with each Vega and Vega-Lite chart drawn as the SVG a browser would
 * show, so the server renders and rasterizes it as an image.
 */
const drawCharts = Effect.fnUntraced(function* (snapshot: Snapshot.Snapshot) {
  const notes: Array<string> = [];
  const cells = yield* Effect.forEach(snapshot.cells, (cell) => {
    const shown = cell.output === null ? null : Media.pick(cell.output);
    if (shown === null || !Vega.matches(shown)) {
      return Effect.succeed(cell);
    }
    return Effect.tryPromise(() => Vega.svg(shown)).pipe(
      Effect.map((svg) => ({
        ...cell,
        output: { ...shown, mimetype: "image/svg+xml", data: svg },
      })),
      Effect.catch((error) =>
        Effect.sync(() => {
          notes.push(`${cell.label}'s chart did not render: ${String(error.cause)}`);
          return cell;
        }),
      ),
    );
  });
  return { snapshot: { ...snapshot, cells }, notes };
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
          `${cell.label} shows the first rows of ${table.rows === null ? "its" : table.rows.toLocaleString("en")} rows. Read every row with relation_query.`,
        ];
  });

/** The most bytes an image keeps before it draws again at one device pixel per CSS pixel. */
export const maxBytes = 1024 * 1024;

/** Builds the service over a raster and a cache. */
export const make = Effect.gen(function* () {
  const raster = yield* Raster.Service;
  const cache = yield* Cache.Service;
  const css = yield* stylesheet;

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

  /** Draws `request` after the cache missed `key`. */
  const draw = Effect.fnUntraced(function* (
    { target, snapshot, request, relay }: Input,
    key: string,
  ): Effect.fn.Return<Rendered, RenderProblem, Gateway.Service> {
    const width = request.width ?? defaultWidth;
    const theme = request.theme ?? "light";
    const format = request.format ?? "png";
    const offset = request.offset ?? 0;
    const scale = scaleFor(width);

    const charted = yield* drawCharts(snapshot);
    const plan = yield* planOf(charted.snapshot, request);
    const leaf =
      plan.shown?._tag === "Cell"
        ? leafOf(plan.shown.cell, snapshot.operations)
        : undefined;
    const base = {
      target: plan.target,
      alt: plan.alt,
      notes: [...charted.notes, ...plan.notes],
      key,
      cached: false,
    };
    const label = plan.target.label;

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
      const metadata: Mutable<Metadata> = {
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
        Effect.catchTag("Crashed", (crash) =>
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

    if (plan.shown === undefined) {
      if (format !== "png") {
        return yield* new RenderProblem({
          title: "The canvas renders as an image only",
          detail: "Its layout comes from the browser that arranges it.",
          next: "Render it as png, or render its frames and cells as html.",
        });
      }
      const image = yield* raster.page(
        { html: "", state: {}, relay, canvas: { target, snapshot: charted.snapshot } },
        { width, scale: 1, theme, offset },
      );
      return imageResult(base, image, "chromium");
    }
    const props = {
      target,
      operations: snapshot.operations,
      form: format === "html" ? ("static" as const) : ("live" as const),
      width,
      shown: plan.shown,
    };
    const rendered = yield* HtmlServer.renderToHtml(Root.Root, props, {
      budget: "2 seconds",
      includeProps: true,
    }).pipe(Effect.scoped);

    if (format === "html") {
      const data = new TextEncoder().encode(document(rendered.html, theme, label, css));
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

    // An image too large to pass through draws again in the browser, at one device
    // pixel per CSS pixel when that keeps it small enough.
    const drawn = yield* fitted(
      (at) =>
        raster.page(
          { html: rendered.html, state: rendered.state, relay },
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
              next: "Read the output's source with output_read.",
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
      const width = input.request.width ?? defaultWidth;
      const plan = yield* planOf(input.snapshot, input.request);
      const key = digest({
        version,
        target: input.target,
        plan: plan.target,
        cells: plan.cells.map(revisionOf),
        canvas: input.request.canvas === true ? input.snapshot.canvas : null,
        width,
        theme: input.request.theme ?? "light",
        format: input.request.format ?? "png",
        offset: input.request.offset ?? 0,
      });
      const found = yield* cache.lookup(
        key,
        Effect.map(draw(input, key), (rendered) => ({
          metadata: encodeMetadata(rendered.metadata),
          mimeType: rendered.metadata.mime_type,
          data: rendered.data,
        })),
      );
      const metadata = decodeMetadata(found.picture.metadata);
      return {
        metadata: { ...metadata, cached: found.cached },
        data: found.picture.data,
      } satisfies Rendered;
    });

  return Service.of({ render });
});

const encodeMetadata = Schema.encodeSync(Metadata);
const decodeMetadata = Schema.decodeUnknownSync(Metadata);

function imageResult(
  base: Pick<Metadata, "target" | "alt" | "notes" | "key" | "cached">,
  image: Raster.Image,
  renderer: "resvg" | "chromium",
): Rendered {
  const metadata: Mutable<Metadata> = {
    ...base,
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
