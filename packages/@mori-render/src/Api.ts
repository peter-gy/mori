/**
 * What a render asks for and answers, as the render endpoint and `notebook_render`
 * exchange it.
 *
 * These schemas load in a browser, so a page can call the gateway's render endpoint
 * with the same request an agent sends, and decode the same reply.
 *
 * @module
 */
import { Schema } from "effect";

/** Light or dark, as `prefers-color-scheme` emulates it. */
export const Theme = Schema.Literals(["light", "dark"]);
export type Theme = typeof Theme.Type;

const Cell = Schema.Struct({
  kind: Schema.Literal("cell"),
  cell: Schema.String.annotate({
    description: "A cell's id or name, or a variable it defines.",
  }),
  width: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 240, maximum: 1600 })).annotate({
      description: "CSS pixels. Defaults to 720.",
    }),
  ),
  format: Schema.optionalKey(
    Schema.Literals(["png", "svg", "html"]).annotate({
      description: "Defaults to png. svg and html return text.",
    }),
  ),
}).annotate({
  description: "A cell's output.",
  messageUnexpectedKey: "Unexpected key. `cell` takes kind, cell, width, format",
});

const Frame = Schema.Struct({
  kind: Schema.Literal("frame"),
  frame: Schema.String.annotate({ description: "A frame's id on the canvas." }),
  format: Schema.optionalKey(
    Schema.Literals(["png", "html"]).annotate({ description: "Defaults to png." }),
  ),
}).annotate({
  description: "One frame.",
  messageUnexpectedKey: "Unexpected key. `frame` takes kind, frame, format",
});

const Canvas = Schema.Struct({ kind: Schema.Literal("canvas") }).annotate({
  description: "The whole canvas, as png.",
  messageUnexpectedKey: "Unexpected key. `canvas` takes only kind",
});

/** What a render shows: a cell's output, a frame, or the whole canvas. */
export const Show = Schema.Union([Cell, Frame, Canvas]);
export type Show = typeof Show.Type;

/** What a render takes beside what it shows. */
export const options = {
  theme: Schema.optionalKey(Theme.annotate({ description: "Defaults to light." })),
  offset: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "A clipped render's `next_offset`.",
    }),
  ),
};

/** Whether times can be written in `zone`. */
const isZone = (zone: string) => {
  try {
    new Date(0).toLocaleTimeString("en", { timeZone: zone });

    return true;
  } catch {
    return false;
  }
};

/** What to render and how. */
export const Request = Schema.Struct({
  show: Show,
  ...options,
  zone: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter((zone) => isZone(zone) || "Not a time zone"),
    ).annotate({
      description:
        "The viewer's time zone, such as `Europe/Vienna`. Defaults to the machine's.",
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
  /**
   * Whether some of the picture's data could not load, which `notes` explains. Such a
   * picture is never kept, so rendering again reads the data again.
   */
  partial: Schema.Boolean,
  /** A digest of everything the image depends on, the same for the same picture. */
  key: Schema.String,
  /** Whether the picture was drawn before, for an earlier request with the same key. */
  cached: Schema.Boolean,
});
export type Metadata = typeof Metadata.Type;

/** What the endpoint takes: a notebook by id, path or name, and the render request. */
export const Body = Schema.Struct({
  notebook: Schema.String.annotate({ description: "A notebook's id, path, or name." }),
  ...Request.fields,
});
export type Body = typeof Body.Type;

/** What the endpoint answers: the render's metadata and its bytes in base64. */
export const Reply = Schema.Struct({ render: Metadata, data: Schema.String });
export type Reply = typeof Reply.Type;
