/**
 * Imports a bounded file into a project that offers file import, and lists the file
 * types the project imports.
 *
 * @module
 */
import { Schemas } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api";
import { defineHostExtension, projectGroup } from "../defineHostExtension.ts";
import * as P from "../Parameters.ts";

/** The largest supported browser upload, in bytes. */
export const maxUploadBytes = 16 * 1024 * 1024;

/** A file type a project imports. */
export const Format = Schema.Struct({
  extension: Schema.String.check(Schema.isPattern(/^\.[A-Za-z0-9]+$/)).annotateKey({
    description: "The filename extension with its leading period, such as `.csv`.",
  }),
  label: Schema.String.annotateKey({
    description: "The name people know the format by, such as `CSV`.",
  }),
}).annotate({
  identifier: "MoriFileFormat",
  description: "A file type a project imports.",
});
export type Format = typeof Format.Type;

/** The file types a project imports and the largest file it accepts. */
export const Formats = Schema.Struct({
  formats: Schema.Array(Format).annotateKey({
    description: "The file types the project imports.",
  }),
  max_bytes: Schema.Int.annotateKey({
    description: "The largest file it accepts, in bytes.",
  }),
}).annotate({
  identifier: "MoriFileFormats",
  description: "What a project imports.",
});
export type Formats = typeof Formats.Type;

const formats = HttpApiEndpoint.get("formats", "/formats", {
  params: P.project,
  success: Formats,
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.files.formats")
  .annotate(OpenApi.Summary, "List the file types a project imports")
  .annotate(
    OpenApi.Description,
    "Answers the extensions the project imports, a name for each, and the largest file it accepts.",
  );

const importFile = HttpApiEndpoint.post("import", "/", {
  params: P.project,
  query: Schema.Struct({
    filename: Schema.NonEmptyString.annotateKey({
      description:
        "The file's name without a path. Its extension picks the format and it names the notebook.",
    }),
  }),
  headers: P.idempotent,
  payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
  success: Schemas.Notebook.pipe(HttpApiSchema.status(201)),
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.files.import")
  .annotate(OpenApi.Summary, "Import a data file and register its notebook")
  .annotate(
    OpenApi.Description,
    "The body is the file itself. The host stores it beside the project's files without overwriting any and registers a notebook for it, which the catalog stream publishes with this request's key.",
  );

export default defineHostExtension({
  name: "mori.files",
  objects: [],
  groups: [projectGroup("mori.files", [formats, importFile])],
});
