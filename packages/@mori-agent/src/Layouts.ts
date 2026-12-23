/**
 * The canvas of a notebook whose host keeps no app config for mori, stored beside the
 * notebook file as marimo stores grid and slide layouts.
 *
 * `marimo edit` drops app config keys it does not know, so the canvas of a stock
 * marimo notebook lives at `layouts/<notebook stem>.canvas.json` next to the file, with
 * the JSON `mori.canvas` holds on hosts that offer `mori.notebook.configure`.
 * `Local.layouts` reads and writes that file on this machine through `LayoutFile`, and
 * `Browser.layouts` through the gateway that serves the page.
 *
 * @module
 */
import type * as Canvas from "@mori/protocol/Canvas";
import { Context } from "effect";
import type { Effect, Result } from "effect";
import * as Failure from "./Failure.ts";
import type * as Hosts from "./Hosts.ts";

/** A canvas written to a layout file, and where it is kept. */
interface Written {
  readonly canvas: Canvas.Canvas;
  readonly stored: string;
}

/** The refusal to change the canvas of a notebook that keeps none, for `why`. */
export const nowhere = (opened: Hosts.Watched, why: string): Failure.Failure =>
  Failure.local(
    "This notebook keeps no canvas",
    `Host ${opened.host.id} does not offer mori.notebook.configure. ${why}`,
    "Arrange a notebook that has a path on a host running on this machine, or one on a mori host.",
  );

/** Reads and changes the layout files of open notebooks. */
export interface Interface {
  /**
   * The canvas the notebook's layout file holds, the default canvas when the file is
   * missing, or null for a notebook with no file to keep one beside. Fails when the
   * file or the host did not read, since either may hold a canvas.
   */
  readonly read: (
    opened: Hosts.Watched,
  ) => Effect.Effect<Canvas.Canvas | null, Failure.Failure>;
  /**
   * Applies `change` to the canvas in the notebook's layout file and writes it, reading
   * the file again when someone else changed it first. A `change` that fails leaves the
   * file as it is.
   */
  readonly edit: (
    opened: Hosts.Watched,
    change: (canvas: Canvas.Canvas) => Result.Result<Canvas.Canvas, Failure.Failure>,
  ) => Effect.Effect<Written, Failure.Failure>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/agent/Layouts",
) {}
