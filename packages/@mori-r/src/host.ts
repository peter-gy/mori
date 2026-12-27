/**
 * Runs the R engine: its documents are files whose cells start at `# @cell` lines, and
 * each runtime evaluates them in a persistent `Rscript` process, so a document's cells
 * share values across runs until the runtime stops.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { implementation } from "@mori/r/host";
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
import { Effect } from "effect";
import * as Analysis from "./Analysis.ts";
import { engine } from "./index.ts";
import * as Session from "./internal/session.ts";
import * as R from "./R.ts";

/** What is particular to R. */
export const spec: Cells.Spec<Analysis.Cell, Session.Session> = {
  formats: [CellFile.make("#")],
  parse: Analysis.parseCell,
  describe: Analysis.describe,
  provided: (name) => Analysis.provided.has(name),
  isPrivate: (name) => name.startsWith(".") || name.startsWith("_"),
  open: () => Effect.succeed({ launch: Session.launch }),
  assign: (session, commit) => session.assign(commit),
  forms: {
    // R's prelude and a few base names keep their meaning, so a Lua `local c = ...`
    // leaves `c` in R cells as R's own combine function wherever R reads it.
    accepts: (name) =>
      !name.startsWith("_") &&
      !name.startsWith(".") &&
      !Analysis.prelude.has(name) &&
      !Analysis.builtins.has(name) &&
      Analysis.isIdentifier(name),
    load: (name, handle) =>
      `${name} <- mori$load(${handle === null ? "NULL" : JSON.stringify(handle)})`,
    export: (name) => `mori$export(${name})`,
  },
  transfer: "mori$load and mori$export",
  examples: new URL("../examples/", import.meta.url),
  requires: { program: "Rscript", find: () => R.find(), hint: R.installHint },
};

/** The R engine's implementation. */
export const implementation = Cells.implement(engine, spec);
