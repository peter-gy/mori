import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type * as Backend from "@mori/core/Backend";
import * as Protocol from "@mori/core/Protocol";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { Effect } from "effect";
import * as DuckDb from "../src/DuckDbBackend.ts";
import * as Sqlite from "../src/SqliteBackend.ts";
import { makeRuntime, seed } from "../src/internal/runtime.ts";

/** SQLite over a file that another program writes to. */
const sqlite = Effect.gen(function* () {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-contract-"))),
    (path) => Effect.promise(() => Fs.rm(path, { recursive: true, force: true })),
  );
  const path = Path.join(directory, "papers.db");
  const writer = new DatabaseSync(path);

  writer.exec(
    "CREATE TABLE papers(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO papers VALUES (1, 'first')",
  );
  writer.close();

  const driver = yield* Sqlite.open(path);
  const { cells, relations } = seed(driver.catalog);
  let check: (() => Effect.Effect<void, Backend.BackendError>) | null = null;
  let edits = 0;
  const make: Backend.Make = (context) =>
    Effect.map(
      makeRuntime(driver, context, relations, { pollIntervalMs: 0 }, undefined),
      (runtime) => {
        check = runtime.checkExternalChanges;

        return runtime.backend;
      },
    );

  return {
    make,
    cells,
    touch: () =>
      Effect.gen(function* () {
        const other = new DatabaseSync(path);

        try {
          edits += 1;
          other.exec(`UPDATE papers SET title = 'edit ${edits}' WHERE id = 1`);
        } finally {
          other.close();
        }

        if (check !== null) {
          yield* check().pipe(Effect.ignore);
        }
      }),
  };
});

const duckdb = Effect.gen(function* () {
  const driver = yield* DuckDb.open(":memory:");

  return {
    make: (context: Backend.Context) =>
      Effect.map(
        makeRuntime(driver, context, new Map(), {}, undefined),
        ({ backend }) => backend,
      ),
    cells: [
      { id: Protocol.Schemas.CellId.make("numbers"), code: "SELECT 1 AS n" },
      { id: Protocol.Schemas.CellId.make("text"), code: "SELECT 'a' AS label" },
    ],
  };
});

EngineContract.runs("SQLite", sqlite);
EngineContract.runs("DuckDB", duckdb);

// The engine notices another program's write when it checks for changes, which a host
// does on a timer and on demand.
EngineContract.suite("SQLite", sqlite);
