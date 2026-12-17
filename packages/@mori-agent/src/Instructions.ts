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
 *   languages: ["sql"],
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

Read before you write. notebook_read gives an overview of every cell, and with \`cells\`, the code, etag, and full result of the cells you name. notebook_edit names every cell by the \`id\` notebook_read lists, checks each change against the etags your reads recorded, and refuses to replace or delete a cell whose code you have not read. A precondition-failed problem means someone changed it since: read again, reapply your change, and retry. A replaced cell keeps its name and settings unless you pass new ones. Name the cells you create, because cells, frames, and people refer to them by name.

runtime_run runs the cells you name, or every cell that needs a run: one that never ran, is outdated, or is not live. A failed cell whose result is current fails the same way until something it reads changes, so it runs again only when you name it. A cell marked \`manual\`, such as an HTTP POST, changes something outside the notebook, so it runs only when you name it in runtime_run, never from notebook_edit with \`run: true\`. A cell that reads one whose result is not current shows \`waits_for\` with its name: runtime_run without cells leaves it out with its result, and naming it skips it with reason \`manual\` until the manual cell ran. It, runtime_execute, and notebook_edit with \`run: true\` wait for the run and return each execution's outcome, output, console, and error. A run paused at input() returns its pending input for input_reply, and one that outlasts the wait returns a cursor for notebook_follow. After an edit, every cell that reads a changed name is outdated until it runs again. A result stays current when its runtime stops, because the notebook keeps it, but the new runtime does not hold its values: after a restart every result reads \`current, ended\` until it runs in the new runtime. An interrupt that cannot stop a cell replaces the runtime the same way. A notebook opened with results kept from an earlier session and no runtime shows them as \`current, restored\` until they run.

A source parameter is a literal in a cell's code, listed under its \`parameters\`: change it with notebook_edit's \`set_parameter\`, naming the declaring cell by its \`id\`, and \`run: true\`. A runtime binding, declared with \`mori.live\`, is a live value listed under \`bindings\` while the runtime runs: binding_commit sets it, starting the runtime when none runs, reruns the cells downstream, and leaves the source alone.

A notebook whose \`operations\` list notebook.save keeps edits in memory until notebook_save writes them. Save when your change is done unless told not to.

The canvas is part of the notebook, shown under \`canvas\` and changed with canvas_edit: the arrangement (down, across, engines, document, or free), frames that lay chosen cells' outputs out in rows, columns, and grids, and places keyed by cell name or \`frame:<id>\`. Place a frame with \`{"right_of": "cells"}\` or \`{"below": "frame:<id>"}\`, and every browser draws it there in every arrangement. A frame without a place goes below the frame before it, or right of the cells when it is first. An \`{x, y}\` place holds only in the free arrangement. Everyone viewing sees a change at once.

notebook_render shows you what a person sees: a cell's output, a frame, or the whole canvas, as an image. Render a chart, a drawing, or a layout when its picture answers the question better than its data, and read exact numbers with relation_query or value_read. Its \`status\` says when the picture shows an outdated result, and its \`notes\` name what the picture leaves out. The whole canvas draws at a zoom its text reads at when it fits an image's width, in bands like a tall output, and its notes say when its text is small: render a frame or a cell to read it. Look at the PNG: \`svg\` and \`html\` return an output's document as text to read, not a picture.

A failed tool returns the host's problem and a \`next\` step. An outcome of \`unknown\` means it may have applied, so read before you retry.

On a marimo host, whose cells are Python, first call runtime_execute with \`import marimo._code_mode as cm; help(cm)\` and follow what it prints. marimo answers input() only in its own editor, so a cell there that calls it fails with EOFError when you run it: put the value in the code instead.

The host's, engines', project's, and notebook's guidance follows. Where two disagree, the later and more specific one wins.`,
};

/**
 * What an agent reads when it connects, before any guide: what these tools work on, and
 * where to start. `mori mcp` sends it as the server's instructions, and a page that
 * serves the tools over WebMCP puts it in guide_read's description.
 */
export const connect = {
  about:
    "These tools read and change the notebooks that mori and marimo hosts serve on this machine: SQL, JavaScript, Lua, Malloy, Hurl (HTTP requests), Python (marimo), and composite notebooks that mix them. People may be working in the same notebooks, so change them only through these tools.",
  start:
    "catalog_read lists each host's notebooks and the operations each notebook permits. guide_read returns the rules every host shares, and with a host and notebook, everything that applies to that notebook from its host, engines, project, and the notebook itself. Read it before your first change to a notebook. notebook_read returns an overview of a notebook's cells with their status, the names they define and read, and a line that says what each result is, such as `table: 4 rows × 3 columns (region, orders, revenue)` or `line chart: Monthly revenue`, then its bindings and canvas, led by any guidance you have not read yet. Pass `cells` for the code and full results of the cells you work on. notebook_render shows a cell's output, a frame, or the canvas as an image.",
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
