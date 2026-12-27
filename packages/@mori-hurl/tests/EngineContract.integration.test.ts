import * as Cells from "@mori/core/Cells";
import * as Protocol from "@mori/core/Protocol";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { Effect } from "effect";
import { spec } from "../src/host.ts";
import { engine } from "../src/index.ts";
import * as GitHub from "./GitHub.ts";

EngineContract.runs(
  "Hurl",
  Effect.gen(function* () {
    const github = yield* Effect.acquireRelease(
      Effect.promise(() => GitHub.serve()),
      (served) => Effect.promise(() => served.close()),
    );

    return {
      make: Cells.backend(engine, spec({ variables: { github: github.url } }), {
        onCellChange: "autorun",
      }),
      cells: [
        { id: Protocol.Schemas.CellId.make("note"), code: "# A note" },
        {
          id: Protocol.Schemas.CellId.make("repo"),
          code: 'GET {{github}}/repos/marimo-team/marimo\nHTTP 200\n[Captures]\nstars: jsonpath "$.stargazers_count"',
        },
      ],
    };
  }),
);
