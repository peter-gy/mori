/**
 * The path parameters and headers mori's routes share, described as marimo's are.
 *
 * @module
 */
import { ExecutionId, NotebookId, ProjectId } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";

const notebookId = NotebookId.annotateKey({ description: "The notebook's id." });

/** The notebook a route names in its path. */
export const notebook = Schema.Struct({ notebookId }).pipe(
  Schema.encodeKeys({ notebookId: "notebook_id" }),
);

/** The notebook and the retained execution a route names in its path. */
export const execution = Schema.Struct({
  notebookId,
  executionId: ExecutionId.annotateKey({ description: "The execution's id." }),
}).pipe(Schema.encodeKeys({ notebookId: "notebook_id", executionId: "execution_id" }));

/** The project a route names in its path. */
export const project = Schema.Struct({
  projectId: ProjectId.annotateKey({ description: "The project's id." }),
}).pipe(Schema.encodeKeys({ projectId: "project_id" }));

/** The key every mutation carries. */
export const idempotent = Schema.Struct({
  idempotencyKey: Schema.NonEmptyString.annotateKey({
    description:
      "A key the client makes up for this request, such as a UUID. Sending the same request again with its key returns the first answer without doing the work twice, and events the request causes carry the key as `request_id`. Sending the key with another request is a `conflict`.",
  }),
}).pipe(Schema.encodeKeys({ idempotencyKey: "idempotency-key" }));
