import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import * as DuckDb from "../src/DuckDbBackend.ts";
import { MOST_ATTACHED } from "../src/internal/duckdbRelations.ts";
import { liveSource } from "../src/internal/selectionSource.ts";

const page = { kind: "page", offset: 0, limit: 10 } as const;

/** Keeps the files of the sessions a test opens in a directory of its own. */
const temporary = Effect.acquireRelease(
  Effect.promise(async () => {
    const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-costs-"));
    vi.stubEnv("TMPDIR", root);

    return root;
  }),
  (root) =>
    Effect.promise(async () => {
      vi.unstubAllEnvs();
      await NodeFs.rm(root, { recursive: true, force: true });
    }),
);

/** Puts back what a test replaces, also when a query of it fails. */
const restored = Effect.addFinalizer(() =>
  Effect.sync(() => {
    vi.restoreAllMocks();
  }),
);

/** The size of each file below `root`. */
const files = (root: string) =>
  Effect.promise(async () => {
    const entries = await NodeFs.readdir(root, {
      recursive: true,
      withFileTypes: true,
    });

    return Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const { size } = await NodeFs.stat(
            NodePath.join(entry.parentPath, entry.name),
          );

          return size;
        }),
    );
  });

const megabytes = (sizes: ReadonlyArray<number>) =>
  sizes.reduce((sum, size) => sum + size, 0) / 1024 / 1024;

it.live("keeps every result of a session in one database beside the notebook's", () =>
  Effect.gen(function* () {
    using create = vi.spyOn(DuckDBInstance, "create");
    const db = yield* DuckDb.open(":memory:", true);

    for (let i = 0; i < 20; i++) {
      const { relation } = yield* db.execute(`SELECT ${i} AS n`, `result-${i}`);

      if (relation === undefined) {
        return yield* Effect.die("Expected a retained relation");
      }
      expect(yield* db.queryRelation(relation, page)).toMatchObject({
        total: 1,
        rows: [[String(i)]],
      });
    }
    yield* db.releaseRelation("result-3");

    expect(create).toHaveBeenCalledTimes(2);
  }).pipe(Effect.scoped),
);

it.live("reads of a catalog only what a result can reach", () =>
  Effect.gen(function* () {
    const db = yield* DuckDb.open(":memory:", true);
    yield* db.execute("CREATE TABLE sales(price INT)");
    yield* db.execute("CREATE VIEW Cheap AS SELECT * FROM sales WHERE price < 5");
    yield* db.execute("CREATE VIEW best AS SELECT * FROM cheap LIMIT 3");

    for (let i = 0; i < 50; i++) {
      yield* db.execute(`CREATE VIEW other_${i} AS SELECT * FROM sales`);
    }
    const read: Array<ReadonlyArray<string>> = [];
    const live = yield* liveSource(
      "duckdb",
      { kind: "select", sql: "SELECT * FROM best" },
      {
        ...db,
        selectionSources: (names) =>
          Effect.tap(db.selectionSources(names), (found) =>
            Effect.sync(() => {
              read.push(found.map(({ reference }) => reference.at(-1) ?? ""));
            }),
          ),
      },
    );

    expect(live?.from).toContain("FROM best");
    expect(read).toEqual([["best"], ["Cheap"], ["sales"]]);
  }).pipe(Effect.scoped),
);

/** Runs a query whose result takes about 9 MB on disk, and answers its last row. */
const large = (
  db: Effect.Success<ReturnType<typeof DuckDb.open>>,
  name: string,
  run = 1,
) =>
  Effect.gen(function* () {
    const { relation } = yield* db.execute(
      `SELECT i + ${run} AS a, hash(i * ${run}) AS b, hash(i) AS c FROM range(500000) t(i)`,
      name,
    );

    if (relation === undefined) {
      return yield* Effect.die("Expected a retained relation");
    }

    return db.queryRelation(relation, { ...page, offset: 499_999 });
  });

const last = (run: number) => ({
  total: 500_000,
  rows: [[String(499_999 + run), expect.any(String), expect.any(String)]],
});

it.live("gives back the disk space of a large result that a rerun replaced", () =>
  Effect.gen(function* () {
    const root = yield* temporary;
    const db = yield* DuckDb.open(":memory:", true);
    const kept = yield* large(db, "kept");
    yield* large(db, "run-1");
    const both = megabytes(yield* files(root));

    for (let run = 2; run <= 8; run++) {
      yield* large(db, `run-${run}`, run);
      yield* db.releaseRelation(`run-${run - 1}`);
    }

    expect(both).toBeGreaterThan(10);
    expect(megabytes(yield* files(root))).toBeLessThan(both * 1.5);
    expect(yield* kept).toMatchObject(last(1));
  }).pipe(Effect.scoped),
);

it.live("keeps few files open however many large results a session holds", () =>
  Effect.gen(function* () {
    const root = yield* temporary;
    const db = yield* DuckDb.open(":memory:", true);
    const count = MOST_ATTACHED + 4;
    const reads = yield* Effect.forEach(
      Array.from({ length: count }, (_, i) => i),
      (i) => large(db, `result-${i}`, i),
    );

    // A database and its log are a file each, and the shared one is there too.
    expect((yield* files(root)).length).toBeLessThanOrEqual(2 * MOST_ATTACHED + 2);
    expect(yield* reads[0]).toMatchObject(last(0));
    expect(yield* reads[count - 1]).toMatchObject(last(count - 1));

    const held = megabytes(yield* files(root));

    for (let i = 1; i < count; i++) {
      yield* db.releaseRelation(`result-${i}`);
    }
    expect(megabytes(yield* files(root))).toBeLessThan(held / 3);
    expect(yield* reads[0]).toMatchObject(last(0));
  }).pipe(Effect.scoped),
);

it.live("answers a large result in full when it gets no file of its own", () =>
  Effect.gen(function* () {
    yield* temporary;
    yield* restored;
    const db = yield* DuckDb.open(":memory:", true);
    const run = DuckDBConnection.prototype.run;
    const stuck: Array<string> = [];
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => Promise.all(stuck.map((path) => NodeFs.chmod(path, 0o700)))),
    );
    vi.spyOn(DuckDBConnection.prototype, "run").mockImplementation(async function (
      this: DuckDBConnection,
      sql,
      ...rest
    ) {
      const path = /^ATTACH '(.+)' AS/.exec(sql)?.[1];

      if (path === undefined) {
        return run.call(this, sql, ...rest);
      }
      // A process out of open files can delete no directory either.
      const kept = NodePath.join(NodePath.dirname(path), "kept");
      await NodeFs.mkdir(NodePath.join(kept, "inner"), { recursive: true });
      await NodeFs.chmod(kept, 0o500);
      stuck.push(kept);
      throw new Error("IO Error: Too many open files");
    });
    const read = yield* large(db, "result");

    expect(stuck).toHaveLength(1);
    expect(yield* read).toMatchObject(last(1));
  }).pipe(Effect.scoped),
);

it.live("answers with a preview when the results have no place on disk", () =>
  Effect.gen(function* () {
    yield* restored;
    const db = yield* DuckDb.open(":memory:", true);
    vi.spyOn(DuckDBInstance, "create").mockRejectedValue(
      new Error("IO Error: Too many open files"),
    );
    const result = yield* db.execute("SELECT 42 AS answer", "result");

    expect(result.rows).toEqual([["42"]]);
    expect(result.relation).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.live("adds no file for a result that is not large", () =>
  Effect.gen(function* () {
    const root = yield* temporary;
    const db = yield* DuckDb.open(":memory:", true);
    yield* db.execute("SELECT 0 AS n", "result-0");
    const first = yield* files(root);

    for (let i = 1; i <= 20; i++) {
      yield* db.execute(`SELECT i + ${i} AS n FROM range(3000) t(i)`, `result-${i}`);
    }

    expect(yield* files(root)).toHaveLength(first.length);
  }).pipe(Effect.scoped),
);
