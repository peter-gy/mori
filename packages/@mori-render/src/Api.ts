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
    Schema.Literal(true).annotate({
      description:
        "Render the whole canvas, at a zoom its text reads at when it fits, in bands.",
    }),
  ),
  width: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 240, maximum: 1600 })).annotate({
      description: "CSS pixels a cell's output lays out at. Defaults to 720.",
    }),
  ),
  theme: Schema.optionalKey(Theme.annotate({ description: "Defaults to light." })),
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
