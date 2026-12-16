/**
 * One Lua runtime's session: the worker that holds its Lua state, which each execution
 * reaches as a chunk that returns the values its cell binds and shows.
 *
 * @module
 */
import type * as Cells from "@mori/core/Cells";
import * as Worker from "@mori/core/Worker";
import type * as Analysis from "../Analysis.ts";

const url = new URL("worker.ts", import.meta.url);

/**
 * The source the worker evaluates for a parsed cell: its code ending in a `return` of
 * the worker's mark, a table holding the values of `outputs`, and the values its last
 * statement gives, packed.
 *
 * The worker passes the mark and its own `table.pack` as the chunk's arguments, so a
 * cell that rebinds `table` still runs, and a `return` inside a top-level block, which
 * returns no mark, ends the cell early. The rewrite stays on the lines of the
 * statement it replaces and the prefix stays on the first line, so the line numbers of
 * errors match the cell's code.
 */
function compile(
  text: string,
  ending: Analysis.Ending | null,
  outputs: ReadonlyArray<string>,
) {
  const captured = "{" + outputs.map((name) => name + " = " + name).join(", ") + "}";
  const body =
    ending === null
      ? text + "\nreturn __mori_mark, " + captured
      : text.slice(0, ending.start) +
        "local __mori_out = __mori_pack(" +
        ending.values +
        ") return __mori_mark, " +
        captured +
        ", __mori_out" +
        text.slice(ending.end);

  return "local __mori_mark, __mori_pack = ... " + body;
}

/** Starts the worker of one runtime, which closing the scope stops. */
export const launch = (context: Cells.Launch<Analysis.Cell>) =>
  Worker.session({
    url,
    context,
    compile: ({ cell, outputs }) =>
      cell.text === null ? null : { source: compile(cell.text, cell.ending, outputs) },
    float: (cell) =>
      cell.form?.kind === "live" && cell.form.problem === null && cell.form.float,
  });
