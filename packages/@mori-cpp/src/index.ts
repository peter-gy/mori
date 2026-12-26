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
  guides: {
    host: {
      title: "Live C++ notebooks",
      body: `All cells form one C++23 program. A cell holds declarations and statements, and its last expression is its output.`,
    },
    cells: "`%%cpp` cells form one C++23 program per run.",
  },
  load: () =>
    import(/* @vite-ignore */ host).then(
      (module: typeof Host) => module.implementation,
    ),
};
