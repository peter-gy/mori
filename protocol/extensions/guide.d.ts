import { Schema } from "effect";
/** Guidance for the notebooks of a host, or for those with cells of some engines. */
export declare const HostGuide: Schema.Struct<{
    readonly id: Schema.NonEmptyString;
    readonly source: Schema.String;
    readonly title: Schema.String;
    readonly body: Schema.String;
    readonly layer: Schema.Literal<"host">;
    readonly engines: Schema.NullOr<Schema.$Array<Schema.String>>;
}>;
/** Guidance for every notebook of one project. */
export declare const ProjectGuide: Schema.Struct<{
    readonly id: Schema.NonEmptyString;
    readonly source: Schema.String;
    readonly title: Schema.String;
    readonly body: Schema.String;
    readonly layer: Schema.Literal<"project">;
    readonly project_id: Schema.brand<Schema.String, "ProjectId">;
}>;
/** Guidance a host declares for agents that work with its notebooks, tagged on `layer`. */
export declare const Guide: Schema.Union<readonly [Schema.Struct<{
    readonly id: Schema.NonEmptyString;
    readonly source: Schema.String;
    readonly title: Schema.String;
    readonly body: Schema.String;
    readonly layer: Schema.Literal<"host">;
    readonly engines: Schema.NullOr<Schema.$Array<Schema.String>>;
}>, Schema.Struct<{
    readonly id: Schema.NonEmptyString;
    readonly source: Schema.String;
    readonly title: Schema.String;
    readonly body: Schema.String;
    readonly layer: Schema.Literal<"project">;
    readonly project_id: Schema.brand<Schema.String, "ProjectId">;
}>]>;
export type Guide = typeof Guide.Type;
/** Whose notebooks a guide covers. */
export type Layer = Guide["layer"];
/** The app config key that holds a notebook's own guidance as Markdown. */
export declare const key = "mori.guide";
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
    /** The engines of the notebook's cells, which select the host's guides. */
    readonly engines: Iterable<string>;
    /** The notebook's own guidance, `app_config["mori.guide"]`, when it is Markdown. */
    readonly notebook?: unknown;
}
/** The sections that apply to one notebook, in the order an agent reads them. */
export interface Composed {
    readonly sections: ReadonlyArray<Section>;
    /** The sections as one Markdown document. */
    readonly text: string;
}
/**
 * Composes the guidance for one notebook: the host's guides, the project guide, and the
 * notebook's own guide.
 *
 * A guide with engines applies when the notebook has a cell of one of them. The host's
 * guides keep the order it published them in, the broadest first.
 */
export declare function compose(input: Input): Composed;
/** Guide sections as one Markdown document, each under its title and source. */
export declare const markdown: (sections: ReadonlyArray<Pick<Section, "source" | "title" | "body">>) => string;
declare const _default: {
    groups: readonly [];
    objects: readonly {
        readonly kind: "mori.guide";
        readonly put: Schema.Union<readonly [Schema.Struct<{
            readonly id: Schema.NonEmptyString;
            readonly source: Schema.String;
            readonly title: Schema.String;
            readonly body: Schema.String;
            readonly layer: Schema.Literal<"host">;
            readonly engines: Schema.NullOr<Schema.$Array<Schema.String>>;
        }>, Schema.Struct<{
            readonly id: Schema.NonEmptyString;
            readonly source: Schema.String;
            readonly title: Schema.String;
            readonly body: Schema.String;
            readonly layer: Schema.Literal<"project">;
            readonly project_id: Schema.brand<Schema.String, "ProjectId">;
        }>]> & {
            fields: {
                id: Schema.NonEmptyString;
            };
        };
        readonly streams: readonly ["catalog"];
        readonly delete: true;
    }[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.guide";
};
export default _default;
