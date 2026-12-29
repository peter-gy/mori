import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import type * as Records from "@mori/core/Records";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import * as Coordinator from "../src/Coordinator.ts";
import { Engines } from "../src/index.ts";
import { embed } from "../src/internal/engines.ts";
import * as Spool from "../src/Spool.ts";
import { cancelled, clock, controlled, edited } from "./faults.ts";
import type { Call, Controlled } from "./faults.ts";
import { data, document, follow, latest, open, until } from "./host.ts";

const tier = document({
  threshold: "%%sql\nthreshold = 500",
  tier: '%%js\nconst tier = threshold > 400 ? "premium" : "standard";',
});

const slow = document({
  threshold: "%%sql\nthreshold = 500",
  slow: "%%js\nconst slow = await new Promise((resolve) => setTimeout(() => resolve(threshold), 4000));",
});

/** A JavaScript cell that holds its value back for `ms` milliseconds. */
const held = (name: string, value: number, ms: number) =>
  document({
    [name]: `%%js\nconst ${name} = await new Promise((resolve) => setTimeout(() => resolve(${value}), ${ms}));`,
  });

/** Opens a document on SQL and JavaScript engines whose hosts the test controls. */
async function setup(text: string) {
  const time = clock();
  const sql = controlled(Engines.sql, time);
  const js = controlled(Engines.js, time);
  const s = await open({ "doc.mori": text }, { engines: [sql.engine, js.engine] });
  const notebook = await s.notebook("doc.mori");
  const stream = follow(notebook.client);

  await until(() => stream.state.ready);
  await notebook.start();

  return { s, sql, js, notebook, stream };
}

/** Submits a run of `cell` without waiting for it, answering its id. */
async function submit(
  notebook: Awaited<ReturnType<typeof setup>>["notebook"],
  stream: Awaited<ReturnType<typeof setup>>["stream"],
  cell: string,
) {
  const etag = stream.state.cells.get(cell)?.etag ?? "";

  return data(await notebook.client.run({ cells: [{ id: cell, etag }] })).id;
}

/** The child cancellations an engine was asked for. */
const cancels = (engine: Controlled) => engine.calls.filter(cancelled);

/** Whether a call writes the execution child's projection, the step before admission. */
const projected = (engine: Controlled) => (call: Call) =>
  call.operation === "edit" && call.notebookId === engine.execution();

/** The id of the first execution an entry names, or undefined. */
const executionId = (entry: Records.Written) =>
  /"id":"(exec-[0-9a-z]{16})"/.exec(JSON.stringify(entry.data))?.[1];

/**
 * A rewrite that numbers every execution and item id a child mints in its own
 * sequence, so two children use the same ids, as two engines may.
 */
const renumbered = () => {
  const ids = new Map<string, string>();
  const own = (id: string) => {
    const found = [...ids].find(([, given]) => given === `"${id}"`);

    return found === undefined ? id : found[0].slice(1, -1);
  };
  const rewrite = (entry: Records.Written): ReadonlyArray<Records.Written> => [
    edited(entry, (text) =>
      text.replaceAll(/"(exec|item)-[0-9a-z]{16}"/g, (quoted, prefix: string) => {
        const known = ids.get(quoted);

        if (known !== undefined) {
          return known;
        }

        const count =
          [...ids.values()].filter((id) => id.startsWith(`"${prefix}-`)).length + 1;
        const id = `"${prefix}-${String(count).padStart(16, "0")}"`;

        ids.set(quoted, id);

        return id;
      }),
    ),
  ];

  return [rewrite, own] as const;
};

describe("faults in a child engine", () => {
  it("ends the composite runtime when a child runtime is replaced", async () => {
    const { s, js, notebook, stream } = await setup(tier);

    try {
      await notebook.run("threshold");

      const child = await Effect.runPromise(js.host().notebook(js.execution()));

      await Effect.runPromise(child.restart(null));
      await until(() => stream.state.runtime?.state.status === "ended");
      expect(stream.state.runtime?.state).toMatchObject({
        outcome: { kind: "failed" },
      });
      expect(JSON.stringify(stream.state.runtime?.state)).toMatch(
        /js engine's runtime/,
      );
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("fails the run and its started cell with the reason when a child runtime ends mid-run", async () => {
    const { s, js, notebook, stream } = await setup(
      document({
        threshold: "%%sql\nthreshold = 500",
        slow: "%%js\nconst slow = await new Promise((resolve) => setTimeout(() => resolve(threshold), 4000));",
        after: "%%js\nconst after = slow + 1;",
      }),
    );

    try {
      const run = await submit(notebook, stream, "threshold");

      await until(
        () => latest(stream.state, "slow").execution?.state.status === "running",
      );

      const child = await Effect.runPromise(js.host().notebook(js.execution()));

      await Effect.runPromise(child.restart(null));
      await until(() => stream.state.runs.get(run)?.state.status === "completed");

      const reason = "The js engine's runtime ended";

      expect(stream.state.runtime?.state).toMatchObject({
        outcome: { kind: "failed", message: reason },
      });
      expect(stream.state.runs.get(run)?.state).toMatchObject({
        outcome: { kind: "failed", message: reason },
      });
      expect(latest(stream.state, "threshold").outcome).toEqual({ kind: "succeeded" });
      expect(latest(stream.state, "slow").outcome).toMatchObject({
        kind: "failed",
        error: { kind: "indeterminate", message: reason },
      });
      expect(latest(stream.state, "after").outcome).toEqual({ kind: "cancelled" });
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("keeps a run running while a child works, and cancels it on request", async () => {
    const { s, js, notebook, stream } = await setup(slow);

    try {
      const run = await submit(notebook, stream, "threshold");

      await until(
        () => latest(stream.state, "slow").execution?.state.status === "running",
      );
      await NodeTimers.setTimeout(300);
      expect(stream.state.runs.get(run)?.state.status).toBe("running");

      data(await notebook.client.cancel({ runId: run }));
      await until(() => stream.state.runs.get(run)?.state.status === "completed");
      expect(stream.state.runs.get(run)?.state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
      expect(latest(stream.state, "slow").outcome).toEqual({ kind: "cancelled" });
      expect(cancels(js)).toHaveLength(1);
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("interrupts the busy engine and arms nothing on an idle one", async () => {
    const { s, js, sql, notebook, stream } = await setup(slow);

    try {
      const run = await submit(notebook, stream, "threshold");

      await until(
        () => latest(stream.state, "slow").execution?.state.status === "running",
      );
      data(await notebook.client.interrupt());
      await until(() => stream.state.runs.get(run)?.state.status === "completed");
      expect(latest(stream.state, "slow").outcome).toEqual({ kind: "cancelled" });
      expect(cancels(js)).toHaveLength(1);
      expect(cancels(sql)).toHaveLength(0);

      data(await notebook.client.interrupt());
      await NodeTimers.setTimeout(200);
      expect(cancels(js)).toHaveLength(1);
      expect(
        [...js.calls, ...sql.calls].some((call) => call.operation === "interrupt"),
      ).toBe(false);

      const next = await notebook.run("threshold");

      expect(next.state).toMatchObject({ status: "completed" });
      await until(() => latest(stream.state, "threshold").outcome !== undefined);
      expect(latest(stream.state, "threshold").outcome).toEqual({ kind: "succeeded" });
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("cancels a run while a transfer is between segments, starting no later segment", async () => {
    const { s, js, notebook, stream } = await setup(tier);

    try {
      const release = Promise.withResolvers<void>();

      // The JavaScript segment writes its generation first, so the run is cancelled
      // after the SQL segment ended and before any JavaScript work is admitted.
      js.inject({
        operation: "edit",
        kind: "hold",
        until: release.promise,
        when: projected(js),
      });

      const run = await submit(notebook, stream, "threshold");

      await until(() =>
        js.calls.some((call) => projected(js)(call) && call.reached === null),
      );
      data(await notebook.client.cancel({ runId: run }));
      release.resolve();
      await until(() => stream.state.runs.get(run)?.state.status === "completed");

      expect(stream.state.runs.get(run)?.state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
      expect(latest(stream.state, "threshold").outcome).toEqual({ kind: "succeeded" });
      expect(latest(stream.state, "tier").execution?.state).toMatchObject({
        status: "completed",
        started_at: null,
        outcome: { kind: "cancelled" },
      });
      expect(js.calls.filter((call) => call.operation === "run")).toEqual([]);
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("names the public cause a child first gives on a running record", async () => {
    const { s, js, notebook, stream } = await setup(
      document({
        first: "%%js\nconst first = 1;",
        second: "%%js\nconst second = first + 1;",
      }),
    );

    try {
      let first = "";

      // The child reports the second evaluation as caused by the first only once it
      // starts running.
      js.rewrite((entry) => {
        const id = executionId(entry);

        if (entry.event !== "execution" || id === undefined) {
          return [entry];
        }

        first ||= id;

        return id === first || JSON.stringify(entry.data).includes('"status":"queued"')
          ? [entry]
          : [
              edited(entry, (text) =>
                text.replace('"caused_by_id":null', `"caused_by_id":"${first}"`),
              ),
            ];
      });

      const run = await notebook.run("first", "second");

      await until(() => stream.state.runs.get(run.id)?.state.status === "completed");
      expect(latest(stream.state, "second").execution?.caused_by_id).toBe(
        latest(stream.state, "first").execution?.id,
      );
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("starts fresh child runtimes after the composite runtime restarts", async () => {
    const { s, notebook, stream } = await setup(tier);

    try {
      expect((await notebook.run("threshold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });

      const restarted = data(await notebook.client.restart());

      await until(
        () =>
          stream.state.runtime?.id === restarted.id &&
          stream.state.runtime.state.status === "ready",
      );
      expect((await notebook.run("threshold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "tier").outcome !== undefined);
      expect(latest(stream.state, "threshold").outcome).toEqual({ kind: "succeeded" });
      expect(latest(stream.state, "tier").outcome).toEqual({ kind: "succeeded" });
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("interrupts each run it is asked to, with a cancellation of that run's child run", async () => {
    const { s, js, notebook, stream } = await setup(held("hold", 7, 2200));

    try {
      for (let round = 0; round < 2; round++) {
        const run: string = await submit(notebook, stream, "hold");

        await until(() => {
          const execution = latest(stream.state, "hold").execution;

          return execution?.run_id === run && execution.state.status === "running";
        });

        const asked = Date.now();

        data(await notebook.client.interrupt());
        await until(() => stream.state.runs.get(run)?.state.status === "completed");
        expect(Date.now() - asked).toBeLessThan(1500);
        expect(latest(stream.state, "hold").outcome).toEqual({ kind: "cancelled" });
      }

      const targets = cancels(js).map((call) => JSON.stringify(call.body));

      expect(targets).toHaveLength(2);
      expect(new Set(targets).size).toBe(2);
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("keeps the records of two engines apart when their children mint the same ids", async () => {
    const { s, sql, js, notebook, stream } = await setup(tier);

    try {
      sql.rewrite(...renumbered());
      js.rewrite(...renumbered());

      expect((await notebook.run("threshold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "tier").outcome !== undefined);

      const producer = latest(stream.state, "threshold");
      const consumer = latest(stream.state, "tier");

      expect(producer.outcome).toEqual({ kind: "succeeded" });
      expect(producer.variables.map((item) => item.preview)).toEqual(["500"]);
      expect(consumer.outcome).toEqual({ kind: "succeeded" });
      expect(consumer.variables.map((item) => item.preview)).toEqual(["'premium'"]);
      expect(consumer.dependsOn).toEqual({
        threshold: { execution_id: producer.execution?.id, update: 0 },
      });
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("names the public cause of an evaluation a child adds on its own", async () => {
    const { s, js, notebook, stream } = await setup(tier);

    try {
      const seen: Array<string> = [];
      const unsubscribe = notebook.client
        .events({ kinds: ["execution"] })
        .subscribe((event) => {
          if (event.event === "execution" && event.data.execution.cell_id === "tier") {
            seen.push(event.data.execution.id);
          }
        });
      let again = false;

      // The child evaluates tier a second time in the same run, caused by the first.
      js.rewrite((entry) => {
        const text = JSON.stringify(entry.data);
        const id = executionId(entry);

        if (
          again ||
          entry.event !== "execution" ||
          id === undefined ||
          !text.includes('"cell_id":"c-') ||
          !text.includes('"status":"completed"')
        ) {
          return [entry];
        }

        again = true;

        return [
          entry,
          edited(entry, (json) =>
            json
              .replace(id, `exec-${"9".repeat(16)}`)
              .replace('"caused_by_id":null', `"caused_by_id":"${id}"`),
          ),
        ];
      });

      await notebook.run("threshold");
      await until(
        () => seen.length >= 2 && latest(stream.state, "tier").outcome !== undefined,
      );
      unsubscribe();

      const second = latest(stream.state, "tier").execution;

      expect(new Set(seen).size).toBe(2);
      expect(second?.id).toBe(seen.at(-1));
      expect(second?.caused_by_id).toBe(seen[0]);
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("names the public cause a child gives an evaluation the composite planned", async () => {
    const { s, js, notebook, stream } = await setup(
      document({
        first: "%%js\nconst first = 1;",
        second: "%%js\nconst second = first + 1;",
      }),
    );

    try {
      let first = "";

      // The child reports the second evaluation as caused by the first.
      js.rewrite((entry) => {
        const id = executionId(entry);

        if (entry.event !== "execution" || id === undefined) {
          return [entry];
        }

        first ||= id;

        return id === first
          ? [entry]
          : [
              edited(entry, (text) =>
                text.replace('"caused_by_id":null', `"caused_by_id":"${first}"`),
              ),
            ];
      });

      const run = await notebook.run("first", "second");

      await until(() => stream.state.runs.get(run.id)?.state.status === "completed");
      expect(latest(stream.state, "second").execution?.caused_by_id).toBe(
        latest(stream.state, "first").execution?.id,
      );
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);
});

describe("a child record the composite cannot apply", () => {
  it("ends the runtime and the run that waits for the record", async () => {
    const reports: Array<Backend.Event> = [];
    let broken = false;
    const notebookId = Protocol.Schemas.NotebookId.make("n1");
    const cellId = Protocol.Schemas.CellId.make("one");
    const document = Document.make({
      notebookId,
      cells: [{ id: cellId, code: "%%js\nconst one = 1;" }],
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.promise(() =>
            NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-record-")),
          ),
          (path) =>
            Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
        );
        const spool = yield* Spool.make({ directory: NodePath.join(root, "spool") });
        const engine = yield* embed(Engines.js);

        if (engine === undefined || "hint" in engine) {
          throw new Error("JavaScript has no implementation");
        }
        const connection = yield* engine.launch({
          root,
          directory: NodePath.join(root, "js"),
          spool: spool.engine,
          files: spool.files,
        });
        const backend = yield* Coordinator.make({
          languages: new Map([["js", "javascript"]]),
          engines: [{ engine, connection }],
          spool,
          instance: "host-test",
          onCellChange: "autorun",
        })({
          notebookId,
          document,
          report: (event) =>
            Effect.suspend(() => {
              if (event._tag === "Completed" && !broken) {
                broken = true;

                return Effect.die(new Error("The record is broken"));
              }
              reports.push(event);

              return Effect.void;
            }),
        });

        yield* backend.start(Ids.runtime(), yield* backend.prepare(undefined));
        yield* backend.runCells({ runId: Ids.run(), document, cellIds: [cellId] });
        yield* Effect.promise(() =>
          until(() => reports.some((event) => event._tag === "Exited")),
        );
      }).pipe(Effect.scoped),
    );

    expect(reports.filter((event) => event._tag === "RunDone")).toMatchObject([
      { outcome: "failed", message: expect.stringMatching(/js engine.*broken/) },
    ]);
  });
});

/** Whether the runtime of an engine's execution child has ended. */
async function ended(engine: Controlled) {
  const child = await Effect.runPromise(engine.host().notebook(engine.execution()));

  return (await Effect.runPromise(child.runtime))?.state.status === "ended";
}

describe("a stop while a runtime prepares", () => {
  it("stops the child runtimes the preparation started, and publishes no runtime", async () => {
    const time = clock();
    const sql = controlled(Engines.sql, time);
    const js = controlled(Engines.js, time);
    const { promise: held, resolve: answer } = Promise.withResolvers<void>();

    js.inject({ operation: "start", kind: "answer", until: held });

    const s = await open({ "doc.mori": tier }, { engines: [sql.engine, js.engine] });

    try {
      const notebook = await s.notebook("doc.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);

      const starting = notebook.client.start();

      await until(() => js.calls.some((call) => call.operation === "start"));

      const stopped = await notebook.client.stop();

      answer();

      const refused = await starting;

      expect(stopped.ok ? null : stopped.problem).toMatchObject({
        type: "urn:marimo:problem:no-runtime",
      });
      expect(refused.ok ? null : refused.problem).toMatchObject({
        type: "urn:marimo:problem:conflict",
        detail: "A stop cancelled the runtime's preparation",
      });
      await until(async () => (await ended(sql)) && (await ended(js)));
      expect(stream.state.runtime).toBeNull();

      await notebook.start();
      expect((await notebook.run("threshold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    } finally {
      await s.close();
    }
  }, 60_000);

  it.each(["start", "restart"] as const)(
    "answers a stop and a deletion while an engine never finishes its %s",
    async (stuck) => {
      const time = clock();
      const js = controlled(Engines.js, time);
      const s = await open(
        { "doc.mori": tier },
        { engines: [controlled(Engines.sql, time).engine, js.engine] },
      );
      const never = new Promise<void>(() => {});
      const starts = () => js.calls.filter((call) => call.operation === "start").length;

      try {
        const notebook = await s.notebook("doc.mori");

        if (stuck === "restart") {
          await notebook.start();
        }
        const before = starts();

        js.inject({ operation: "start", kind: "hold", until: never });
        const starting =
          stuck === "restart" ? notebook.client.restart() : notebook.client.start();

        await until(() => starts() > before);
        const stopped = await notebook.client.stop();

        expect(stopped.ok ? stopped.data.state.status : stopped.problem.type).toBe(
          stuck === "restart" ? "ended" : "urn:marimo:problem:no-runtime",
        );
        await starting;
        await notebook.start();
        expect((await notebook.run("threshold")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });

        js.inject({ operation: "start", kind: "hold", until: never });
        const running = starts();

        data(await notebook.client.restart());
        await until(() => starts() > running);
        data(await notebook.client.stop());
        data(await notebook.client.delete());
      } finally {
        await s.close();
      }
    },
    60_000,
  );
});

/** A ready document whose `late` cell is the first to need the JavaScript engine. */
async function waiting() {
  const { s, js, notebook, stream } = await setup(
    document({ threshold: "%%sql\nthreshold = 500" }),
  );
  const { document: edited } = data(
    await notebook.client.edit([
      {
        kind: "create_cell",
        cell: { id: "late", code: "%%js\nconst late = 1;", name: "late" },
      },
    ]),
  );

  await until(() => stream.state.analysis?.document_etag === edited.etag);
  js.inject({ operation: "start", kind: "hold", until: new Promise(() => {}) });

  const run = await submit(notebook, stream, "late");

  await until(() => js.calls.some((call) => call.operation === "start"));

  return { s, js, notebook, stream, run };
}

describe("an engine that never finishes starting inside a run", () => {
  it("lets a cancellation end the run, and the next run starts the engine again", async () => {
    const { s, notebook, stream, run } = await waiting();

    try {
      data(await notebook.client.cancel({ runId: run }));
      await until(() => stream.state.runs.get(run)?.state.status === "completed", 5000);
      expect(stream.state.runs.get(run)?.state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
      expect((await notebook.run("late")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(stream.state.runtime?.state.status).toBe("ready");
    } finally {
      await s.close();
    }
  }, 60_000);

  it("holds up neither a stop nor the deletion after it", async () => {
    const { s, notebook, stream } = await waiting();

    try {
      data(await notebook.client.stop());
      await until(() => stream.state.runtime?.state.status === "ended", 5000);
      data(await notebook.client.delete());
    } finally {
      await s.close();
    }
  }, 60_000);

  it("holds up no removal of the document", async () => {
    const { s, notebook } = await waiting();

    try {
      const removed = Effect.runPromise(s.host.removeNotebook(notebook.id)).then(
        () => true,
      );

      expect(await Promise.race([removed, NodeTimers.setTimeout(5000, false)])).toBe(
        true,
      );
    } finally {
      await s.close();
    }
  }, 60_000);
});
