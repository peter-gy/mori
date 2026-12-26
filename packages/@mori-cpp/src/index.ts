/**
 * The C++ engine: live C++23 documents whose cells form one program, compiled as they are
 * edited and run in memory that outlives each edit.
 *
 * This module declares the engine and loads nothing that runs it, so browsers may import
 * it. `@mori/cpp/host` holds the implementation.
 *
 * @module
 */
import type * as Engine from "@mori/core/Engine";
import type * as Host from "./host.ts";

/** The module that runs the engine on a server, which browser bundles leave out. */
const host = "@mori/cpp/host";

/** The C++ engine. */
export const engine: Engine.Engine = {
  kind: "cpp",
  name: "C++",
  description: "Live C++23 documents, compiled as you edit",
  language: "cpp",
  logos: ["cpp"],
  extensions: ["cpp"],
  // The program runs in WebAssembly, whose files live in its own memory.
  contained: true,
  reversible: true,
  solves: true,
  guides: {
    host: {
      title: "Live C++ notebooks",
      body: `All cells of a document form one C++23 program. A cell holds declarations and statements, the standard library is included, and \`using namespace std\` is in effect. Cells may stand in any order. A variable is read-only outside the cell that defines it, and a name belongs to one cell, so overloads of a function go into the same cell.

The last expression is the output. \`stat(label, value)\`, \`plot(ys, name).xlabel(text)\`, \`image(width, height, pixel)\`, \`md(text)\`, \`html(text)\`, and \`svg(text)\` add to it. A vector of structs shows as a table.

\`auto rate = slider("Rate", 0, 1, 0.3, 0.01)\` declares a runtime binding, as \`toggle(label, start)\` and \`input(label, start)\` do. Its arguments are literals. Change it with notebook_interact (\`binding\`), which runs its readers and compiles nothing. data_query (\`input\`) finds the value that makes a cell's first \`stat\` show a target. To change the starting value for everyone, rewrite the literal.

An edit keeps the values of every other cell, pointers included. A cell that throws, crashes, or is interrupted leaves the others as they were. Programs have no files, threads, or input.`,
    },
    cells: `\`%%cpp\` cells form one C++23 program per run. A top-level variable is shared and read-only in other cells, a table from another engine arrives as a vector of structs with one member per column, numbers arrive as double, a vector of structs leaves as a table, \`slider(label, min, max, start, step)\` declares a runtime binding, and \`stat\`, \`plot\`, and \`image\` show results.`,
  },
  load: () =>
    import(/* @vite-ignore */ host).then(
      (module: typeof Host) => module.implementation,
    ),
};
