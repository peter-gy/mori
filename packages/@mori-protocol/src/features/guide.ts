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
  body: `Hosts serve notebooks over the marimo host protocol. The host is the only source of truth: read state from it and change it only through these tools, never by editing notebook files.

Start with catalog_read to see the hosts, their notebooks, and what each notebook permits in \`operations\`. Then call notebook_read on the notebook you work on. It returns each cell's code, language, etag, freshness, output, and error, and the guide composed for that notebook, which you follow.

Read before you write. notebook_edit fills each change's base_etag from your last read of that cell, the order, or the app config, and refuses a change to a cell you have not read. A precondition-failed problem means someone changed it since. Read again, apply your change to what is there now, and retry. Changing a cell keeps its name and settings unless you pass new ones. Name the cells you create, because other cells, frames, and people refer to cells by name.

Runs are asynchronous. runtime_run runs the cells you name, or every cell that is not current, and like runtime_execute it waits for the run and returns each execution's outcome, output, console, and error. A run that stops at an input() returns at once with the pending input, which input_reply answers. A run that outlasts the wait returns a cursor: call notebook_follow with it. A result is current or outdated. After an edit, every cell that reads a changed name is outdated until it runs again.

An input changes in one of two ways. A source parameter is a literal in a cell's code, listed under the cell's \`parameters\`. Change it with notebook_edit's \`set_parameter\` change and \`run: true\`. A runtime binding is a live value an engine publishes under \`bindings\`. binding_commit changes it in the running engine and leaves the source alone.

A notebook that lists notebook.save keeps edits in memory until notebook_save writes them. Save when your change is done unless you were asked not to.

The canvas is part of the notebook. notebook_read shows it under \`canvas\`, and notebook_configure changes it with a \`canvas\` patch: the arrangement (down, across, engines, document, or free), free positions keyed by cell name or \`frame:<id>\`, and frames by id that lay chosen cells out as rows, columns, and grids. Everyone viewing the notebook sees a change at once. Each viewer keeps their own pan and zoom.

A tool that fails returns the host's problem and a \`next\` step. An outcome of \`unknown\` means the request may have been applied: read the notebook before you retry it.

On a host whose cells are Python (marimo), call runtime_execute with \`import marimo._code_mode as cm; help(cm)\` before anything else and follow what it prints.

The sections below come from the host, its engines, the project, and the notebook. Where two disagree, the later and more specific one wins.`,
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
