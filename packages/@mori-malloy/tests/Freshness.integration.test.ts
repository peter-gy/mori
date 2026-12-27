/** What a Malloy notebook answers while its cells, files, and clients change. */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { DuckDBConnection } from "@duckdb/node-api";
import { expect, it, vi } from "@effect/vitest";
import type * as Backend from "@mori/core/Backend";
import * as Cells from "@mori/core/Cells";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as Served from "@mori/core/testing/Served";
import * as ValueContract from "@mori/core/testing/ValueContract";
import { Effect, Fiber } from "effect";
import { implementation, spec } from "../src/host.ts";
import { engine } from "../src/index.ts";

const numbers = (value: number) =>
  `source: numbers is duckdb.sql("SELECT ${value} AS n")`;
const notebookFile = (cells: Readonly<Record<string, string>>): string =>
  Object.entries(cells)
    .map(([name, code]) => ">>>malloy // @cell " + name + "\n" + code + "\n")
    .join("");

/** Serves one notebook and reads the first value of a name it bound. */
const serve = async (
  cells: Readonly<Record<string, string>>,
  files: Readonly<Record<string, string>> = {},
) => {
  const s = await Served.open(implementation, {
    ...files,
    "a.malloynb": notebookFile(cells),
  });
  const notebook = await s.notebook("a.malloynb");
  await notebook.start();
  const first = async (name: string) => {
    const variable = (await notebook.state()).variables.find(
      (item) => item.name === name,
    );
    if (variable === undefined) {
      throw new Error("Nothing bound " + name);
    }
    const reply = await ValueContract.read(s.url, s.token, notebook.id, variable);
    return Number((await ValueContract.table(reply)).getChildAt(0)?.get(0));
  };
  return { s, notebook, first };
};

it("reads the value a cell bound after the cell was edited", async () => {
  const { s, notebook, first } = await serve({ numbers: numbers(1) });
  try {
    await notebook.run("numbers");
    expect(await first("numbers")).toBe(1);
    await notebook.replace("numbers", numbers(2));

    expect(await first("numbers")).toBe(1);
    await notebook.run("numbers");
    expect(await first("numbers")).toBe(2);
  } finally {
    await s.close();
  }
});

it("reads the value an import bound after its file was saved again", async () => {
  const { s, notebook, first } = await serve(
    { model: 'import "numbers.malloy"', kept: "source: kept is numbers extend {}" },
    { "numbers.malloy": numbers(1) + "\n" },
  );
  try {
    await notebook.run("model", "kept");
    await NodeFs.writeFile(NodePath.join(s.root, "numbers.malloy"), numbers(2) + "\n");

    expect(await first("kept")).toBe(1);
    await notebook.run("model");
    expect(await first("kept")).toBe(2);
  } finally {
    await s.close();
  }
});

it("runs scratch code on the model the last runs built", async () => {
  const { s, notebook } = await serve({ numbers: numbers(1) });
  try {
    await notebook.run("numbers");
    await notebook.replace("numbers", "source: renamed is duckdb.sql('SELECT 2 AS n')");
    const run = await notebook.execute("run: numbers -> { select: n }");

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
  } finally {
    await s.close();
  }
});

it("runs scratch code without the names that left, though a reader was evaluated on one", async () => {
  const { s, notebook } = await serve({
    params: "##! experimental.givens\ngiven: k :: number is 3",
    numbers: numbers(1),
    kept: "query: kept is numbers -> { select: n }",
  });
  const scratch = async (code: string) => {
    const { id } = await notebook.execute(code);
    const { executions } = await notebook.state();
    const state = executions.find((item) => item.run_id === id)?.state;

    return state?.status === "completed" && state.outcome.kind === "failed"
      ? state.outcome.error.message
      : state?.status === "completed" && state.outcome.kind;
  };
  const leave = async (id: string, name: string) => {
    Served.data(
      await notebook.client.edit([{ kind: "delete_cell", id, base_etag: "*" }]),
    );
    await Served.until(async () =>
      (await notebook.state()).variables.every((variable) => variable.name !== name),
    );
  };

  try {
    await notebook.run("params", "numbers", "kept");
    expect(await scratch("run: numbers -> { select: n, z is $k }")).toBe("succeeded");
    await leave("params", "k");
    expect(await scratch("run: numbers -> { select: n, z is $k }")).toContain("'k'");
    await leave("numbers", "numbers");
    expect(await scratch("run: numbers -> { select: n }")).toBe(
      "Reference to undefined object 'numbers'",
    );
    expect(await scratch("run: kept")).toBe("succeeded");
  } finally {
    await s.close();
  }
});

const documentOf = (cells: Readonly<Record<string, string>>) =>
  Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n"),
    cells: Object.entries(cells).map(([id, code]) => ({
      id: Protocol.Schemas.CellId.make(id),
      code,
    })),
  });

/** Starts the backend of one document over the files of a fresh directory. */
const backendOf = Effect.fnUntraced(function* (
  document: Document.State,
  files: Readonly<Record<string, string>> = {},
) {
  const root = yield* Effect.acquireRelease(
    Effect.promise(async () =>
      NodeFs.realpath(await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "malloy-"))),
    ),
    (path) => Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
  );
  yield* Effect.promise(() =>
    Promise.all(
      Object.entries(files).map(([name, text]) =>
        NodeFs.writeFile(NodePath.join(root, name), text),
      ),
    ),
  );
  const events: Array<Backend.Event> = [];
  const backend = yield* Cells.backend(engine, spec, {
    onCellChange: "autorun",
    place: { root, path: () => "a.malloynb", workspace: null },
  })({
    notebookId: document.notebookId,
    document,
    report: (event) => Effect.sync(() => events.push(event)),
  });
  yield* backend.start(Protocol.Schemas.RuntimeId.make("rt"), undefined);
  while (!events.some((event) => event._tag === "Running")) {
    yield* Effect.sleep(5);
  }
  let runs = 0;

  return {
    root,
    backend,
    /** Submits a cell and answers its run. */
    submit: Effect.fnUntraced(function* (id: string) {
      const runId = Protocol.Schemas.RunId.make(`r${++runs}`);
      yield* backend.runCells({
        runId,
        document,
        cellIds: [Protocol.Schemas.CellId.make(id)],
      });
      return runId;
    }),
    outcome: (runId: string) =>
      events.flatMap((event) =>
        event._tag === "RunDone" && event.runId === runId ? [event.outcome] : [],
      )[0],
    /** The table the last output shows. */
    shown: () => {
      const event = events.findLast((item) => item._tag === "OutputDisplayed");
      if (event?._tag !== "OutputDisplayed" || event.relation === undefined) {
        throw new Error("No run showed a table");
      }
      return { executionId: event.executionId, revision: event.relation.revision };
    },
  };
});
/** Reads what is written to a FIFO until `writing` ended, so no writer waits for good. */
const drained = async (path: string, writing: Promise<unknown>) => {
  const reader = await NodeFs.open(
    path,
    NodeFs.constants.O_RDONLY | NodeFs.constants.O_NONBLOCK,
  );
  const ended = writing.then(() => true);
  const buffer = Buffer.alloc(65_536);
  try {
    while (!(await Promise.race([ended, NodeTimers.setTimeout(2, false)]))) {
      await reader.read(buffer).catch(() => undefined);
    }
  } finally {
    await reader.close();
  }
};
const turn = Effect.promise(() => NodeTimers.setImmediate());

it.live("keeps a run's imports while an edit is analyzed", () =>
  Effect.gen(function* () {
    const s = yield* backendOf(
      documentOf({
        model: 'import "fast.malloy"\nimport "slow.malloy"',
        reader: "run: numbers -> { select: n }",
      }),
      { "fast.malloy": numbers(1) + "\n" },
    );
    // Reading a FIFO waits for its writer, so the edit arrives between the two files.
    const slow = NodePath.join(s.root, "slow.malloy");
    NodeChild.execFileSync("mkfifo", [slow]);
    const runId = yield* s.submit("reader");
    yield* Effect.sleep(100);
    const edited = documentOf({ note: numbers(2) });
    yield* (
      s.backend.analyze?.({ ...edited, version: edited.version + 1 }) ?? Effect.void
    );
    const writing = (async () => {
      while (s.outcome(runId) === undefined) {
        await NodeFs.writeFile(slow, numbers(3).replace("numbers", "others") + "\n");
        await NodeTimers.setTimeout(5);
      }
    })();
    while (s.outcome(runId) === undefined) {
      yield* Effect.sleep(5);
    }
    yield* Effect.promise(() => drained(slow, writing));

    expect(s.outcome(runId)).toBe("succeeded");
  }).pipe(Effect.scoped),
);

const big = documentOf({
  big: 'run: duckdb.sql("SELECT i AS n, md5(i::VARCHAR) AS m FROM range(200000) r(i)") -> { select: * }',
});

it.live("answers a page of a table whose run is forgotten meanwhile, or none", () =>
  Effect.gen(function* () {
    const s = yield* backendOf(big);

    for (let i = 0; i < 10; i++) {
      const runId = yield* s.submit("big");
      while (s.outcome(runId) === undefined) {
        yield* turn;
      }
      const { executionId, revision } = s.shown();
      const query = { kind: "page", offset: 0, limit: 1 } as const;
      const reading = yield* Effect.forkChild(
        s.backend.queryRelation?.(executionId, revision, query) ?? Effect.void,
      );
      yield* Effect.yieldNow;
      yield* s.backend.forget(runId);

      expect(yield* Fiber.join(reading)).toMatchObject({ total: 200_000 });
      expect(
        yield* s.backend.queryRelation?.(executionId, revision, query) ?? Effect.void,
      ).toBeNull();
    }
  }).pipe(Effect.scoped),
);

it.live("returns from a cancelled export once DuckDB let go of its file", () =>
  Effect.gen(function* () {
    const s = yield* backendOf(big);
    const runId = yield* s.submit("big");
    while (s.outcome(runId) === undefined) {
      yield* turn;
    }
    const { executionId, revision } = s.shown();
    // Opening a FIFO waits for its reader, so the export is still writing.
    const destination = NodePath.join(s.root, "export.parquet");
    NodeChild.execFileSync("mkfifo", [destination]);
    const writing = yield* Effect.forkChild(
      s.backend.exportRelation?.(executionId, revision, "parquet", {}, destination) ??
        Effect.void,
    );
    yield* Effect.sleep(100);
    let returned = false;
    const cancelling = yield* Effect.forkChild(
      Effect.tap(Fiber.interrupt(writing), () =>
        Effect.sync(() => {
          returned = true;
        }),
      ),
    );
    yield* Effect.sleep(100);
    const early = returned;
    yield* Effect.promise(() =>
      drained(destination, Effect.runPromise(Fiber.join(cancelling))),
    );

    expect(early).toBe(false);
  }).pipe(Effect.scoped),
);

it("reports an import that is no address in its own cell", async () => {
  const { s, notebook } = await serve({
    broken: 'import "http://["',
    fine: 'run: duckdb.sql("SELECT 1 AS n") -> { select: n }',
  });
  try {
    await notebook.run("fine");
    const state = await notebook.state();

    expect(Served.result(state, "fine").outcome).toEqual({ kind: "succeeded" });
    expect(state.analysis?.cells["broken"]?.diagnostics).toMatchObject([
      { kind: "import-not-found" },
    ]);
  } finally {
    await s.close();
  }
});

it("stops a query whose run was cancelled as DuckDB prepared it", async () => {
  const endless =
    "SELECT sum(a.i * b.i) AS n FROM range(1000000) a(i), range(1000000) b(i)";
  const { s, notebook } = await serve({
    slow: `run: duckdb.sql("${endless}") -> { select: n }`,
  });
  const prepare = DuckDBConnection.prototype.prepare;
  const submitted = Promise.withResolvers<string>();
  const spy = vi
    .spyOn(DuckDBConnection.prototype, "prepare")
    .mockImplementation(async function (this: DuckDBConnection, sql) {
      const prepared = await prepare.call(this, sql);
      if (sql.includes("sum(a.i") && !sql.startsWith("DESCRIBE")) {
        Served.data(await notebook.client.cancel({ runId: await submitted.promise }));
      }
      return prepared;
    });
  try {
    const { id } = Served.data(await notebook.client.run({ cells: [{ id: "slow" }] }));
    const started = performance.now();
    submitted.resolve(id);
    const run = await notebook.finish(id);

    expect(run.state).toMatchObject({ outcome: { kind: "cancelled" } });
    expect(performance.now() - started).toBeLessThan(5000);
  } finally {
    spy.mockRestore();
    await s.close();
  }
}, 20_000);

it.live("closes a document at once while a run reads a file it imports", () =>
  Effect.gen(function* () {
    const s = yield* backendOf(
      documentOf({ model: 'import { numbers } from "slow.malloy"' }),
    );
    // Reading a FIFO waits for its writer, which comes only after the document closed.
    const slow = NodePath.join(s.root, "slow.malloy");

    NodeChild.execFileSync("mkfifo", [slow]);
    const runId = yield* s.submit("model");
    yield* Effect.sleep(200);
    yield* s.backend.stop(Protocol.Schemas.RuntimeId.make("rt"));
    yield* Effect.sleep(500);
    const outcome = s.outcome(runId);
    yield* Effect.promise(async () => {
      const writer = await NodeFs.open(slow, "r+");

      await writer.write(numbers(1) + "\n");
      await NodeTimers.setTimeout(50);
      await writer.close();
    });

    expect(outcome).toBe("cancelled");
  }).pipe(Effect.scoped),
);
