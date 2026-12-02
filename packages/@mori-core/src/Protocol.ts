/**
 * The marimo host protocol that mori hosts serve, including its experimental features.
 *
 * {@link Api} is the protocol's HTTP API mounted under {@link basePath}, so a mori host
 * answers at the same URLs as marimo itself.
 *
 * @module
 */
import { Host, Notebook, Schemas } from "@marimo-team/host-protocol/experimental";
import type {
  Composite as CompositeSchema,
  Links as LinksSchema,
  Segment as SegmentSchema,
} from "@mori/protocol/Composite";
import type { OutputPreview } from "@mori/protocol/Output";
import { events } from "@mori/protocol";
import { Context, Option } from "effect";
import type { Schema } from "effect";
import type { HttpApiEndpoint } from "effect/http-api";
import { OpenApi } from "effect/http-api";

export { Host, Notebook, Schemas };

export * as Problems from "@marimo-team/host-protocol/Problems";

export { Api, basePath, events } from "@mori/protocol";

/** One route of an API and the operation it performs. */
export interface Route {
  readonly method: string;
  /** The path with parameters such as `:notebook_id`. */
  readonly path: string;
  /** The operation name, such as `notebook.edit`. */
  readonly operation: string;
}

/** An API whose routes {@link routes} lists, such as {@link Api}. */
export interface Routes {
  readonly groups: Readonly<
    Record<
      string,
      { readonly endpoints: Readonly<Record<string, HttpApiEndpoint.Top>> }
    >
  >;
}

/** The routes of an API, each named by its operation. */
export const routes = (api: Routes): ReadonlyArray<Route> =>
  Object.values(api.groups).flatMap((group) =>
    Object.values(group.endpoints).map((endpoint) => ({
      method: endpoint.method,
      path: endpoint.path,
      operation: Option.getOrElse(
        Context.getOption(endpoint.annotations, OpenApi.Identifier),
        () => endpoint.identifier,
      ),
    })),
  );

/** Any event the catalog stream carries. */
export const CatalogEvent = events.CatalogStreamEvent;

/** A decoded catalog stream event. */
export type CatalogEvent = typeof CatalogEvent.Type;

/** Any event a notebook stream carries. */
export const NotebookEvent = events.NotebookStreamEvent;

/** A decoded notebook stream event. */
export type NotebookEvent = typeof NotebookEvent.Type;

/** Any event either stream carries. */
export type Event = CatalogEvent | NotebookEvent;

/** The name of an event, such as `cell` or `cell.removed`. */
export type EventName = Event["event"];

/** The kinds `kinds` accepts, such as `cell`, `analysis`, or `custom`. */
export type ObjectKind = typeof events.ObjectKind.Type;

/** The engines of a composite notebook. */
export type Composite = typeof CompositeSchema.Type;

/** The link cells of a composite notebook and the samples they hold. */
export type Links = typeof LinksSchema.Type;

/** One engine segment of a composite run. */
export type Segment = typeof SegmentSchema.Type;

export type HostObject = Of<typeof Schemas.Host>;

export type Project = Of<typeof Schemas.Project>;

export type NotebookRecord = Of<typeof Schemas.Notebook>;

export type Document = Of<typeof Schemas.Document>;

export type Cell = Of<typeof Schemas.Cell>;

export type CellConfig = Of<typeof Schemas.CellConfig>;

export type CellInput = Of<typeof Schemas.CellInput>;

export type Change = Of<typeof Schemas.Change>;

export type EditResponse = Of<typeof Schemas.EditResponse>;

export type CellVersion = Of<typeof Schemas.CellVersion>;

export type Runtime = Of<typeof Schemas.Runtime>;

export type RuntimeState = Of<typeof Schemas.RuntimeState>;

export type Attachment = Of<typeof Schemas.Attachment>;

export type Run = Of<typeof Schemas.Run>;

export type RunOrigin = Of<typeof Schemas.RunOrigin>;

export type RunOutcome = Of<typeof Schemas.RunOutcome>;

export type Execution = Of<typeof Schemas.Execution>;

export type ExecutionOutcome = Of<typeof Schemas.ExecutionOutcome>;

export type Revision = Of<typeof Schemas.Revision>;

export type Media = Of<typeof Schemas.Media>;

export type Output = Of<typeof Schemas.Output>;

/** A reference to the full text of a retained output. */
export type Preview = typeof OutputPreview.Type;

export type Console = Of<typeof Schemas.Console>;

export type ConsoleContent = Of<typeof Schemas.ConsoleContent>;

export type Variable = Of<typeof Schemas.Variable>;

export type Input = Of<typeof Schemas.Input>;

export type Analysis = Of<typeof Schemas.Analysis>;

export type CellAnalysis = Of<typeof Schemas.CellAnalysis>;

export type Decision = Of<typeof Schemas.Decision>;

export type HostRecord = Of<typeof Schemas.HostRecord>;

export type Json = Of<typeof Schemas.Custom>["data"];

export type NotebookId = Of<typeof Schemas.NotebookId>;

export type ProjectId = Of<typeof Schemas.ProjectId>;

export type CellId = Of<typeof Schemas.CellId>;

export type RunId = Of<typeof Schemas.RunId>;

export type ExecutionId = Of<typeof Schemas.ExecutionId>;

export type ItemId = Of<typeof Schemas.ItemId>;

export type RuntimeId = Of<typeof Schemas.RuntimeId>;

export type AttachmentId = Of<typeof Schemas.AttachmentId>;

export type Etag = Of<typeof Schemas.Etag>;

export type CodeFingerprint = Of<typeof Schemas.CodeFingerprint>;

export type Timestamp = Of<typeof Schemas.Timestamp>;

/** The decoded type of a protocol schema. */
export type Of<S extends Schema.Top> = S["Type"];
