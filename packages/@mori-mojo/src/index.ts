/**
 * The Mojo engine: compiled Mojo documents with live bindings and Arrow tables,
 * executed in a persistent Mojo worker process per runtime.
 *
 * This module declares the engine and loads nothing that runs it, so browsers may
 * import it.
 *
 * @module
 */
import type * as Engine from "@mori/core/Engine";
import type * as Host from "./host.ts";

/** The module that runs the engine on a server, which browser bundles leave out. */
const host = "@mori/mojo/host";

/** The Mojo engine. */
export const engine: Engine.Engine = {
  kind: "mojo",
  name: "Mojo",
  description: "Compiled Mojo documents with live bindings and tables",
  language: "mojo",
  logos: ["mojo"],
  extensions: ["mojo"],
  guides: {
    host: {
      title: "Mojo notebooks",
      body: `Each runtime keeps one compiled Mojo worker process. Top-level \`var\`, \`def\`, \`fn\`, \`struct\`, \`trait\`, \`comptime\`, and \`import\` statements define names other cells read, and names starting with \`_\` stay private to their cell. Cells may stand in any order and are evaluated in dependency order.

Variables are read-only outside the cell that defines them, and a value must own what it holds: returning a borrowed \`Span\`, \`StringSpan\`, \`Pointer\`, or top-level \`ref\` across cells is rejected at compile time. Moving a top-level variable inside its own cell keeps it private to that cell.

A top-level literal declaration such as \`var alpha = 0.05\` is a source parameter that clients edit with notebook_edit set_parameter. \`var rate = mori.live(0.5, min=0.2, max=1.0, step=0.05)\` declares a runtime binding that clients change with notebook_interact (\`binding\`), rerunning readers without recompiling.

Uncaught \`raises\` errors keep every other cell's values. A native crash, a false \`assert\`, \`exit()\`, or forced interrupt ends the worker and starts a fresh one while keeping cached cell builds, so running cells again restores values without recompiling unchanged code. Python interop via \`from std.python import Python\` shares the Python environment beside \`mojo\`, and in-place mutations on a shared \`PythonObject\` do not trigger reactive reruns.`,
    },
    cells: `\`%%mojo\` cells share one compiled Mojo worker per runtime. Top-level \`var\`, \`def\`, \`struct\`, \`trait\`, \`comptime\`, and \`import\` declarations are shared across cells, and names starting with \`_\` stay private. Variables are read-only outside their defining cell, \`mori.live\` declares a runtime binding, \`mori.load\` receives JSON values and Arrow tables from other engines, with a table as a \`List\` of structs that have a field per column and numbers as \`Float64\`, and a \`List\` of structs leaves as an Arrow table.`,
  },
  load: () =>
    import(/* @vite-ignore */ host).then(
      (module: typeof Host) => module.implementation,
    ),
};
