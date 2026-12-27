/**
 * Runs the C++ engine: its documents are C++ files whose cells start at `// @cell` lines,
 * and each runtime holds one program in a worker thread.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { implementation } from "@mori/cpp/host";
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
import { engine } from "./index.ts";
import * as Session from "./internal/session.ts";
import * as Reader from "./Reader.ts";

/** What is particular to C++. */
export const spec: Cells.Spec<Reader.Cell, Session.Session> = {
  formats: [CellFile.make("//")],
  parse: Reader.read,
  open: () => Effect.succeed({ refine: Session.refine, launch: Session.launch }),
  assign: (session, commit) => session.assign(commit),
  trials: (session) => session.trials,
  solve: (session, question) => session.solve(question),
  // C++ has no private names of a cell, and `_x` is an ordinary one.
  isPrivate: () => false,
  forms: {
    accepts: Reader.isName,
    load: (name, handle) =>
      `auto ${name} = mori::load(${handle === null ? "nullptr" : JSON.stringify(handle)});`,
    export: (name) => `mori::store(${name});`,
  },
  transfer: "mori::load and mori::store",
  examples: new URL("../examples/", import.meta.url),
};

/** The C++ engine's implementation. */
export const implementation = Cells.implement(engine, spec);
