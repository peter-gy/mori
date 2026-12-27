/**
 * Tries code for a cell while someone types it, and edits the document only when it fits.
 *
 * The [spec](../../extensions/cells/spec.md) defines which cells a client may try and
 * what each answer means.
 *
 * @module
 */
import * as Problems from "@marimo-team/host-protocol/Problems";
import { Schemas } from "@marimo-team/host-protocol/experimental";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api";
import { defineHostExtension, notebookGroup } from "../defineHostExtension.ts";
import * as P from "../Parameters.ts";

const { CellDiagnostic, CellId, EditResponse, Etag, NotebookId, RunId } = Schemas;

/** The body of `mori.cell.try`. */
export const Try = Schema.Struct({
  base_etag: Etag.annotateKey({
    description: "The cell's etag when the client last read or changed it.",
  }),
  code: Schema.String.annotateKey({
    description: "The cell's code as it is now typed.",
  }),
}).annotate({
  identifier: "MoriTry",
  description: "Code for a cell, as far as someone typed it.",
});
export type Try = typeof Try.Type;

const kind = <const Kind extends string>(name: Kind, description: string) =>
  Schema.Literal(name).annotateKey({ description });

const Accepted = Schema.Struct({
  kind: kind("accepted", "The code fits, and the document has it now."),
  edit: EditResponse.annotateKey({
    description: "What the edit answered, with the cell's new etag.",
  }),
  run_id: Schema.NullOr(RunId).annotateKey({
    description:
      "The run of the cell and the cells that read from it, or null when the cell had this code already.",
  }),
}).annotate({
  identifier: "MoriTryAccepted",
  description: "The code fits, and the document has it now.",
});

const Refused = Schema.Struct({
  kind: kind("refused", "The code does not fit, and nothing changed."),
  cell_id: CellId.annotateKey({
    description:
      "The cell the error is in. It is another one when that cell could no longer run.",
  }),
  error: CellDiagnostic.annotateKey({
    description: "The first error, with its place in the code of `cell_id`.",
  }),
}).annotate({
  identifier: "MoriTryRefused",
  description: "The code does not fit, and nothing changed.",
});

/** What stopped a try before its end. */
export const StoppedBy = Schema.Literals(["interrupt", "newer-try", "other-work"]);
export type StoppedBy = typeof StoppedBy.Type;

const Stopped = Schema.Struct({
  kind: kind("stopped", "The code did not run to its end, and nothing changed."),
  by: StoppedBy.annotateKey({
    description:
      "What stopped it: `interrupt` when someone interrupted, stopped, or restarted the runtime, `newer-try` when a later try of the cell took its place, and `other-work` when it kept a run, a binding, or the try of another cell waiting.",
  }),
}).annotate({
  identifier: "MoriTryStopped",
  description: "The code did not run to its end, and nothing changed.",
});

/** What came of a {@link Try}, tagged on `kind`. */
export const Tried = Schema.Union([Accepted, Refused, Stopped]).annotate({
  identifier: "MoriTried",
  description: "What came of trying a cell's code, tagged on `kind`.",
});
export type Tried = typeof Tried.Type;

const attempt = HttpApiEndpoint.post("try", "/cells/:id/try", {
  params: Schema.Struct({
    notebookId: NotebookId.annotateKey({ description: "The notebook's id." }),
    id: CellId.annotateKey({ description: "The cell the code is for." }),
  }).pipe(Schema.encodeKeys({ notebookId: "notebook_id" })),
  headers: P.idempotent,
  payload: Try,
  success: Tried.pipe(HttpApiSchema.status(200)),
  error: [
    ...Problems.Mutation.members,
    Problems.NoRuntimeProblem,
    Problems.PreconditionFailedProblem,
  ],
})
  .annotate(OpenApi.Identifier, "mori.cell.try")
  .annotate(OpenApi.Summary, "Try a cell's code while it is typed")
  .annotate(
    OpenApi.Description,
    "Runs the code if the cell still has `base_etag`. Code that compiles, runs to its end, and leaves every other cell able to run becomes an edit and a run like any other. Any other code changes nothing. A later try of the same cell stops this one.",
  );

export default defineHostExtension({
  name: "mori.cell",
  objects: [],
  groups: [notebookGroup("mori.cell", [attempt])],
});
