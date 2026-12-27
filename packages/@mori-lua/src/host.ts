/**
 * Runs the Lua engine: its documents are files whose cells start at `-- @cell` lines,
 * and each runtime evaluates them in a worker thread that holds one Lua state, so a
 * document's cells share values across runs until the runtime stops.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { implementation } from "@mori/lua/host";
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
import type * as Worker from "@mori/core/Worker";
import { Effect } from "effect";
import * as Analysis from "./Analysis.ts";
import { engine } from "./index.ts";
import * as Session from "./internal/session.ts";

/** What is particular to Lua. */
export const spec: Cells.Spec<Analysis.Cell, Worker.Session<Analysis.Cell>> = {
  formats: [CellFile.make("--")],
  parse: Analysis.parseCell,
  describe: Analysis.describe,
  provided: (name) => Analysis.provided.has(name),
  open: () => Effect.succeed({ launch: Session.launch }),
  assign: (session, commit) => session.assign(commit),
  forms: {
    // Lua's standard library and helpers keep their names, so a Python `import math`
    // leaves `math` in Lua cells as Lua's own.
    accepts: (name) =>
      !name.startsWith("_") &&
      !Analysis.provided.has(name) &&
      Analysis.isIdentifier(name),
    load: (name, handle) =>
      `local ${name} = mori.load(${handle === null ? "nil" : Analysis.quote(handle)})`,
    export: (name) => `mori.export(${name})`,
  },
  examples: new URL("../examples/", import.meta.url),
};

/** The Lua engine's implementation. */
export const implementation = Cells.implement(engine, spec);
