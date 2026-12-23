/**
 * Everything a render draws from, as one value.
 *
 * {@link of} resolves a request against a notebook's snapshot and keeps what its target
 * shows: a cell, a frame with the cells its layout names, or the canvas with its cells
 * and edges. The renderer draws from the {@link Scene} alone and files the picture under
 * a digest of it, so a picture can't show what its key leaves out. What the canvas page
 * doesn't draw, such as who is attached, is empty in the snapshot it gets.
 *
 * Two inputs stay outside the notebook. Table rows come from the host, which keeps them
 * under the execution and revision the cell's output names. The views also read the
 * clock, so {@link Scene.clock} holds what they learn from it.
 *
 * @module
 */
import * as Canvas from "@mori/protocol/Canvas";
import * as Http from "@mori/protocol/Http";
import type * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Effect } from "effect";
import type * as Api from "./Api.ts";
import * as Cards from "./Cards.ts";
import { RenderProblem } from "./Problem.ts";
import type * as Root from "./Root.ts";

/** What a picture shows: a cell or a frame, or a canvas, which only a browser lays out. */
export type Shown =
  | Root.Shown
  | { readonly _tag: "Canvas"; readonly snapshot: Snapshot.Snapshot };

/** What the views read from the clock. */
interface Clock {
  /** The time zone times show in, such as `Europe/Vienna`. */
  readonly zone: string;
  /** The cells whose HTTP response has outlived its lifetime, which their views say. */
  readonly expired: ReadonlyArray<string>;
}

/** A resolved request and everything its picture depends on. */
export interface Scene {
  readonly target: Notebook.Target;
  /** The operations the notebook permits, which decide how its tables read their rows. */
  readonly operations: ReadonlyArray<string>;
  readonly shown: Shown;
  readonly clock: Clock;
  /** The width a cell lays out at, in CSS pixels. */
  readonly width: number;
  readonly theme: Api.Theme;
  readonly format: "png" | "svg" | "html";
  /** CSS pixels to skip from the top. */
  readonly offset: number;
}

/** The width a cell lays out at by default, in CSS pixels. */
const defaultWidth = 720;

/** The cells `shown` draws, in the order it draws them. */
export const cells = (shown: Shown): ReadonlyArray<Snapshot.Cell> =>
  shown._tag === "Cell"
    ? [shown.cell]
    : shown._tag === "Frame"
      ? shown.cells
      : shown.snapshot.cells;

/** `shown` with each of its cells replaced by what `change` makes of it. */
export const mapCells = (
  shown: Shown,
  change: (cell: Snapshot.Cell) => Snapshot.Cell,
): Shown =>
  shown._tag === "Cell"
    ? { ...shown, cell: change(shown.cell) }
    : shown._tag === "Frame"
      ? { ...shown, cells: shown.cells.map(change) }
      : {
          ...shown,
          snapshot: { ...shown.snapshot, cells: shown.snapshot.cells.map(change) },
        };

/** The cell a reference names: its id, its name, or the one cell defining that variable. */
function cellOf(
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
    defining.length > 1
      ? new RenderProblem({
          title: "Which cell?",
          detail: `${defining.length} cells define \`${reference}\`.`,
          next: "Call notebook_read for every cell's id, name and the names it defines.",
        })
      : new RenderProblem({
          title: "Unknown cell",
          detail: `No cell has the id or name \`${reference}\` or defines it.`,
          next: "Call notebook_read for every cell's id, name and the names it defines.",
          status: 404,
        }),
  );
}

/** The frame `id` names, with the cells its layout names, each once. */
function frameOf(
  snapshot: Snapshot.Snapshot,
  id: string,
): Effect.Effect<Shown, RenderProblem> {
  const frame = snapshot.canvas.frames.find((entry) => entry.id === id);
  if (frame === undefined) {
    const ids = snapshot.canvas.frames.map((entry) => entry.id);
    return Effect.fail(
      new RenderProblem({
        title: "Unknown frame",
        detail:
          ids.length === 0
            ? "This notebook's canvas has no frames."
            : `The canvas has the frames ${ids.join(", ")}.`,
        next: "Call notebook_read for the canvas and its frames.",
        status: 404,
      }),
    );
  }
  const named = Canvas.cells(frame.layout).flatMap((name) => {
    const cell = Cards.resolve(snapshot.cells, name);
    return cell === undefined ? [] : [cell];
  });
  return Effect.succeed({ _tag: "Frame", frame, cells: [...new Set(named)] });
}

/** What the canvas page draws of a notebook, in a snapshot that is empty otherwise. */
const canvasOf = (snapshot: Snapshot.Snapshot): Shown => ({
  _tag: "Canvas",
  snapshot: {
    ...Snapshot.empty,
    phase: "live",
    connection: "connected",
    name: snapshot.name,
    operations: snapshot.operations,
    composite: snapshot.composite,
    canvas: snapshot.canvas,
    cells: snapshot.cells,
    edges: snapshot.edges,
  },
});

/** Resolves the one target `request` names in `snapshot`, as it shows at `now`. */
export const of = Effect.fnUntraced(function* (
  input: {
    readonly target: Notebook.Target;
    readonly snapshot: Snapshot.Snapshot;
    readonly request: Api.Request;
  },
  now: Date,
): Effect.fn.Return<Scene, RenderProblem> {
  const { target, snapshot, request } = input;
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
  const shown: Shown =
    request.cell !== undefined
      ? { _tag: "Cell", cell: yield* cellOf(snapshot, request.cell) }
      : request.frame !== undefined
        ? yield* frameOf(snapshot, request.frame)
        : canvasOf(snapshot);
  return {
    target,
    operations: snapshot.operations,
    shown,
    clock: {
      zone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      expired: cells(shown).flatMap(({ id, output }) =>
        output?.exchange !== undefined && Http.expired(output.exchange, now)
          ? [id]
          : [],
      ),
    },
    width: request.width ?? defaultWidth,
    theme: request.theme ?? "light",
    format: request.format ?? "png",
    offset: request.offset ?? 0,
  };
});
