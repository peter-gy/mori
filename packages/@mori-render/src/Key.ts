/**
 * Everything a render's picture depends on, which the render cache keys it by.
 *
 * A cell's picture depends on the cell's result. A frame's also depends on the frame's
 * layout, its tiles and their widths, and the canvas's on the whole canvas. Every
 * render depends on the width, theme, format and offset it asks for. The renderer digests
 * {@link dependencies}, so a change to any of these draws a new picture.
 *
 * The module imports Effect only for types, so `specs/Cache.tla.ts` checks this code.
 *
 * @module
 */
import type * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";

/** Bumped when a change to the renderer changes its pictures, so cached ones expire. */
const version = "2";

/** What a render request asks for, as `Render.Request` reads it. */
export interface Request {
  readonly cell?: string | undefined;
  readonly frame?: string | undefined;
  readonly canvas?: true | undefined;
  readonly width?: number | undefined;
  readonly theme?: "light" | "dark" | undefined;
  readonly format?: "png" | "svg" | "html" | undefined;
  readonly offset?: number | undefined;
}

/** What a render shows: the notebook, the request, and the cells its target holds. */
export interface Input {
  readonly target: Notebook.Target;
  readonly canvas: Snapshot.Snapshot["canvas"];
  readonly request: Request;
  /** The cells the picture shows, in the order it shows them. */
  readonly cells: ReadonlyArray<Snapshot.Cell>;
}

/** Everything a cell's part of a picture depends on. */
const revisionOf = (cell: Snapshot.Cell) => ({
  id: cell.id,
  label: cell.label,
  status: cell.status,
  detail: cell.detail,
  execution: cell.execution,
  output:
    cell.output === null
      ? null
      : {
          mimetype: cell.output.mimetype,
          revision: cell.output.relation?.revision ?? null,
          data: cell.output.relation === undefined ? cell.output.data : null,
        },
  error: cell.error,
  console: cell.console.map((entry) => entry.id),
});

/**
 * The layout a request's picture follows: the frame it names, the whole canvas, or
 * none for a cell.
 */
const layoutOf = (canvas: Input["canvas"], request: Request) =>
  request.frame !== undefined
    ? (canvas.frames.find((frame) => frame.id === request.frame) ?? null)
    : request.canvas === true
      ? canvas
      : null;

/** Everything the picture a request names depends on, as a value to digest. */
export function dependencies(input: Input) {
  return {
    version,
    target: input.target,
    request: {
      cell: input.request.cell ?? null,
      frame: input.request.frame ?? null,
      canvas: input.request.canvas ?? false,
    },
    layout: layoutOf(input.canvas, input.request),
    cells: input.cells.map(revisionOf),
    width: input.request.width ?? null,
    theme: input.request.theme ?? null,
    format: input.request.format ?? null,
    offset: input.request.offset ?? null,
  };
}
