import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import type { NotebookClient } from "@marimo-team/client";
import * as Protocol from "@mori/core/Protocol";
import type * as StreamLog from "@mori/core/StreamLog";
import { Effect, Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { admissions, clock, controlled } from "./faults.ts";
import type { Call, Controlled } from "./faults.ts";
import { data, document, follow, latest, open, until } from "./host.ts";

/** How many of the next deletions of JavaScript engine files the disk refuses as busy. */
const disk = vi.hoisted(() => ({ busy: 0 }));

// The fault ledger outlives a case, so every case starts and ends with it clear.
beforeEach(() => {
  disk.busy = 0;
});
afterEach(() => {
  disk.busy = 0;
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();

  return {
    ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (
        disk.busy > 0 &&
        String(args[0]).includes(NodePath.join("engines", "js") + NodePath.sep)
      ) {
        disk.busy -= 1;
        throw Object.assign(new Error("EBUSY: resource busy or locked"), {
          code: "EBUSY",
        });
      }

      return actual.unlink(...args);
    },
  };
});

/** A JavaScript cell that holds its value back for `ms` milliseconds. */
const held = (name: string, value: number, ms: number) =>
  document({
    [name]: `%%js\nconst ${name} = await new Promise((resolve) => setTimeout(() => resolve(${value}), ${ms}));`,
  });

/** A promise the test settles. */
function latch() {
  const { promise, resolve } = Promise.withResolvers<void>();

  return { until: promise, open: () => resolve() };
}

const decodeRun = Schema.decodeUnknownSync(Protocol.Schemas.Run);

/** What a notebook stream published about runs, kept after a run leaves the stream. */
function journal(notebook: NotebookClient) {
  const starts = new Set<string>();
  const completed = new Map<string, Protocol.Run["state"]>();
  const events = notebook.events({ kinds: ["run", "execution"] });

  events.subscribe((event) => {
    if (event.event === "run" && event.data.run.state.status === "completed") {
      completed.set(event.data.run.id, decodeRun(event.data.run).state);
    }

    if (
      event.event === "run" &&
      event.data.run.state.status !== "queued" &&
      event.data.run.state.started_at !== null
    ) {
      starts.add(event.data.run.id);
    }

    if (
      event.event === "execution" &&
      event.data.execution.state.status !== "queued" &&
      event.data.execution.state.started_at !== null
    ) {
      starts.add(event.data.execution.run_id ?? "");
    }
  });

  return {
    /** Whether the run or one of its executions ever showed a start. */
    started: (runId: string) => starts.has(runId),
    /** The state a run completed with, once it has. */
    completed: (runId: string) => completed.get(runId),
    close: () => events.close(),
  };
}

/** Opens a document on SQL and JavaScript engines whose hosts the test controls. */
async function setup(text: string) {
  const time = clock();
  const sql = controlled(Engines.sql(), time);
  const js = controlled(Engines.js(), time);
  const s = await open({ "doc.mori": text }, { engines: [sql.engine, js.engine] });
  const notebook = await s.notebook("doc.mori");
  const stream = follow(notebook.client);
  const seen = journal(notebook.client);

  await until(() => stream.state.ready);
  await notebook.start();

  const close = async () => {
    seen.close();
    stream.close();
    await s.close();
  };

  return { sql, js, notebook, stream, seen, close, root: s.root, tick: time.tick };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/**
 * Adds cells after the runtime started, so a run opens and starts their engine's
 * child itself, and waits until the composite analyzed them.
 */
async function added(s: Setup, cells: Readonly<Record<string, string>>) {
  const edited = data(
    await s.notebook.client.edit(
      Object.entries(cells).map(([id, code]) => ({
        kind: "create_cell" as const,
        cell: { id, code, name: id },
      })),
    ),
  );

  await until(() => s.stream.state.analysis?.document_etag === edited.document.etag);
}

/** A document with only a Markdown note, which starts no engine's child. */
const note = document({ note: "%%md\nA note" });

/** Submits a run of `cell` without waiting for it, answering its id. */
async function submit({ notebook, stream }: Setup, cell: string) {
  const etag = stream.state.cells.get(cell)?.etag ?? "";

  return data(await notebook.client.run({ cells: [{ id: cell, etag }] })).id;
}

/** Whether a call writes the execution child's projection, the step before admission. */
const projected = (engine: Controlled) => (call: Call) =>
  call.operation === "edit" && call.notebookId === engine.execution();

/** The child runs an engine admitted, with the child notebook each is in. */
const admitted = (engine: Controlled) =>
  admissions(engine.calls).flatMap((call) =>
    call.outcome === "succeeded" && call.notebookId !== null
      ? [{ notebookId: call.notebookId, run: decodeRun(call.answer) }]
      : [],
  );

/** A child run as its host holds it now, or undefined once it is gone. */
const childRun = (engine: Controlled, notebookId: string, runId: string) =>
  Effect.runPromise(
    Effect.flatMap(engine.host().notebook(notebookId), (child) =>
      child.run(runId),
    ).pipe(Effect.orElseSucceed(() => undefined)),
  );

/** Whether every child run the engine admitted has completed or is gone. */
async function ended(engine: Controlled) {
  for (const { notebookId, run } of admitted(engine)) {
    const found = await childRun(engine, notebookId, run.id);

    if (found !== undefined && found.state.status !== "completed") {
      return false;
    }
  }

  return true;
}

/** Waits for a public run to complete, answering its state. */
async function completion({ seen }: Setup, runId: string) {
  await until(() => seen.completed(runId) !== undefined);

  return seen.completed(runId);
}

/** Holds the execution child's records from now on, for a test that delays them. */
const hold = (engine: Controlled) =>
  engine.hold((entry: StreamLog.Entry) => entry.notebookId === engine.execution());

const decodeNotebook = Schema.decodeUnknownSync(Protocol.Schemas.Notebook);

/** The notebooks the JavaScript engine created, in the order it created them. */
const created = (engine: Controlled) =>
  engine.calls.flatMap((call) =>
    call.operation === "create" && call.outcome === "succeeded"
      ? [decodeNotebook(call.answer)]
      : [],
  );

/** The projection files the JavaScript engine holds on disk under the composite's state. */
async function projectionFiles(root: string) {
  const found: Array<string> = [];
  const walk = async (directory: string) => {
    for (const entry of await NodeFs.readdir(directory, { withFileTypes: true })) {
      const path = NodePath.join(directory, entry.name);

      if (entry.isDirectory()) {
        await walk(path);
      } else if (path.includes(NodePath.join("engines", "js"))) {
        found.push(entry.name);
      }
    }
  };

  await walk(NodePath.join(root, ".state"));

  return found;
}

type Gate = "write" | "admit" | "answer" | "started";

/**
 * Runs the `hold` cell, holds the run at `gate`, and acts on it there: while its
 * projection is written, before the child admits it, after the child admitted it and
 * before the coordinator has the answer, or once its execution is running.
 */
async function at<A>(setup: Setup, gate: Gate, act: (runId: string) => Promise<A>) {
  const { js, stream } = setup;
  const release = latch();

  if (gate === "write") {
    js.inject({
      operation: "edit",
      kind: "hold",
      until: release.until,
      when: projected(js),
    });
  } else if (gate === "admit" || gate === "answer") {
    js.inject({
      operation: "run",
      kind: gate === "admit" ? "hold" : "answer",
      until: release.until,
    });
  }

  const run = await submit(setup, "hold");

  switch (gate) {
    case "write":
      await until(() =>
        js.calls.some((call) => projected(js)(call) && call.reached === null),
      );
      break;
    case "admit":
      await until(() => js.calls.some((call) => call.operation === "run"));
      break;
    case "answer":
      await until(() =>
        js.calls.some((call) => call.operation === "run" && call.outcome !== null),
      );
      break;
    case "started":
      await until(
        () => latest(stream.state, "hold").execution?.state.status === "running",
      );
  }

  // An action waits for an admission step it lands in, so it answers only once the
  // step is released. Elsewhere it answers before the run goes on.
  if (gate === "admit" || gate === "answer") {
    const acting = act(run);

    await NodeTimers.setTimeout(150);
    release.open();

    const ack = await acting;

    return { run, ack, acked: setup.tick() };
  }

  const ack = await act(run);
  const acked = setup.tick();

  release.open();

  return { run, ack, acked };
}

describe("direct child control", () => {
  describe.each(["write", "admit", "answer", "started"] as const)("at %s", (gate) => {
    it("never starts a run its cancellation answered queued, and admits nothing after it", async () => {
      const s = await setup(held("hold", 7, 400));

      try {
        const { run, ack, acked } = await at(s, gate, async (runId) =>
          data(await s.notebook.client.cancel({ runId })),
        );

        expect(ack.id).toBe(run);
        expect(await completion(s, run)).toMatchObject({
          outcome: { kind: "cancelled" },
        });

        if (ack.state.status === "queued") {
          expect(s.seen.started(run)).toBe(false);
        }

        expect(
          admissions(s.js.calls).every((call) => (call.reached ?? 0) < acked),
        ).toBe(true);
        expect(admissions(s.js.calls)).toHaveLength(gate === "write" ? 0 : 1);
        expect(await ended(s.js)).toBe(true);
      } finally {
        await s.close();
      }
    }, 60_000);

    it.each(["stop", "interrupt"] as const)(
      "ends the run after a %s and admits nothing after it",
      async (action) => {
        const s = await setup(held("hold", 7, 400));

        try {
          const { run, acked } = await at(s, gate, async () =>
            data(
              action === "stop"
                ? await s.notebook.client.stop()
                : await s.notebook.client.interrupt(),
            ),
          );

          expect(await completion(s, run)).toMatchObject({
            outcome: { kind: "cancelled" },
          });

          if (gate === "write") {
            expect(s.seen.started(run)).toBe(false);
          }

          expect(
            admissions(s.js.calls).every((call) => (call.reached ?? 0) < acked),
          ).toBe(true);
          expect(admissions(s.js.calls)).toHaveLength(gate === "write" ? 0 : 1);
          await until(() => ended(s.js));
          expect(s.js.calls.some((call) => call.operation === "interrupt")).toBe(false);
        } finally {
          await s.close();
        }
      },
      60_000,
    );
  });

  it("answers a cancellation with the start its child made before the cancellation took effect", async () => {
    const s = await setup(held("hold", 7, 400));

    try {
      await s.notebook.run("hold");

      const release = hold(s.js);
      const run = await submit(s, "hold");

      await until(() => admitted(s.js).length === 2);

      const [, found] = admitted(s.js);

      if (found === undefined) {
        throw new Error("The run was not admitted");
      }

      await until(
        async () =>
          (await childRun(s.js, found.notebookId, found.run.id))?.state.status ===
          "running",
      );
      // The child's records of its start arrive as the cancellation reaches it, so only
      // the cancellation itself can publish them before it answers.
      s.js.inject({ operation: "cancel", kind: "hold", before: () => release() });

      const ack = data(await s.notebook.client.cancel({ runId: run }));

      expect(ack.state).toMatchObject({
        status: "running",
        started_at: expect.any(String),
      });
      expect(await completion(s, run)).toMatchObject({
        outcome: { kind: "cancelled" },
      });
    } finally {
      await s.close();
    }
  }, 60_000);

  it("fails the cells of a run its child refused, and asks the child once", async () => {
    const s = await setup(held("hold", 7, 100));

    try {
      s.js.inject({ operation: "run", kind: "refuse" });

      const run = await submit(s, "hold");

      expect(await completion(s, run)).toMatchObject({ outcome: { kind: "failed" } });
      expect(latest(s.stream.state, "hold").outcome).toMatchObject({
        kind: "failed",
        error: { message: "The test refused run" },
      });
      expect(s.js.calls.filter((call) => call.operation === "run")).toHaveLength(1);

      expect((await s.notebook.run("hold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(s.js.calls.filter((call) => call.operation === "run")).toHaveLength(2);
    } finally {
      await s.close();
    }
  }, 60_000);

  it("cancels the child run an interrupt found by its id, never the run after it", async () => {
    const s = await setup(held("hold", 7, 600));

    try {
      const first = await submit(s, "hold");

      await until(
        () => latest(s.stream.state, "hold").execution?.state.status === "running",
      );

      const [found] = admitted(s.js);

      if (found === undefined) {
        throw new Error("The first run was not admitted");
      }

      const release = latch();

      s.js.inject({ operation: "cancel", kind: "hold", until: release.until });

      const interrupting = s.notebook.client.interrupt();

      // The first child run finishes while the interrupt's cancellation is held.
      await until(
        async () =>
          (await childRun(s.js, found.notebookId, found.run.id))?.state.status ===
          "completed",
      );
      release.open();
      data(await interrupting);
      await completion(s, first);

      expect((await s.notebook.run("hold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(s.stream.state, "hold").outcome !== undefined);
      expect(latest(s.stream.state, "hold").outcome).toEqual({ kind: "succeeded" });

      const cancels = s.js.calls.filter((call) => call.operation === "cancel");

      expect(cancels.map((call) => call.body)).toEqual([{ runId: found.run.id }]);
      expect(s.js.calls.some((call) => call.operation === "interrupt")).toBe(false);
    } finally {
      await s.close();
    }
  }, 60_000);

  it("publishes the stopped runtime only once its child runtime has ended", async () => {
    const s = await setup(held("hold", 7, 100));

    try {
      await s.notebook.run("hold");

      const release = latch();
      const child = s.js.execution();

      s.js.inject({
        operation: "stop",
        kind: "hold",
        until: release.until,
        when: (call) => call.notebookId === child,
      });
      data(await s.notebook.client.stop());
      await NodeTimers.setTimeout(300);
      expect(s.stream.state.runtime?.state.status).toBe("stopping");

      release.open();
      await until(() => s.stream.state.runtime?.state.status === "ended");

      const runtime = await Effect.runPromise(
        Effect.flatMap(s.js.host().notebook(child), (notebook) => notebook.runtime),
      );

      expect(runtime?.state.status).toBe("ended");
    } finally {
      await s.close();
    }
  }, 60_000);

  it("deletes a child whose stop it refused before it publishes the stopped runtime", async () => {
    const s = await setup(held("hold", 7, 100));

    try {
      await s.notebook.run("hold");

      const child = s.js.execution();

      s.js.inject({
        operation: "stop",
        kind: "refuse",
        when: (call) => call.notebookId === child,
      });
      data(await s.notebook.client.stop());
      await until(() => s.stream.state.runtime?.state.status === "ended");
      expect(s.js.host().record(child)).toBeUndefined();

      await s.notebook.start();
      expect((await s.notebook.run("hold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(s.js.execution()).not.toBe(child);
    } finally {
      await s.close();
    }
  }, 60_000);

  it("starts a fresh child runtime after a fault, never the one its shutdown is ending", async () => {
    const s = await setup(held("hold", 7, 100));

    try {
      await s.notebook.run("hold");

      const child = s.js.execution();
      const handle = await Effect.runPromise(s.js.host().notebook(child));
      const release = latch();

      s.js.inject({
        operation: "stop",
        kind: "hold",
        until: release.until,
        when: (call) => call.notebookId === child,
      });
      // A restart the coordinator did not ask for ends the composite runtime, and the
      // shutdown that follows stops the replacement.
      await Effect.runPromise(handle.restart(null));
      await until(() => s.stream.state.runtime?.state.status === "ended");

      const ending = await Effect.runPromise(handle.runtime);
      // The new runtime's preparation waits for the shutdown before it starts a child.
      const starting = s.notebook.start();

      await NodeTimers.setTimeout(300);
      release.open();

      const restarted = await starting;
      const run = await submit(s, "hold");

      expect(await completion(s, run)).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(s.stream.state.runtime).toMatchObject({
        id: restarted.id,
        state: { status: "ready" },
      });

      const live = await Effect.runPromise(handle.runtime);

      expect(live?.id).not.toBe(ending?.id);
      expect(live?.state.status).toBe("ready");
    } finally {
      await s.close();
    }
  }, 60_000);

  it("keeps a cancelled run open until its child run completes, however late its records arrive", async () => {
    const s = await setup(held("hold", 7, 300));

    try {
      await s.notebook.run("hold");

      const release = hold(s.js);
      const run = await submit(s, "hold");

      await until(() => admitted(s.js).length === 2);
      data(await s.notebook.client.cancel({ runId: run }));
      await until(() => ended(s.js));
      await NodeTimers.setTimeout(300);
      expect(s.stream.state.runs.get(run)?.state.status).not.toBe("completed");

      release();
      expect(await completion(s, run)).toMatchObject({
        outcome: { kind: "cancelled" },
      });
    } finally {
      await s.close();
    }
  }, 60_000);

  it("runs a cell long past its admission to its real outcome", async () => {
    const s = await setup(held("hold", 7, 3000));

    try {
      expect((await s.notebook.run("hold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(s.stream.state, "hold").variables.length > 0);
      expect(
        latest(s.stream.state, "hold").variables.map((item) => item.preview),
      ).toEqual(["7"]);
      expect(s.stream.state.runtime?.state.status).toBe("ready");
      expect(s.js.calls.some((call) => call.operation === "delete")).toBe(false);
    } finally {
      await s.close();
    }
  }, 60_000);

  it("admits a later run only once a cancelled run's child run has ended", async () => {
    const s = await setup(held("hold", 7, 300));

    try {
      await s.notebook.run("hold");

      const release = hold(s.js);
      const first = await submit(s, "hold");

      await until(() => admitted(s.js).length === 2);
      data(await s.notebook.client.cancel({ runId: first }));

      const second = await submit(s, "hold");

      await until(() => ended(s.js));
      await NodeTimers.setTimeout(200);
      expect(admitted(s.js)).toHaveLength(2);

      release();
      expect(await completion(s, first)).toMatchObject({
        outcome: { kind: "cancelled" },
      });
      expect(await completion(s, second)).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(admitted(s.js)).toHaveLength(3);
      expect(latest(s.stream.state, "hold").execution?.run_id).toBe(second);
      expect(latest(s.stream.state, "hold").outcome).toEqual({ kind: "succeeded" });
    } finally {
      await s.close();
    }
  }, 60_000);
  it("starts no child runtime a run was opening when the stop arrived", async () => {
    const s = await setup(note);

    try {
      await added(s, { sq: "%%sql\nsq = 1", j: "%%js\nconst j = 2;" });

      const opening = latch();
      const stopping = latch();

      s.js.inject({ operation: "create", kind: "hold", until: opening.until });
      s.sql.inject({ operation: "stop", kind: "hold", until: stopping.until });

      const etag = (id: string) => s.stream.state.cells.get(id)?.etag ?? "";
      const run = data(
        await s.notebook.client.run({
          cells: [
            { id: "sq", etag: etag("sq") },
            { id: "j", etag: etag("j") },
          ],
        }),
      ).id;

      await until(() =>
        s.js.calls.some((call) => call.operation === "create" && call.reached === null),
      );
      data(await s.notebook.client.stop());
      // The shutdown is stopping the SQL child when the JavaScript child finishes opening.
      await until(() =>
        s.sql.calls.some((call) => call.operation === "stop" && call.reached === null),
      );
      opening.open();
      await NodeTimers.setTimeout(200);
      stopping.open();
      await until(() => s.stream.state.runtime?.state.status === "ended");

      expect(s.js.calls.some((call) => call.operation === "start")).toBe(false);
      expect(await completion(s, run)).toMatchObject({
        outcome: { kind: "cancelled" },
      });

      await s.notebook.start();
      expect((await s.notebook.run("j")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    } finally {
      await s.close();
    }
  }, 60_000);

  it("removes a child notebook whose opening a stop interrupted, file and all", async () => {
    const s = await setup(note);

    try {
      await added(s, {
        hold: "%%js\nconst hold = await new Promise((resolve) => setTimeout(() => resolve(7), 100));",
      });

      const answered = latch();

      const before = created(s.js).length;

      s.js.inject({ operation: "create", kind: "answer", until: answered.until });
      await submit(s, "hold");
      // The host created the execution child, and its answer is held.
      await until(() => created(s.js).length > before);

      const opened = created(s.js).at(-1);

      if (opened === undefined || opened.path === null) {
        throw new Error("The child was not created");
      }

      expect(await projectionFiles(s.root)).toContain(opened.path);
      data(await s.notebook.client.stop());
      // The stop interrupts the run while the child's creation still holds its answer.
      await NodeTimers.setTimeout(200);
      answered.open();
      await until(() => s.stream.state.runtime?.state.status === "ended");
      await until(() => s.js.host().record(opened.id) === undefined);
      expect(await projectionFiles(s.root)).not.toContain(opened.path);
    } finally {
      await s.close();
    }
  }, 60_000);

  it("removes the file of a child whose every stop was refused", async () => {
    const s = await setup(held("hold", 7, 100));

    try {
      await s.notebook.run("hold");

      const child = s.js.execution();
      const record = created(s.js).find((item) => item.id === child);

      if (record === undefined || record.path === null) {
        throw new Error("The execution child was not created");
      }

      for (let refusal = 0; refusal < 2; refusal++) {
        s.js.inject({
          operation: "stop",
          kind: "refuse",
          when: (call) => call.notebookId === child,
        });
      }

      data(await s.notebook.client.stop());
      await until(() => s.stream.state.runtime?.state.status === "ended");
      await until(() => s.js.host().record(child) === undefined);

      const refused = s.js.calls.filter(
        (call) =>
          call.operation === "stop" &&
          call.notebookId === child &&
          call.outcome === "failed",
      );

      expect(refused).toHaveLength(2);
      expect(await projectionFiles(s.root)).not.toContain(record.path);
    } finally {
      await s.close();
    }
  }, 60_000);

  it("removes the file of a removed child once the disk lets it go", async () => {
    const s = await setup(held("hold", 7, 100));

    try {
      await s.notebook.run("hold");

      const child = s.js.execution();
      const record = created(s.js).find((item) => item.id === child);

      if (record === undefined || record.path === null) {
        throw new Error("The execution child was not created");
      }

      const path = record.path;

      // The child refuses both stops, so the composite removes it, file and all, and
      // the disk is busy the first time the file goes.
      for (let refusal = 0; refusal < 2; refusal++) {
        s.js.inject({
          operation: "stop",
          kind: "refuse",
          when: (call) => call.notebookId === child,
        });
      }

      disk.busy = 1;
      data(await s.notebook.client.stop());
      await until(() => s.stream.state.runtime?.state.status === "ended");
      await until(() => s.js.host().record(child) === undefined);
      await until(async () => !(await projectionFiles(s.root)).includes(path));
      expect(disk.busy).toBe(0);
    } finally {
      disk.busy = 0;
      await s.close();
    }
  }, 60_000);

  it("faults a runtime whose child outgrew its record budget, and runs afresh", async () => {
    const s = await setup(
      document({
        loud: [
          "%%js",
          "for (let line = 0; line < 40; line++) {",
          '  console.log("x".repeat(512 * 1024));',
          "  await new Promise((resolve) => setTimeout(resolve, 1));",
          "}",
        ].join("\n"),
        quiet: "%%js\nconst quiet = 1;",
      }),
    );

    try {
      const answered = latch();

      s.js.inject({ operation: "run", kind: "answer", until: answered.until });

      const run = await submit(s, "loud");

      await until(() => admitted(s.js).length === 1);

      const [found] = admitted(s.js);

      if (found === undefined) {
        throw new Error("The run was not admitted");
      }

      // The child writes 20 MiB of console lines while the coordinator still waits for
      // the admission's answer, so they wait in the child's buffer.
      await until(
        async () =>
          (await childRun(s.js, found.notebookId, found.run.id))?.state.status ===
          "completed",
      );
      answered.open();
      await until(() => s.stream.state.runtime?.state.status === "ended");
      expect(s.stream.state.runtime?.state).toMatchObject({
        outcome: {
          kind: "failed",
          message: expect.stringContaining("lost its records"),
        },
      });
      expect((await completion(s, run))?.status).toBe("completed");

      await s.notebook.start();
      expect((await s.notebook.run("quiet")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    } finally {
      await s.close();
    }
  }, 60_000);

  it("publishes a child execution with the times the child measured", async () => {
    const s = await setup(held("hold", 7, 400));

    try {
      const answered = latch();

      s.js.inject({ operation: "run", kind: "answer", until: answered.until });

      const run = await submit(s, "hold");

      await until(() => admitted(s.js).length === 1);

      const [found] = admitted(s.js);

      if (found === undefined) {
        throw new Error("The run was not admitted");
      }

      // The child finishes while the coordinator still waits for the admission's answer,
      // so its records reach the composite only after the work is done.
      await until(
        async () =>
          (await childRun(s.js, found.notebookId, found.run.id))?.state.status ===
          "completed",
      );

      const child = await childRun(s.js, found.notebookId, found.run.id);

      answered.open();
      expect(await completion(s, run)).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(s.stream.state, "hold").outcome !== undefined);

      const state = latest(s.stream.state, "hold").execution?.state;
      const begun = state?.status === "completed" ? state.started_at : null;
      const ended = state?.status === "completed" ? state.completed_at : null;

      if (begun === null || ended === null) {
        throw new Error("The public execution did not complete after starting");
      }

      expect(begun).toBe(
        child?.state.status === "completed" ? child.state.started_at : undefined,
      );
      expect(Date.parse(ended) - Date.parse(begun)).toBeGreaterThan(350);
    } finally {
      await s.close();
    }
  }, 60_000);

  it("answers another notebook while one notebook's engine call stalls", async () => {
    const time = clock();
    const sql = controlled(Engines.sql(), time);
    const js = controlled(Engines.js(), time);
    const s = await open(
      { "a.mori": held("hold", 7, 300), "b.mori": document({ v: "%%sql\nv = 1" }) },
      { engines: [sql.engine, js.engine] },
    );
    const a = await s.notebook("a.mori");
    const b = await s.notebook("b.mori");
    const astream = follow(a.client);
    const bstream = follow(b.client);
    const release = latch();

    try {
      await until(() => astream.state.ready && bstream.state.ready);
      await a.start();
      await b.start();
      js.inject({ operation: "run", kind: "hold", until: release.until });

      const etag = astream.state.cells.get("hold")?.etag ?? "";
      const run = data(await a.client.run({ cells: [{ id: "hold", etag }] })).id;

      await until(() =>
        js.calls.some((call) => call.operation === "run" && call.reached === null),
      );

      // The cancellation waits for the stalled admission of its own notebook.
      let answered = false;
      const cancelling = a.client.cancel({ runId: run }).then((reply) => {
        answered = true;

        return reply;
      });

      await NodeTimers.setTimeout(100);

      const other = await Promise.race([
        b.run("v"),
        NodeTimers.setTimeout(5000).then(() => {
          throw new Error("The other notebook waited for the stalled one");
        }),
      ]);

      expect(other.state).toMatchObject({ outcome: { kind: "succeeded" } });
      expect(answered).toBe(false);

      release.open();
      data(await cancelling);
      await until(() => astream.state.runs.get(run)?.state.status === "completed");
    } finally {
      release.open();
      astream.close();
      bstream.close();
      await s.close();
    }
  }, 60_000);
});
