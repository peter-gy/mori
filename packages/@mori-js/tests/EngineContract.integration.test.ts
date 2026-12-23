import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as CellsContract from "@mori/core/testing/CellsContract";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { Effect } from "effect";
import * as Cells from "@mori/core/Cells";
import { engine } from "../src/index.ts";
import { implementation, spec } from "../src/host.ts";

const cells: ReadonlyArray<Protocol.CellInput> = [
  { id: Protocol.Schemas.CellId.make("data"), code: "const data = { n: 1 };" },
];

// An analysis of a revision without the defining cell takes its names out of the
// namespace, and the analysis of the full revision lets a later run bind them again.
const make = Cells.backend(engine, spec, { onCellChange: "autorun" });

EngineContract.runs("JavaScript", Effect.succeed({ make, cells }));

EngineContract.suite(
  "JavaScript",
  Effect.succeed({
    make,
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

CellsContract.suite("JavaScript", {
  implementation,
  extension: "js",
  comment: "//",
  chain: {
    rate: "const rate = 2;",
    rerate: "const rate = 5;",
    doubled: "const doubled = rate * 2;",
    tripled: "const tripled = rate * 3;",
    label: "`${rate} and ${doubled}`",
    other: "const other = 7;",
  },
  values: {
    price: "const price = 17;",
    rows: "const rows = [{ x: 7 }, { x: 9 }];",
    fn: "const fn = (z) => z + 1;",
  },
  live: {
    gravity: "const gravity = mori.live(9.8, { min: 0, max: 20, step: 0.1 });",
    fall: "const fall = gravity * 2;",
    label: "`Fall: ${fall.toFixed(1)}`",
    fixed: "const gravity = 7;",
  },
  console: {
    flood: 'while (true) print("tick");',
    once: 'print("before");\n"after"',
  },
});
