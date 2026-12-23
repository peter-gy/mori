/**
 * One notebook's session while readers come and go: every answer belongs to its request,
 * and a session the engine lost takes exactly its own results with it.
 */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Arrow from "apache-arrow";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { Arbitrary, Effect, Fiber, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import * as DuckDb from "../src/DuckDbBackend.ts";
import * as Sqlite from "../src/SqliteBackend.ts";
import { makeRuntime } from "../src/internal/runtime.ts";
import * as Relations from "@mori/protocol/Relations";
import { interrupted, setup, snapshot } from "./host.ts";

const arrow = "application/vnd.apache.arrow.stream";
const cellId = (id: string) => Protocol.Schemas.CellId.make(id);
const runtimeId = Protocol.Schemas.RuntimeId.make("rt");

/** Starts a backend over a document whose cells are named by their ids. */
const start = Effect.fnUntraced(function* (
  engine: "duckdb" | "sqlite",
  codes: Readonly<Record<string, string>>,
  path = ":memory:",
) {
  const driver = yield* (engine === "duckdb" ? DuckDb : Sqlite).open(path, true);
  const document = Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("db"),
    cells: Object.entries(codes).map(([id, code]) => ({
      id: cellId(id),
      name: id,
      code,
    })),
  });
  const events: Array<Backend.Event> = [];
  const waiting = new Set<() => void>();
  const { backend } = yield* makeRuntime(
    driver,
    {
      notebookId: document.notebookId,
      document,
      report: (event) =>
        Effect.sync(() => {
          events.push(event);
          for (const check of waiting) {
            check();
          }
        }),
    },
    new Map(),
    { pollIntervalMs: 0 },
    undefined,
  );
  yield* backend.start(runtimeId);

  /** Waits for the first event `find` answers for. */
  const awaited = <A>(find: (event: Backend.Event) => A | undefined) =>
    Effect.callback<A>((resume) => {
      const check = () => {
        for (const event of events) {
          const found = find(event);
          if (found !== undefined) {
            waiting.delete(check);
            resume(Effect.succeed(found));
            return;
          }
        }
      };
      waiting.add(check);
      check();
      return Effect.sync(() => waiting.delete(check));
    });
  let runs = 0;
  const submit = Effect.fnUntraced(function* (...ids: ReadonlyArray<string>) {
    runs += 1;
    const runId = Protocol.Schemas.RunId.make(`r${runs}`);
    yield* backend.runCells({ runId, document, cellIds: ids.map(cellId) });
    return {
      runId,
      done: awaited((event) =>
        event._tag === "RunDone" && event.runId === runId ? event.outcome : undefined,
      ),
      started: awaited((event) =>
        event._tag === "Planned" && event.runId === runId
          ? events.find(
              (other) =>
                other._tag === "Started" &&
                event.executions.some(({ id }) => id === other.executionId),
            )
          : undefined,
      ),
    };
  });
  /** Runs cells and answers the outcome with the ids of the cells it evaluated. */
  const run = Effect.fnUntraced(function* (...ids: ReadonlyArray<string>) {
    const { runId, done } = yield* submit(...ids);
    const outcome = yield* done;
    const cells = events.flatMap((event) =>
      event._tag === "Planned" && event.runId === runId
        ? event.executions.map(({ cellId }) => cellId)
        : [],
    );
    return { outcome, cells };
  });
  /** Reads a binding at the revision it was last reported with. */
  const read = Effect.fnUntraced(function* (name: string) {
    const bound = events.findLast(
      (event) => event._tag === "VariableBound" && event.name === name,
    );
    if (bound?._tag !== "VariableBound") {
      return yield* Effect.die(new Error(`Nothing bound ${name}`));
    }
    const value = yield* backend.readValue(
      name,
      { execution_id: bound.executionId, update: 0 },
      arrow,
    );
    if (value === null || !("chunks" in value)) {
      return null;
    }
    const table = Arrow.tableFromIPC([...value.chunks]);
    const first: unknown = table.getChildAt(0)?.get(0);
    return { rows: table.numRows, first: String(first) };
  });
  const unbound = () =>
    events.flatMap((event) => (event._tag === "VariableUnbound" ? [event.name] : []));

  /** Waits for a scratch run and answers its execution. */
  const finished = Effect.fnUntraced(function* (runId: Protocol.RunId) {
    const outcome = yield* awaited((event) =>
      event._tag === "RunDone" && event.runId === runId ? event.outcome : undefined,
    );
    const executionId = events.flatMap((event) =>
      event._tag === "Planned" && event.runId === runId
        ? event.executions.map(({ id }) => id)
        : [],
    )[0];
    const media = events.flatMap((event) =>
      event._tag === "OutputDisplayed" && event.executionId === executionId
        ? [event.media?.data ?? ""]
        : [],
    );
    return { outcome, media: media.join("") };
  });

  return { backend, driver, events, submit, run, read, finished, unbound };
});

const rows = (engine: "duckdb" | "sqlite", count: number, tag: string) =>
  engine === "duckdb"
    ? `SELECT '${tag}' AS tag, i FROM range(1, ${count + 1}) AS r(i)`
    : `WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < ${count}) SELECT '${tag}' AS tag, i FROM r`;
const endless =
  "WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r) SELECT count(*) FROM r";

/** A page's total and rows, in the shape a value read answers. */
const firstOf = (result: { readonly kind: string }) =>
  "rows" in result && "total" in result
    ? { rows: result.total, first: result.rows }
    : result;

describe.each(["sqlite", "duckdb"] as const)("%s session", (engine) => {
  it.live("answers the next read with its own rows after an abandoned read", () =>
    Effect.gen(function* () {
      const s = yield* start(engine, {
        temporary: "CREATE TEMP TABLE held AS SELECT 'held' AS tag",
        big: rows(engine, 400_000, "big"),
        small: "SELECT 'small' AS tag",
      });
      expect(yield* s.run("temporary", "big", "small")).toMatchObject({
        outcome: "succeeded",
      });

      for (const wait of [0, 5, 100]) {
        const reading = yield* Effect.forkChild(s.read("big"));
        yield* Effect.sleep(wait);
        yield* Fiber.interrupt(reading);

        expect(yield* s.read("small")).toEqual({ rows: 1, first: "small" });
      }
      // An abandoned read costs the session nothing.
      expect(yield* s.read("held")).toEqual({ rows: 1, first: "held" });
      expect(s.unbound()).toEqual([]);
    }).pipe(Effect.scoped),
  );

  const sizes = [1, 3, 3000, 12_000];
  const Command = Schema.Struct({
    kind: Schema.Literals(["value", "page", "catalog", "run"]),
    target: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: sizes.length - 1 }),
    ),
    /** Milliseconds until the caller goes away, or 0 for one that waits. */
    patience: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
    pause: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
  });

  it.effect.prop(
    "answers every request for itself while others are interrupted",
    {
      commands: Arbitrary.array(Arbitrary.schema(Command), {
        minLength: 6,
        maxLength: 14,
      }),
    },
    ({ commands }) =>
      Effect.promise(() =>
        Effect.runPromise(
          Effect.gen(function* () {
            const names = sizes.map((_, i) => `t${i}`);
            const s = yield* start(
              engine,
              Object.fromEntries(
                sizes.map((size, i) => [names[i], rows(engine, size, names[i])]),
              ),
            );
            yield* s.run(...names);
            for (const name of names) {
              yield* s.driver.execute(
                `CREATE TABLE c_${name} AS SELECT * FROM ${name}`,
              );
            }
            const { relations } = yield* s.driver.inspect;
            const shown = s.events.flatMap((event) =>
              event._tag === "OutputDisplayed" && event.relation ? [event] : [],
            );
            const page = { kind: "page", offset: 0, limit: 1 } as const;
            const asking = commands.map(({ kind, target, patience, pause }, i) => {
              const name = names[target];
              const size = sizes[target];
              const ask = Effect.gen(function* () {
                switch (kind) {
                  case "value":
                    expect(yield* s.read(name)).toEqual({ rows: size, first: name });
                    break;
                  case "page": {
                    const { executionId, relation } = shown[target];
                    const result = yield* s.backend.queryRelation(
                      executionId,
                      relation?.revision ?? "",
                      page,
                    );
                    expect(result && firstOf(result)).toEqual({
                      rows: size,
                      first: [[name, "1"]],
                    });
                    break;
                  }
                  case "catalog": {
                    const relation = relations.find(
                      (item) => item.name === `c_${name}`,
                    );
                    if (!relation) {
                      throw new Error(`No relation c_${name}`);
                    }
                    expect(
                      firstOf(yield* s.driver.queryCatalog(relation, page)),
                    ).toEqual({ rows: size, first: [[name, "1"]] });
                    break;
                  }
                  case "run": {
                    const runId = Protocol.Schemas.RunId.make(`code${i}`);
                    yield* s.backend.execute({
                      runId,
                      code: `SELECT 'code${i}' AS tag`,
                    });
                    if (patience > 0) {
                      yield* Effect.sleep(patience);
                      yield* s.backend.cancel(runId);
                    }
                    const { media, outcome } = yield* s.finished(runId);
                    if (outcome === "succeeded") {
                      expect(media).toContain(`>code${i}</td>`);
                    } else {
                      expect(outcome).toBe("cancelled");
                    }
                  }
                }
              });
              return { ask, kind, patience, pause };
            });

            const readers: Array<Fiber.Fiber<unknown, unknown>> = [];
            for (const { ask, kind, patience, pause } of asking) {
              if (kind === "run") {
                // The notebook hands over one run at a time.
                yield* ask;
              } else {
                readers.push(
                  yield* Effect.forkChild(
                    patience > 0
                      ? Effect.gen(function* () {
                          const reader = yield* Effect.forkChild(ask);
                          yield* Effect.sleep(patience);
                          yield* Fiber.interrupt(reader);
                        })
                      : ask,
                  ),
                );
              }
              yield* Effect.sleep(pause);
            }
            yield* Effect.forEach(readers, (reader) => Fiber.join(reader));
          }).pipe(Effect.scoped),
        ),
      ),
    { timeout: 120_000, arbitrary: { runs: 6, seed: 7, maxShrinks: 4 } },
  );
});

describe("a lost SQLite session", () => {
  const file = Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-session-"))),
      (path) => Effect.promise(() => Fs.rm(path, { recursive: true, force: true })),
    );
    const path = Path.join(directory, "notes.db");
    new DatabaseSync(path).close();
    return path;
  });
  type Session = Effect.Success<ReturnType<typeof start>>;
  const cancelEndless = Effect.fnUntraced(function* (s: Session) {
    const slow = yield* s.submit("slow");
    yield* slow.started;
    yield* Effect.sleep(50);
    yield* s.backend.cancel(slow.runId);
    expect(yield* slow.done).toBe("cancelled");
  });

  it.live.each(["memory", "file"] as const)(
    "forgets temporary tables alone, which a dependent run makes again (%s)",
    (storage) =>
      Effect.gen(function* () {
        const s = yield* start(
          "sqlite",
          {
            staging:
              "CREATE TEMP TABLE staged(x); INSERT INTO staged SELECT 7 UNION ALL SELECT 8",
            stored: "CREATE TABLE stored AS SELECT 5 AS x",
            query: "SELECT 'bound' AS tag",
            slow: endless,
            reader: "SELECT sum(x) AS total FROM staged",
            durable: "SELECT x FROM stored",
            bound: "SELECT tag FROM query",
          },
          storage === "file" ? yield* file : ":memory:",
        );
        yield* s.run("staging", "stored", "query");
        yield* cancelEndless(s);

        expect(s.unbound().toSorted()).toEqual(["staged", "staging"]);
        expect(yield* s.run("durable")).toEqual({
          outcome: "succeeded",
          cells: ["durable"],
        });
        expect(yield* s.run("bound")).toEqual({
          outcome: "succeeded",
          cells: ["bound"],
        });
        expect(yield* s.run("reader")).toEqual({
          outcome: "succeeded",
          cells: ["staging", "reader"],
        });
        expect(yield* s.read("reader")).toEqual({ rows: 1, first: "15" });
      }).pipe(Effect.scoped),
  );

  it.live("keeps the rows a statement stored in memory before it failed", () =>
    Effect.gen(function* () {
      const s = yield* start("sqlite", {
        made: "CREATE TABLE kept(x UNIQUE)",
        partial: "INSERT OR FAIL INTO kept VALUES (1), (2), (2)",
        slow: endless,
        count: "SELECT count(*) AS n FROM kept",
      });
      // The cells that read or write the table run with the one that makes it.
      expect((yield* s.run("made")).outcome).toBe("failed");
      yield* s.run("count");
      expect(yield* s.read("count")).toEqual({ rows: 1, first: "2" });
      yield* cancelEndless(s);
      yield* s.run("count");
      expect(yield* s.read("count")).toEqual({ rows: 1, first: "2" });
    }).pipe(Effect.scoped),
  );

  it.live("forgets the results an open transaction held", () =>
    Effect.gen(function* () {
      const s = yield* start("sqlite", {
        before: "CREATE TABLE before AS SELECT 1 AS x",
        opening: "BEGIN",
        during: "SELECT 'during' AS tag",
        slow: endless,
      });
      yield* s.run("before");
      yield* s.run("opening");
      yield* s.run("during");
      yield* cancelEndless(s);

      expect(s.unbound()).toEqual(["opening", "during"]);
      expect(yield* s.read("during")).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.live(
    "keeps the session when a run is cancelled while another reader holds it",
    () =>
      Effect.gen(function* () {
        const s = yield* start("sqlite", {
          staging: "CREATE TEMP TABLE staged AS SELECT 7 AS x",
          big: rows("sqlite", 400_000, "big"),
          next: "SELECT x FROM staged",
        });
        yield* s.run("staging", "big");
        const reading = yield* Effect.forkChild(s.read("big"));
        yield* Effect.sleep(20);
        const waiting = yield* s.submit("next");
        yield* Effect.sleep(20);
        yield* s.backend.cancel(waiting.runId);

        expect(yield* waiting.done).toBe("cancelled");
        expect(yield* Fiber.join(reading)).toEqual({ rows: 400_000, first: "big" });
        expect(yield* s.run("next")).toEqual({ outcome: "succeeded", cells: ["next"] });
      }).pipe(Effect.scoped),
  );

  it("unbinds the lost table for clients and keeps the results of the database file", async () => {
    const s = await setup("sqlite", { readWrite: true });
    try {
      await s.add("staging", "CREATE TEMP TABLE staged AS SELECT 7 AS x");
      await s.add("stored", "CREATE TABLE stored AS SELECT 5 AS x");
      await s.add("reader", "SELECT x FROM staged");
      await s.add("durable", "SELECT x FROM stored");
      expect(await s.run("staging", "stored")).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const before = await snapshot(s.notebook);
      expect(before.variables.map(({ name }) => name)).toContain("staged");
      await interrupted(s, endless, "cancel");

      const after = await snapshot(s.notebook);
      const names = after.variables.map(({ name }) => name);
      expect(names).toContain("stored");
      expect(names).not.toContain("staged");
      const execution = (state: typeof after, id: string) =>
        state.executions.find(({ cell_id }) => cell_id === id)?.id;

      expect(await s.run("reader", "durable")).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const last = await snapshot(s.notebook);
      expect(execution(last, "staging")).not.toBe(execution(before, "staging"));
      expect(execution(last, "stored")).toBe(execution(before, "stored"));
    } finally {
      await s.close();
    }
  });
});

it.live("keeps a DuckDB session's temporary tables through a cancellation", () =>
  Effect.gen(function* () {
    const s = yield* start("duckdb", {
      staging: "CREATE TEMP TABLE staged AS SELECT 7 AS x",
      slow: "SELECT sum(a.i * b.i) FROM range(1000000) a(i), range(1000000) b(i)",
      reader: "SELECT x FROM staged",
    });
    yield* s.run("staging");
    const slow = yield* s.submit("slow");
    yield* slow.started;
    yield* s.backend.cancel(slow.runId);
    expect(yield* slow.done).toBe("cancelled");

    expect(s.unbound()).toEqual([]);
    expect(yield* s.run("reader")).toEqual({ outcome: "succeeded", cells: ["reader"] });
  }).pipe(Effect.scoped),
);

it("reports nothing against generated selection SQL, which plain SQLite runs without a search", async () => {
  const s = await setup("sqlite");
  try {
    await s.add(
      "source",
      "SELECT 1 AS n, X'00FF' AS bytes UNION ALL SELECT 2.5, X'01' UNION ALL SELECT 'Ünit', NULL",
    );
    await s.run("source");
    const state = await snapshot(s.notebook);
    const execution = state.executions.find(({ cell_id }) => cell_id === "source");
    const generate = async (selection: Relations.ExportSelection) => {
      const media = state.outputs.find((o) => o.execution_id === execution?.id)?.media;
      const { revision } = Schema.decodeUnknownSync(
        Schema.Struct({ revision: Schema.String }),
      )(Relations.detach(media ?? null).descriptor);
      const response = await fetch(
        `${s.url}/extensions/mori.sql/notebooks/${s.handle.id}/executions/${execution?.id}/selection`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer local-sql",
            "content-type": "application/json",
          },
          body: JSON.stringify({ revision, selection }),
        },
      );
      expect(response.status).toBe(200);
      return Schema.decodeUnknownSync(
        Schema.Struct({ kind: Schema.Literal("sql"), sql: Schema.String }),
      )(await response.json()).sql;
    };

    const filtered = await generate({
      filters: [
        { column: 0, op: "gte", value: "1" },
        { column: 1, op: "eq", value: "0x00ff" },
      ],
      sort: [{ column: 0, direction: "desc" }],
    });
    using plain = new DatabaseSync(":memory:");
    expect(plain.prepare(filtered).all()).toMatchObject([{ n: 1 }]);

    await s.add("filtered", filtered);
    await s.add("searched", await generate({ search: "ÜNIT" }));
    await expect
      .poll(
        async () => (await snapshot(s.notebook)).analysis?.cells.searched?.diagnostics,
      )
      .toEqual([]);
    expect((await snapshot(s.notebook)).analysis?.cells.filtered?.diagnostics).toEqual(
      [],
    );
    expect(await s.run("filtered", "searched")).toMatchObject({
      outcome: { kind: "succeeded" },
    });
  } finally {
    await s.close();
  }
});

it.each(["sqlite", "duckdb"] as const)(
  "answers a %s value read over HTTP with its own rows after another client left",
  async (engine) => {
    const s = await setup(engine);
    try {
      await s.add("big", `big = mo.sql(f"""${rows(engine, 200_000, "big")}""")`);
      await s.add("small", `small = mo.sql(f"""SELECT 'small' AS tag""")`);
      await s.run("big", "small");
      const { variables } = await snapshot(s.notebook);
      const request = (name: string, signal?: AbortSignal) => {
        const variable = variables.find((item) => item.name === name);
        if (!variable) {
          throw new Error(`Nothing bound ${name}`);
        }
        const query = new URLSearchParams({
          name,
          execution_id: variable.revision.execution_id,
          update: String(variable.revision.update),
        });
        const path = `/extensions/mori.value/notebooks/${s.handle.id}/value`;
        return fetch(`${s.url}${path}?${query}`, {
          headers: { authorization: "Bearer local-sql", accept: arrow },
          ...(signal && { signal }),
        });
      };
      await expect(request("big", AbortSignal.timeout(40))).rejects.toThrow();
      const response = await request("small");
      expect(response.status).toBe(200);
      const table = Arrow.tableFromIPC(new Uint8Array(await response.arrayBuffer()));
      expect(table.toArray().map(String)).toEqual(['{"tag": "small"}']);
    } finally {
      await s.close();
    }
  },
);
