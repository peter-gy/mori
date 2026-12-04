/**
 * Where renders are kept on disk, shared by every `mori agent` call on this machine.
 *
 * @module
 */
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

/** mori's cache directory: `$XDG_CACHE_HOME/mori`, or `~/.cache/mori`. */
export const root = () =>
  NodePath.join(
    process.env.XDG_CACHE_HOME || NodePath.join(NodeOs.homedir(), ".cache"),
    "mori",
  );

/** The directory render files are written to. */
export const renders = () => NodePath.join(root(), "renders");

/** The file extension of a render's MIME type. */
export const extension = (mimeType: string) =>
  ({
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/svg+xml": "svg",
    "text/html": "html",
  })[mimeType] ?? "bin";
