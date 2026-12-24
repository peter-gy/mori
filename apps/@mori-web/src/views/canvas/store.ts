/**
 * Where a notebook's canvas is kept, and what the Canvas view may do with it now.
 *
 * A canvas lives in the notebook's app config or in a layout file beside the notebook.
 * The view shows a canvas it cannot store and lets a person arrange it for themselves,
 * but a file it could not read stays as it is: a drag builds on the places on screen,
 * and those would replace whatever the file holds.
 *
 * @module
 */
import type * as CanvasWrites from "@mori/view/CanvasWrites";
import type * as Layout from "@mori/view/Layout";
import type * as Snapshot from "@mori/view/Snapshot";
import { AsyncResult } from "effect/reactivity";

/** The notebook with its canvas, and what happens to a change of it. */
export type Store =
  /** A change is written to `keeper` on top of `revision`. */
  | {
      readonly _tag: "Shared";
      readonly snapshot: Snapshot.Snapshot;
      /** The canvas's revision, or null while the document has none. */
      readonly revision: CanvasWrites.Revision | null;
      readonly keeper: "notebook" | "file";
    }
  /** A change stays in this browser, for the reason given. */
  | {
      readonly _tag: "Local";
      readonly snapshot: Snapshot.Snapshot;
      readonly reason: string;
    }
  /** The view takes no change, for the reason given, or null while it still reads. */
  | {
      readonly _tag: "Held";
      readonly snapshot: Snapshot.Snapshot;
      readonly reason: string | null;
    };

/** The snapshot with a layout file's canvas. */
const withLayout = (snapshot: Snapshot.Snapshot, layout: Layout.Layout) => ({
  ...snapshot,
  canvas: layout.canvas,
});

/** Where the canvas of `snapshot` is kept, given what is known of its layout file. */
export function storeOf(
  snapshot: Snapshot.Snapshot,
  layout: AsyncResult.AsyncResult<Layout.State, unknown>,
): Store {
  if (snapshot.operations.includes("mori.notebook.configure")) {
    const { appConfigEtag: etag, document } = snapshot;
    return {
      _tag: "Shared",
      snapshot,
      revision:
        etag === null || document === null ? null : { etag, version: document.version },
      keeper: "notebook",
    };
  }
  if (!AsyncResult.isSuccess(layout)) {
    return { _tag: "Held", snapshot, reason: null };
  }
  const state = layout.value;

  switch (state._tag) {
    case "InNotebook":
      return { _tag: "Local", snapshot, reason: "This document keeps no canvas." };
    case "Nowhere":
      return { _tag: "Local", snapshot, reason: state.reason };
    case "File": {
      const shown = withLayout(snapshot, state.layout);
      return state.layout.readOnly === null
        ? {
            _tag: "Shared",
            snapshot: shown,
            revision: { etag: state.layout.etag, version: null },
            keeper: "file",
          }
        : { _tag: "Local", snapshot: shown, reason: state.layout.readOnly };
    }
    case "Unread":
      return {
        _tag: "Held",
        snapshot: state.last === null ? snapshot : withLayout(snapshot, state.last),
        reason: state.reason,
      };
  }
}
