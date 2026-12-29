/**
 * Runs the Mojo engine: its documents are files whose cells start at `# @cell` lines,
 * and each runtime evaluates compiled cell objects inside one persistent LLVM ORC JIT
 * worker process, keeping values across runs until the runtime stops or resets.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { implementation } from "@mori/mojo/host";
 *
 * const app = Http.toWebHandler(implementation.host({ root: "notebooks" }), {
 *   token: "secret",
 * });
 * ```
 *
 * @module
 */
import * as CellFile from "@mori/core/CellFile";
import * as Cells from "@mori/core/Cells";
import { engine } from "./index.ts";
import * as Session from "./internal/session.ts";
import * as Reader from "./Reader.ts";
import * as Toolchain from "./Toolchain.ts";

/** What is particular to Mojo. */
export const spec: Cells.Spec<Reader.Cell, Session.Session> = {
  formats: [CellFile.make("#")],
  parse: Reader.read,
  describe: Reader.describe,
  isPrivate: (name) => name.startsWith("_"),
  open: Session.open,
  assign: (session, commit) => session.assign(commit),
  forms: {
    accepts: Reader.isName,
    load: (name, handle) =>
      `var ${name} = mori.load(${handle === null ? "None" : JSON.stringify(handle)})`,
  },
  transfer: "mori.load",
  examples: new URL("../examples/", import.meta.url),
  requires: Toolchain.requirement,
};

/** The Mojo engine's implementation. */
export const implementation = Cells.implement(engine, spec);
