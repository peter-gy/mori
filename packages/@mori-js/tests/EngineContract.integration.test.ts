import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { Effect } from "effect";
import * as Cells from "@mori/core/Cells";
import { engine } from "../src/index.ts";
import { spec } from "../src/host.ts";

const cells: ReadonlyArray<Protocol.CellInput> = [
  { id: Protocol.Schemas.CellId.make("data"), code: "const data = { n: 1 };" },
];

// An analysis of a revision without the defining cell takes its names out of the
// namespace, and the analysis of the full revision lets a later run bind them again.
EngineContract.suite(
  "JavaScript",
  Effect.succeed({
    make: Cells.backend(engine, spec, { onCellChange: "autorun" }),
    cells,
    touch: (backend, document) =>
      Effect.gen(function* () {
        const analyze = backend.analyze;

        if (analyze === undefined) {
          return;
        }
        yield* Effect.ignore(
          analyze(Document.make({ notebookId: document.notebookId, cells: [] })),
        );
        yield* Effect.ignore(analyze(document));
      }),
  }),
);
