import * as NodeOs from "node:os";
import * as Protocol from "@mori/core/Protocol";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { Duration, Effect, Layer } from "effect";
import * as Analysis from "../src/Analysis.ts";
import * as Hurl from "../src/Hurl.ts";
import * as Runtime from "../src/internal/runtime.ts";
import * as GitHub from "./GitHub.ts";

EngineContract.runs(
  "Hurl",
  Effect.gen(function* () {
    const binaries = yield* Hurl.locate();
    const platform = yield* Layer.build(Hurl.platform);
    const github = yield* Effect.acquireRelease(
      Effect.promise(() => GitHub.serve()),
      (served) => Effect.promise(() => served.close()),
    );

    return {
      make: Runtime.make({
        binaries,
        platform,
        onCellChange: "autorun",
        root: () => NodeOs.tmpdir(),
        cell: (code) =>
          Hurl.parse(binaries, code).pipe(
            Effect.provide(platform),
            Effect.map((parsed) => Analysis.parseCell(code, parsed)),
            Effect.orDie,
          ),
        variables: new Map([["github", github.url]]),
        secrets: new Map(),
        allow: undefined,
        hostFiles: false,
        timeout: Duration.seconds(10),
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
