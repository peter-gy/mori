/**
 * The files a tool reads and writes for the agent: a data file `notebook_create` sends to
 * a host, and the Parquet `data_export` writes.
 *
 * `mori mcp` and `mori agent` work with files on this machine through
 * `Local.files`. A page works with the person's browser through `Browser.files`, where
 * a written file arrives as a download.
 *
 * @module
 */
import { Context } from "effect";
import type { Effect } from "effect";
import type * as Failure from "./Failure.ts";

/** A file a tool read: its bytes and the name it goes by. */
interface Read {
  readonly bytes: Uint8Array;
  readonly name: string;
}

/** Reads and writes the agent's files. */
export interface Interface {
  /** Reads the file at `path`. */
  readonly read: (path: string) => Effect.Effect<Read, Failure.Failure>;
  /**
   * Writes `bytes` to `path` and answers where they went. Fails when a file is already
   * there, unless `overwrite` says to replace it.
   */
  readonly write: (
    path: string,
    bytes: Uint8Array,
    options: { readonly overwrite: boolean },
  ) => Effect.Effect<string, Failure.Failure>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/agent/Files",
) {}

/** The last segment of a path, with either separator. */
export const basename = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
