/**
 * The canvas of a notebook whose host keeps no app config for mori, stored beside the
 * notebook file as marimo stores grid and slide layouts.
 *
 * `marimo edit` drops app config keys it does not know, so the canvas of a stock
 * marimo notebook lives at `layouts/<notebook stem>.canvas.json` next to the file, with
 * the JSON `mori.canvas` holds on hosts that offer `mori.notebook.configure`.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Option, Schema } from "effect";

/** Where the canvas of the notebook at `path` in a project rooted at `root` lives. */
export const path = (root: string, notebook: string) =>
  NodePath.join(
    root,
    NodePath.dirname(notebook),
    "layouts",
    `${NodePath.basename(notebook, NodePath.extname(notebook))}.canvas.json`,
  );

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Canvas.Canvas));

/** The canvas the file holds, or the default canvas when there is none. */
export const read = (file: string) =>
  Effect.promise(() =>
    NodeFs.readFile(file, "utf8").then(
      (text) => Option.getOrElse(decode(text), () => Canvas.empty),
      () => Canvas.empty,
    ),
  );

/** Writes the canvas, replacing the file in one step so a reader never sees half of it. */
export const write = (file: string, canvas: Canvas.Canvas) =>
  Effect.promise(async () => {
    await NodeFs.mkdir(NodePath.dirname(file), { recursive: true });
    const staged = `${file}.${process.pid}.tmp`;
    await NodeFs.writeFile(staged, `${JSON.stringify(canvas, null, 2)}\n`);
    await NodeFs.rename(staged, file);
  });
