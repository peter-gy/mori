/**
 * The engines mori serves, each declared by its own package and registered here once.
 *
 * The composite cell grammar's markers, the `mori serve` commands, and the logos and
 * names clients show for cells and files all come from {@link engines}. Adding an
 * engine to mori takes its declaration in {@link engines} and its package in this
 * package's dependencies. Declarations load nothing that runs an engine, so browsers
 * may import this module.
 *
 * @example
 * ```ts
 * import { ComposeHost, Engines } from "@mori/compose";
 *
 * const host = ComposeHost.layer({ root: "documents", engines: Engines.engines });
 * ```
 *
 * @module
 */
import type * as Engine from "@mori/core/Engine";
import { engine as cpp } from "@mori/cpp";
import { engine as hurl } from "@mori/hurl";
import { engine as js } from "@mori/js";
import { engine as lua } from "@mori/lua";
import { engine as malloy } from "@mori/malloy";
import { engine as mojo } from "@mori/mojo";
import { engine as r } from "@mori/r";
import { engine as sql } from "@mori/sql";

export { cpp, hurl, js, lua, malloy, mojo, r, sql };

/**
 * Python, whose documents marimo serves. A composite host runs `%%python` cells in a
 * stock `marimo edit` it owns.
 */
export const python: Engine.Engine = {
  kind: "python",
  name: "Python",
  description: "Python documents served by marimo",
  language: "python",
  logos: ["python", "marimo"],
  extensions: ["py"],
  guides: {
    cells: `\`%%python\` cells run in a private marimo kernel. A top-level assignment binds a variable, tables from other engines arrive as lists of dicts, and \`input()\` asks a question that pauses the run until notebook_interact (\`input\`) answers it.`,
  },
};

/** Every engine, in the order a composite host lists the engines a document uses. */
export const engines: ReadonlyArray<Engine.Engine> = [
  sql,
  python,
  js,
  cpp,
  mojo,
  lua,
  malloy,
  hurl,
  r,
];

/** The engine of `kind`, such as `lua`, if one is registered. */
export const find = (kind: string): Engine.Engine | undefined =>
  engines.find((engine) => engine.kind === kind);
