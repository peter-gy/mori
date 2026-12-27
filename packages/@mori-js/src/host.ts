/**
 * Runs the JavaScript engine: its documents are files whose cells start at `// @cell`
 * lines, and each runtime evaluates them in a worker thread that holds its namespace,
 * so a document's cells share values across runs until the runtime stops.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { implementation } from "@mori/js/host";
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
import { engine } from "./index.ts";
import * as Analysis from "./Analysis.ts";
import * as Session from "./internal/session.ts";

const literal = (handle: string | null) =>
  handle === null ? "null" : JSON.stringify(handle);

/** What is particular to JavaScript. */
export const spec: Cells.Spec<Analysis.Cell, Worker.Session<Analysis.Cell>> = {
  formats: [CellFile.make("//")],
  parse: Analysis.parseCell,
  describe: Analysis.describe,
  provided: Analysis.provided,
  isPrivate: Analysis.isPrivate,
  open: () => Effect.succeed({ launch: Session.launch }),
  assign: (session, commit) => session.assign(commit),
  forms: {
    accepts: (name) =>
      !Analysis.isPrivate(name) &&
      Analysis.parseCell(`const ${name} = await mori.load(null);`).form?.name === name,
    load: (name, handle) => `const ${name} = await mori.load(${literal(handle)});`,
    export: (name) => `mori.export(${name});`,
  },
  examples: new URL("../examples/", import.meta.url),
};

/** The JavaScript engine's implementation. */
export const implementation = Cells.implement(engine, spec);
