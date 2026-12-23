/**
 * Guidance for agents, declared as data beside each host and composed per notebook.
 *
 * A host publishes a `mori.guide` record on its catalog stream for itself, for each
 * engine it runs, and for each project whose root holds an `AGENTS.md`. A notebook adds
 * its own guidance as Markdown in `app_config["mori.guide"]`. {@link compose} layers
 * the ones that apply to a notebook, so every client gives an agent the same guidance
 * for it. A client puts its own instructions, such as how its tools work, before them.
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
import { ProjectId } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { defineHostExtension } from "../defineHostExtension.ts";

const Id = Schema.NonEmptyString.annotateKey({
  description:
    "Stable within the host, such as `mori.sql` or `project:<project id>`. Publishing a guide again under its id replaces it.",
});

const text = {
  id: Id,
  source: Schema.String.annotateKey({
    description: "Who wrote it, such as `@mori/sql` or `AGENTS.md`.",
  }),
  title: Schema.String.annotateKey({ description: "The section's title." }),
  body: Schema.String.annotateKey({ description: "The guidance as Markdown." }),
};

const languages = Schema.NullOr(Schema.Array(Schema.String)).annotateKey({
  description:
    "The cell languages the guide covers, as `mori.syntax` names them, or null for every notebook of the host.",
});

const layer = <const Name extends string>(name: Name) =>
  Schema.Literal(name).annotateKey({
    description:
      "Where the guide applies, from the broadest layer to the narrowest: `host`, `engine`, then `project`.",
  });

/** Guidance for the notebooks of a whole host. */
export const HostGuide = Schema.Struct({
  layer: layer("host"),
  languages,
  ...text,
}).annotate({
  identifier: "MoriHostGuide",
  description: "Guidance for the notebooks of a whole host.",
});

/** Guidance for the cells one of the host's engines runs. */
export const EngineGuide = Schema.Struct({
  layer: layer("engine"),
  languages,
  ...text,
}).annotate({
  identifier: "MoriEngineGuide",
  description: "Guidance for the cells one of the host's engines runs.",
});

/** Guidance for every notebook of one project. */
export const ProjectGuide = Schema.Struct({
  layer: layer("project"),
  project_id: ProjectId.annotateKey({ description: "The project the guide covers." }),
  ...text,
}).annotate({
  identifier: "MoriProjectGuide",
  description: "Guidance for every notebook of one project.",
});

/** Guidance a host declares for agents that work with its notebooks, tagged on `layer`. */
export const Guide = Schema.Union([HostGuide, EngineGuide, ProjectGuide]).annotate({
  identifier: "MoriGuide",
  description: "Guidance a host declares for agents that work with its notebooks.",
});
export type Guide = typeof Guide.Type;

/** Where a guide applies, from the broadest layer to the narrowest. */
export type Layer = Guide["layer"];

/** The app config key that holds a notebook's own guidance as Markdown. */
export const key = "mori.guide";

/** One section of a composed guide. */
export interface Section {
  readonly layer: Layer | "notebook";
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
 * Composes the guidance for one notebook: the host's guides, the engine guides whose
 * languages the notebook uses, the project guide, and the notebook's own guide.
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
  const sections: ReadonlyArray<Section> = [...hosted, ...own];

  return { sections, text: markdown(sections) };
}

/** Guide sections as one Markdown document, each under its title and source. */
export const markdown = (
  sections: ReadonlyArray<Pick<Section, "source" | "title" | "body">>,
) =>
  sections
    .map(
      (section) => `## ${section.title}\n\n_From ${section.source}_\n\n${section.body}`,
    )
    .join("\n\n");

// A removal names its object by the record's `id` schema, which every layer shares and a
// union does not expose.
const removable = Object.assign(Guide.annotate({}), { fields: { id: Id } });

export default defineHostExtension({
  name: "mori.guide",
  objects: [{ kind: "mori.guide", put: removable, streams: ["catalog"], delete: true }],
  groups: [],
});
