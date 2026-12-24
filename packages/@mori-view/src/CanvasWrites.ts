/**
 * How a client writes the shared canvas while others write it too.
 *
 * The canvas lives in the notebook's app config, and `mori.notebook.configure` replaces
 * it only if the app config is still the one the client read. A client keeps its own
 * changes as a {@link Canvas.Patch}, sends one write at a time based on the revision its
 * stream shows, and shows the stream's canvas with every change the host has not
 * reflected yet applied on top. A write that meets a newer canvas keeps its patch and
 * goes again once the stream shows that canvas, so a person's drag and an agent's frame
 * both land. So does a write whose answer was lost.
 *
 * Every function is pure. The web app keeps a {@link State} for each notebook.
 *
 * @module
 */
import * as Canvas from "@mori/protocol/Canvas";
import { Schema } from "effect";
import * as Patches from "./internal/patches.ts";

/** A canvas's etag, and the document version that has it, or null for a layout file. */
export const Revision = Schema.Struct({
  etag: Schema.String,
  version: Schema.NullOr(Schema.Number),
});
export type Revision = typeof Revision.Type;

/** One client's canvas writes. */
export const State = Schema.Struct({
  /** Changes not sent yet. */
  pending: Schema.NullOr(Canvas.Patch),
  /** The write in flight and the revision it was based on. */
  sending: Schema.NullOr(Schema.Struct({ patch: Canvas.Patch, base: Revision })),
  /** A write the host took that the stream does not show yet. */
  accepted: Schema.NullOr(
    Schema.Struct({
      patch: Canvas.Patch,
      base: Revision,
      version: Schema.NullOr(Schema.Number),
    }),
  ),
  /** The revision a write failed on, which the next one waits to see replaced. */
  failedOn: Schema.NullOr(Revision),
});
export type State = typeof State.Type;

/** How a write failed: on a newer canvas, with no answer, or for good. */
export type Failure = Patches.Failure;

/** A client that has written nothing. */
export const initial: State = {
  pending: null,
  sending: null,
  accepted: null,
  failedOn: null,
};

/** Records a local change. */
export const change = (state: State, patch: Canvas.Patch): State =>
  Patches.change(state, patch, Canvas.merge);

/**
 * The write to send now, given the revision the stream shows, or null when one is in
 * flight, nothing is pending, the stream has not moved past the canvas a write failed on,
 * or it does not show an accepted write yet.
 */
export const send = (state: State, shown: Revision | null) =>
  Patches.send(state, shown);

/** The host took the write in flight as `written`, while the stream shows `shown`. */
export const succeeded = (
  state: State,
  { written, shown }: { readonly written: Revision; readonly shown: Revision | null },
): State => Patches.succeeded(state, written, shown);

/**
 * The write in flight failed. A stale write and one without an answer keep their patch
 * for the next write. One the host refused is dropped.
 */
export const failed = (state: State, failure: Failure): State =>
  Patches.failed(state, failure, Canvas.merge);

/** Lets a write go again on the canvas it got no answer on. */
export const retried = (state: State): State => Patches.retried(state);

/** The stream shows the canvas `shown`, which drops an accepted write it now reflects. */
export const observed = (state: State, shown: Revision | null): State =>
  Patches.observed(state, shown);

/** The canvas to show: the stream's canvas with every change it does not reflect yet. */
export const shown = (canvas: Canvas.Canvas, state: State): Canvas.Canvas =>
  Patches.unshown(state).reduce(Canvas.apply, canvas);

/** Whether every change has been written and the stream shows it. */
export const settled = (state: State) => Patches.settled(state);
