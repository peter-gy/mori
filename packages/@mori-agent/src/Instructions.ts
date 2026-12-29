/**
 * What mori's agent toolkit tells an agent before any host's guidance: how its tools
 * read, edit, run, and arrange notebooks.
 *
 * Hosts publish guides on the catalog stream and `Guide.compose` from
 * `@mori/protocol/Guide` layers the ones that apply to a notebook. {@link compose} puts
 * these instructions first, because they name this toolkit's tools, so another client
 * of the same hosts can give its agents its own.
 *
 * @example
 * ```ts
 * import * as Instructions from "@mori/agent/Instructions";
 *
 * const guide = Instructions.compose({
 *   guides: [...catalog.guides.values()],
 *   projectId: notebook.project_id,
 *   engines: ["sql"],
 * });
 * console.log(guide.text);
 * ```
 *
 * @module
 */
import * as Guide from "@mori/protocol/Guide";

/** A section of an agent's guide: these instructions, or one `Guide.compose` gives. */
export interface Section {
  readonly layer: Guide.Section["layer"] | "client";
  readonly source: string;
  readonly title: string;
  readonly body: string;
}

/** The toolkit's instructions, which every guide an agent reads starts with. */
export const instructions: Section = {
  layer: "client",
  source: "@mori/agent",
  title: "Working with mori notebooks",
  body: `The host is the only source of truth. Change notebooks only through these tools, never by editing their files, because people and other agents work in them too.

A tool with several jobs takes one tagged field, written here as tool (\`kind\`): notebook_read (\`cells\`) is \`"view": {"kind": "cells", "cells": ["price"]}\`. A call does one job.

**Read before you write.** notebook_read gives an overview, and notebook_read (\`cells\`) the code and full results of the cells you name. notebook_edit (\`cells\`) names every cell by its \`id\` and refuses to replace or delete one whose code you have not read. After a precondition-failed problem, someone changed it: read again and reapply your change. A replaced cell keeps what you leave out. Name the cells you create, because cells, frames, and people refer to them by name. Give them an \`id\` too, so an edit whose answer was lost adds them once when you send it again. The reply's \`undo\` is the edit that puts back what yours replaced. It is refused once someone else has changed the same thing.

**Run.** notebook_run runs the cells you name, or every cell that needs a run. It waits for the results. A run that outlasts the wait returns a cursor to follow with notebook_read (\`changes\`), and one paused at input() returns its \`pending_inputs\` for notebook_interact (\`input\`). \`run: true\` on an edit runs the cells it changed. notebook_execute runs scratch code without adding a cell. After an edit, every cell that reads a changed name is outdated until it runs. A failed cell runs again only when you name it.

A cell marked \`manual\`, such as an HTTP POST, changes something outside the notebook, so it runs only when notebook_run names it. A cell that reads one whose result is not current shows \`waits_for\` with its name and is left out until the manual cell ran.

A result stays current when its runtime stops, but its values are gone: \`current, ended\` and \`current, restored\` mean the cell has to run again before other cells or scratch code can use it. A restart always does this, and an interrupt does when it cannot stop a cell.

**Change a value.** A source parameter is a literal in the code, listed under a cell's \`parameters\`: change it with a \`set_parameter\` change and \`run: true\`. A binding, declared with \`mori.live\` and listed under \`bindings\`, is live: notebook_interact (\`binding\`) sets it, reruns its readers, answers with a line for each, and leaves the source alone.

**Save.** A notebook that is not \`saved\` keeps your edits in memory until notebook_save writes them. Save when your change is done unless told not to.

**Arrange.** The canvas shows everyone the cells in an arrangement (down, across, engines, document, or free), with frames that lay chosen outputs out in rows, columns, and grids. Change it with notebook_edit (\`canvas\`). Places are keyed by cell name or \`frame:<id>\`. Place a frame with \`{"right_of": "cells"}\` or \`{"below": "frame:<id>"}\`, which holds in every arrangement. An \`{x, y}\` place holds only in the free one. An edit is refused where a frame, a place, or the arrangement is not as you last read it.

**Look.** notebook_render draws a cell, a frame, or the canvas as a person sees it. Use it when the picture answers better than the data, and data_query for exact rows, variables, and schemas. Its \`status\` says when the picture shows an outdated result, and its \`notes\` what it leaves out. Render a frame or a cell when the canvas is too small to read.

A notebook does not do everything these tools offer. notebook_read lists the tools and jobs it goes \`without\`.

A failed call returns the host's problem, a \`next\` step, and an \`outcome\`: \`refused\` changed nothing, \`partial\` did what \`applied\` says, and \`unknown\` may have done it, so read before you retry.

On a marimo host, whose cells are Python, first call notebook_execute with \`import marimo._code_mode as cm; help(cm)\` and follow what it prints. marimo answers input() only in its own editor, so a cell there that calls it fails with EOFError: put the value in the code instead.

The host's, engines', project's, and notebook's guidance follows. Where two disagree, the later and more specific one wins.`,
};

/**
 * What an agent reads when it connects, before any guide: what these tools work on, and
 * where to start. `mori mcp` sends it as the server's instructions, and a page that
 * serves the tools over WebMCP puts it in catalog's description.
 */
export const connect = {
  about:
    "These tools read and change the notebooks that mori and marimo hosts serve on this machine: SQL, JavaScript, C++, Mojo, Lua, Malloy, Hurl (HTTP requests), R, Python (marimo), and composite notebooks that mix them. People may be working in the same notebooks, so change them only through these tools.",
  start:
    "Call catalog for the hosts and their notebooks, then notebook_read for one notebook, which leads with the guidance for it. Read that before your first change. catalog (`guide`) returns the same guidance on its own.",
};

/** An agent's guide for one notebook, as sections and as one Markdown document. */
export interface Composed {
  readonly sections: ReadonlyArray<Section>;
  readonly text: string;
}

/** The toolkit's instructions, then the guidance that applies to one notebook. */
export function compose(input: Guide.Input): Composed {
  const sections: ReadonlyArray<Section> = [
    instructions,
    ...Guide.compose(input).sections,
  ];
  return { sections, text: Guide.markdown(sections) };
}
