/**
 * One JavaScript runtime's session: the worker that holds its namespace, which each
 * execution reaches with its cell compiled to a function.
 *
 * @module
 */
import type * as Cells from "@mori/core/Cells";
import * as Worker from "@mori/core/Worker";
import type * as Analysis from "../Analysis.ts";
import { compile } from "./compile.ts";

const url = new URL("worker.ts", import.meta.url);

/** Starts the worker of one runtime, which closing the scope stops. */
export const launch = (context: Cells.Launch<Analysis.Cell>) =>
  Worker.session({
    url,
    context,
    compile: ({ code, cell, inputs, outputs }) =>
      cell.program === null
        ? null
        : compile({ code, cell, program: cell.program, inputs, outputs }),
  });
