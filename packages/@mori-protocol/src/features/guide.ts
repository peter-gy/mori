/**
 * Guidance for agents, declared as data beside each host and composed per notebook.
 *
 * A host publishes a `mori.guide` record on its catalog stream for itself, for each
 * engine it runs, and for each project whose root holds an `AGENTS.md`. A notebook adds
 * its own guidance as Markdown in `app_config["mori.guide"]`. {@link compose} layers
 * them under the {@link protocol} guide every client prepends, so an agent reads the
 * same instructions whichever client connects it.
 *
 * @example
 * ```ts
 * import * as Guide from "@mori/protocol/Guide";
 *
 * const guide = Guide.compose({
 *   guides: [...catalog.guides.values()],
 *   projectId: notebook.project_id,
 *   languages: ["sql"],
 *   notebook: document.app_config["mori.guide"],
 * });
 * console.log(guide.text);
 * ```
 *
 * @module
 */
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import { ProjectId } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";

/** Where a guide applies, from the broadest layer to the narrowest. */
export const Layer = Schema.Literals(["host", "engine", "project"]);
export type Layer = typeof Layer.Type;

/** Guidance a host declares for agents that work with its notebooks. */
export const Guide = Schema.Struct({
  /** Stable within the host, such as `mori.sql` or `project:<project id>`. */
  id: Schema.NonEmptyString,
  layer: Layer,
  /** The project a `project` guide belongs to, and null for the other layers. */
  project_id: Schema.NullOr(ProjectId),
  /**
   * The cell languages the guide covers, as `mori.syntax` names them, or null for
   * every notebook of the host.
   */
  languages: Schema.NullOr(Schema.Array(Schema.String)),
  /** Who wrote it, such as `@mori/sql` or `AGENTS.md`. */
  source: Schema.String,
  title: Schema.String,
  /** Markdown. */
  body: Schema.String,
}).annotate({ identifier: "MoriGuide" });
export type Guide = typeof Guide.Type;

/** The app config key that holds a notebook's own guidance as Markdown. */
export const key = "mori.guide";

/** What every client tells an agent before any host's guidance. */
export const protocol: Pick<Guide, "source" | "title" | "body"> = {
  source: "@mori/protocol",
  title: "Working with mori notebooks",
  body: `The host is the only source of truth. Change notebooks only through these tools, never by editing their files, because people and other agents work in them too.

Read before you write. notebook_read gives an overview of every cell, and with \`cells\`, the code, etag, and full result of the cells you name. notebook_edit checks each change against the etags your reads recorded, and refuses to replace or delete a cell whose code you have not read. A precondition-failed problem means someone changed it since: read again, reapply your change, and retry. A replaced cell keeps its name and settings unless you pass new ones. Name the cells you create, because cells, frames, and people refer to them by name.

runtime_run runs the cells you name, or every cell that needs a run: one that never ran, is outdated, failed, or is not live. It, runtime_execute, and notebook_edit with \`run: true\` wait for the run and return each execution's outcome, output, console, and error. A run paused at input() returns its pending input for input_reply, and one that outlasts the wait returns a cursor for notebook_follow. After an edit, every cell that reads a changed name is outdated until it runs again. A result stays current when its runtime stops, because the notebook keeps it, but the new runtime does not hold its values: after a restart every result reads \`current, ended\` until it runs in the new runtime. An interrupt that cannot stop a cell replaces the runtime the same way. A notebook opened with results kept from an earlier session and no runtime shows them as \`current, restored\` until they run.

A source parameter is a literal in a cell's code, listed under its \`parameters\`: change it with notebook_edit's \`set_parameter\` and \`run: true\`. A runtime binding, declared with \`mori.live\`, is a live value listed under \`bindings\` while the runtime runs: binding_commit sets it, starting the runtime when none runs, reruns the cells downstream, and leaves the source alone.

A notebook whose \`operations\` list notebook.save keeps edits in memory until notebook_save writes them. Save when your change is done unless told not to.

The canvas is part of the notebook, shown under \`canvas\` and changed with notebook_configure's \`canvas\` patch: the arrangement (down, across, engines, document, or free), frames that lay chosen cells' outputs out in rows, columns, and grids, and places keyed by cell name or \`frame:<id>\`. Place a frame with \`{"right_of": "cells"}\` or \`{"below": "frame:<id>"}\`, and every browser draws it there in every arrangement. A frame without a place goes below the frame before it, or right of the cells when it is first. An \`{x, y}\` place holds only in the free arrangement. Everyone viewing sees a change at once.

notebook_render shows you what a person sees: a cell's output, a frame, or the whole canvas, as an image. Render a chart, a drawing, or a layout when its picture answers the question better than its data, and read exact numbers with relation_query or value_read. Its \`status\` says when the picture shows an outdated result, and its \`notes\` name what the picture leaves out. The whole canvas draws at a zoom its text reads at when it fits an image's width, in bands like a tall output, and its notes say when its text is small: render a frame or a cell to read it. Look at the PNG: \`svg\` and \`html\` return an output's document as text to read, not a picture.

A failed tool returns the host's problem and a \`next\` step. An outcome of \`unknown\` means it may have applied, so read before you retry.

On a marimo host, whose cells are Python, first call runtime_execute with \`import marimo._code_mode as cm; help(cm)\` and follow what it prints. marimo answers input() only in its own editor, so a cell there that calls it fails with EOFError when you run it: put the value in the code instead.

The host's, engines', project's, and notebook's guidance follows. Where two disagree, the later and more specific one wins.`,
};

/** One section of a composed guide. */
export interface Section {
  readonly layer: "protocol" | Layer | "notebook";
  readonly source: string;
  readonly title: string;
  readonly body: string;
}

/** What {@link compose} layers for one notebook. */
export interface Input {
  /** The guides the notebook's host published. */
  readonly guides: Iterable<Guide>;
  /** The notebook's project, which selects its `project` guide. */
  readonly projectId: string | null;
  /** The languages of the notebook's cells, which select host and engine guides. */
  readonly languages: Iterable<string>;
  /** The notebook's own guidance, `app_config["mori.guide"]`, when it is Markdown. */
  readonly notebook?: unknown;
}

/** The sections that apply to one notebook, in the order an agent reads them. */
export interface Composed {
  readonly sections: ReadonlyArray<Section>;
  /** The sections as one Markdown document. */
  readonly text: string;
}

const order: Record<Layer, number> = { host: 0, engine: 1, project: 2 };

/**
 * Composes the guidance for one notebook: the {@link protocol} guide, then the host's
 * guides, the engine guides whose languages the notebook uses, the project guide, and
 * the notebook's own guide.
 *
 * A guide with languages applies when the notebook has a cell in one of them. Guides
 * of one layer keep the order the host published them in.
 */
export function compose(input: Input): Composed {
  const languages = new Set(input.languages);
  const applies = (guide: Guide) =>
    guide.layer === "project"
      ? guide.project_id === input.projectId
      : guide.languages === null ||
        guide.languages.some((language) => languages.has(language));
  // Sorting is stable, so guides of one layer keep the order the host published.
  const hosted = [...input.guides]
    .filter(applies)
    .sort((a, b) => order[a.layer] - order[b.layer])
    .map((guide): Section => ({
      layer: guide.layer,
      source: guide.source,
      title: guide.title,
      body: guide.body,
    }));
  const own =
    typeof input.notebook === "string" && input.notebook.trim() !== ""
      ? [
          {
            layer: "notebook" as const,
            source: `app_config["${key}"]`,
            title: "This notebook",
            body: input.notebook.trim(),
          },
        ]
      : [];
  const sections: ReadonlyArray<Section> = [
    { layer: "protocol", ...protocol },
    ...hosted,
    ...own,
  ];

  return {
    sections,
    text: sections
      .map(
        (section) =>
          `## ${section.title}\n\n_From ${section.source}_\n\n${section.body}`,
      )
      .join("\n\n"),
  };
}

export default defineFeature({
  objects: [
    { kind: "mori.guide", schema: Guide, streams: ["catalog"], removable: true },
  ],
});
