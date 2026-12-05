/**
 * The canvas of a notebook whose host keeps no app config for mori, stored beside the
 * notebook file as marimo stores grid and slide layouts.
 *
 * `marimo edit` drops app config keys it does not know, so the canvas of a stock
 * marimo notebook lives at `layouts/<notebook stem>.canvas.json` next to the file, with
 * the JSON `mori.canvas` holds on hosts that offer `mori.notebook.configure`.
 * `Local.layouts` reads and writes that file on this machine, and `Browser.layouts`
 * through the gateway that serves the page.
 *
 * @module
 */
import type * as Canvas from "@mori/protocol/Canvas";
import { Context } from "effect";
import type { Effect } from "effect";
import type * as Failure from "./Failure.ts";
import type * as Hosts from "./Hosts.ts";

/** A canvas written to a layout file, and where it is kept. */
export interface Written {
  readonly canvas: Canvas.Canvas;
  readonly stored: string;
}

/** Reads and changes the layout files of open notebooks. */
export interface Interface {
  /**
   * The canvas the notebook's layout file holds, the default canvas when the file is
   * missing, or null for a notebook with no file to keep one beside.
   */
  readonly read: (opened: Hosts.Opened) => Effect.Effect<Canvas.Canvas | null>;
  /** Applies `change` to the canvas in the notebook's layout file and writes it. */
  readonly edit: (
    opened: Hosts.Opened,
    change: (canvas: Canvas.Canvas) => Canvas.Canvas,
  ) => Effect.Effect<Written, Failure.Failure>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/agent/Layouts",
) {}
