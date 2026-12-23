import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Protocol from "@mori/core/Protocol";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { Effect } from "effect";
import * as Runtime from "../src/internal/runtime.ts";

EngineContract.runs(
  "Malloy",
  Effect.acquireRelease(
    Effect.promise(() =>
      NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-malloy-contract-")),
    ),
    (root) => Effect.promise(() => NodeFs.rm(root, { recursive: true, force: true })),
  ).pipe(
    Effect.map((root) => ({
      make: Runtime.make({ onCellChange: "autorun", root, path: () => null }),
      cells: [
        {
          id: Protocol.Schemas.CellId.make("numbers"),
          code: 'source: numbers is duckdb.sql("""SELECT 1 AS n""")',
        },
        {
          id: Protocol.Schemas.CellId.make("shown"),
          code: "run: numbers -> { select: n }",
        },
      ],
    })),
  ),
);
