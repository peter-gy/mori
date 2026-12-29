/**
 * What a `Cells` engine and its notebook agree on while cells are deleted, runtimes are
 * replaced, and clients commit live values during a run.
 */
import { describe as group, expect, it } from "@effect/vitest";
import type * as Bindings from "@mori/protocol/Bindings";
import { Deferred, Effect, Fiber, Stream } from "effect";
import * as CellFile from "../src/CellFile.ts";
import * as Cells from "../src/Cells.ts";
import type * as Engine from "../src/Engine.ts";
import * as Host from "../src/Host.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import type * as Transfer from "../src/Transfer.ts";
import { body, cell, cellId, lockOf, project, projectId } from "./fixtures.ts";

const n1 = "n1";

const engine: Engine.Engine = {
  kind: "words",
  name: "Words",
  description: "Cells written as `defines <- reads`",
  language: "plaintext",
  logos: [],
  extensions: ["words"],
  guides: { host: { title: "Words", body: "" }, cells: "" },
  load: () => Promise.reject(new Error("The test holds the backend itself")),
};

const control: Bindings.Control = { kind: "json" };
const words = (text: string) => text.split(" ").filter((word) => word !== "");

/** Reads `total <- price tax`, `load name`, or `live name <json>`. */
const parse = (code: string): Cells.Cell => {
  const [form, name = "", ...rest] = code.split(" ");

  if (form === "load") {
    return {
      defs: [name],
      reads: [],
      error: null,
      form: { kind: "load", name, handle: "staged" },
    };
  }

  if (form === "live") {
    const value: Protocol.Json = JSON.parse(rest.join(" "));

    return {
      defs: [name],
      reads: [],
      error: null,
      form: { kind: "live", name, value, control, problem: null },
    };
  }
  const [defines = "", reads = ""] = code.split("<-");

  return { defs: words(defines), reads: words(reads), error: null, form: null };
};

/** A gate a test holds closed while a step of the engine waits at it. */
const gate = () => {
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();

  return {
    entered: Deferred.await(entered),
    open: Deferred.succeed(release, undefined),
    pass: Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(release)),
  };
};

/** What the sessions of a test's engine do, and wait for. */
interface Script {
  /** Waits before an execution of the cell labelled so ends. */
  readonly running?: (
    label: string,
    session: number,
    reads: string,
  ) => Effect.Effect<void>;
  /** Runs as a session launches, which fails when it throws. */
  readonly launching?: (session: number) => void;
  /** Waits before a value a client committed is in the namespace. */
  readonly assigning?: Effect.Effect<void>;
  /** Has the sessions try cells, each of which waits here until it is let on. */
  readonly trying?: ReturnType<typeof gate>;
  /** What the notebook permits. Defaults to everything. */
  readonly operations?: ReadonlyArray<string>;
  /** Waits before the session has closed. */
  readonly closing?: (session: number) => Effect.Effect<void>;
  readonly spool?: Transfer.Spool;
  /** Why code cannot run, given what a session's namespace holds. */
  readonly checking?: (
    code: string,
    namespace: ReadonlyMap<string, string>,
  ) => string | null;
  readonly onCellChange?: "autorun" | "lazy";
}

/** A session of words, which can take a cell back. */
interface Session extends Cells.Session<Cells.Cell> {
  readonly assign: (commit: Cells.Commit<Cells.Cell>) => Effect.Effect<void>;
  readonly trials: Cells.Trials<Cells.Cell>;
}

const setup = Effect.fnUntraced(function* (
  cells: Readonly<Record<string, string>>,
  script: Script = {},
) {
  /** Each execution as `session label reads`, once it ended. */
  const ran: Array<string> = [];
  const launches: Array<Cells.Launch<Cells.Cell>> = [];
  const launch: Cells.Opened<Cells.Cell, Session>["launch"] = (context) =>
    Effect.gen(function* () {
      const session = launches.push(context);

      script.launching?.(session);
      const namespace = new Map<string, string>();
      const succeed = (variables: ReadonlyArray<string>): Cells.Done => ({
        updated: [],
        result: {
          status: "succeeded",
          output: null,
          json: "1",
          variables: variables.map((name) => ({
            name,
            type: "word",
            preview: namespace.get(name) ?? "",
          })),
        },
      });

      yield* Effect.addFinalizer(() => script.closing?.(session) ?? Effect.void);
      const { checking } = script;

      return {
        ...(checking && {
          refine: (document) =>
            Effect.sync(
              () =>
                new Map(
                  document.map(({ id, code, cell: read }) => {
                    const message = checking(code, namespace);

                    return [
                      id,
                      message === null
                        ? read
                        : {
                            ...read,
                            error: {
                              source: engine.kind,
                              kind: "compile-error",
                              severity: "error" as const,
                              message,
                              range: null,
                              related: [],
                            },
                          },
                    ];
                  }),
                ),
            ),
        }),
        run: ({ label, inputs, outputs }) =>
          Effect.gen(function* () {
            const read = inputs.map((name) => `${name}=${namespace.get(name) ?? "?"}`);

            yield* script.running?.(label, session, read.join(" ")) ?? Effect.void;
            for (const name of outputs) {
              namespace.set(name, label);
            }
            ran.push([session, label, ...read].join(" "));

            return succeed(outputs);
          }),
        load: ({ name, text }) =>
          Effect.sync(() => {
            namespace.set(name, text);
            ran.push(`${session} ${name}=${text}`);

            return succeed([name]);
          }),
        assign: ({ name, text }) =>
          Effect.andThen(
            script.assigning ?? Effect.void,
            Effect.sync(() => void namespace.set(name, text)),
          ),
        forget: (names) =>
          Effect.sync(() => names.forEach((name) => namespace.delete(name))),
        read: () => Effect.succeed(null),
        ...(script.trying && {
          // The cell is done in the moment it is asked to stop, and does not hear of it.
          stops: {
            all: script.trying.open.pipe(Effect.asVoid),
            run: () => Effect.void,
          },
        }),
        trials: {
          run: ({ label, outputs }) =>
            Effect.andThen(
              script.trying?.pass ?? Effect.void,
              Effect.sync(() => {
                ran.push(`${session} tried ${label}`);

                return succeed(outputs);
              }),
            ),
          keep: () => Effect.succeed(true),
          undo: Effect.sync(() => void ran.push(`${session} took back`)),
        },
      };
    });
  const backend = Cells.backend(
    engine,
    {
      formats: [CellFile.make("#")],
      parse,
      open: () =>
        Effect.succeed({
          launch,
          ...(script.checking && { refine: () => Effect.succeed(new Map()) }),
        }),
      assign: (held: Session, commit) => held.assign(commit),
      trials: script.trying && ((held: Session) => held.trials),
      forms: { accepts: () => false, load: () => "" },
    },
    { onCellChange: script.onCellChange ?? "autorun", spool: script.spool },
  );
  const host = yield* Host.make();

  yield* host.addProject(project, { backend });
  const notebook = yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make(n1),
    name: "Words",
    ...(script.operations && { operations: script.operations }),
    cells: Object.entries(cells).map(([id, code]) => cell(id, code)),
    backend,
  });
  const start = Effect.gen(function* () {
    const { runtime } = yield* host.start({ key: null, notebookId: n1, body: {} });

    yield* notebook.awaitRuntime(runtime.id);

    return runtime.id;
  });
  const run = (id: string) =>
    host.run({ key: null, notebookId: n1, body: { cells: [{ id: cellId(id) }] } });
  const finish = (id: string) =>
    Effect.flatMap(run(id), ({ id: runId }) => notebook.awaitRun(runId));
  const edit = (changes: ReadonlyArray<Protocol.Change>) =>
    host.edit({ key: null, notebookId: n1, body: { changes } });
  /** Commits a value to a binding at the revision it has now. */
  const commit = Effect.fnUntraced(function* (
    id: string,
    value: Protocol.Json,
    key: string | null = null,
  ) {
    const binding = (yield* notebook.bindings).find((item) => item.id === id);

    if (binding === undefined) {
      return yield* Effect.die(new Error(`No binding ${id}`));
    }
    const { runtime_id, revision } = binding;

    return yield* host.commitBinding({
      key,
      notebookId: n1,
      body: { id, runtime_id, revision, value },
    });
  });
  /** The snapshot a client that opens the stream now receives. */
  const snapshot = Effect.scoped(
    Effect.gen(function* () {
      const events = yield* host.events({ notebookId: n1 });

      return yield* Stream.runCollect(
        events.pipe(Stream.takeUntil((entry) => entry.event === "ready")),
      );
    }),
  );

  yield* start;

  return {
    host,
    notebook,
    launches,
    ran,
    start,
    run,
    finish,
    edit,
    commit,
    snapshot,
  };
});

/** Lets the notebook's fibers and its engine's run until nothing is left to do. */
const quiet = Effect.repeat(Effect.yieldNow, { times: 200 });

const deleteCell = (id: string): Protocol.Change => ({
  kind: "delete_cell",
  id: cellId(id),
  base_etag: "*",
});

const records = <A>(entries: ReadonlyArray<Records.Entry>, kind: string) =>
  entries.flatMap((entry) => (entry.event === kind ? [body<A>(entry)] : []));

group("a cell deleted during a run", () => {
  it.live("leaves no result behind when it was still queued", () =>
    Effect.gen(function* () {
      const held = gate();
      const s = yield* setup(
        { a: "x <-", b: "y <-" },
        { running: (label) => (label === "a" ? held.pass : Effect.void) },
      );

      yield* s.run("a");
      yield* held.entered;
      const queued = yield* s.run("b");
      yield* s.edit([deleteCell("b")]);
      yield* held.open;
      yield* s.notebook.awaitRun(queued.id);
      yield* quiet;

      const entries = yield* s.snapshot;
      expect(
        records<Protocol.Execution>(entries, "execution").map((item) => item.cell_id),
      ).toEqual(["a"]);
      expect(
        records<Protocol.Variable>(entries, "variable").map((item) => item.name),
      ).toEqual(["x"]);
    }).pipe(Effect.scoped),
  );

  it.live("runs again for its readers once an undo brought it back", () =>
    Effect.gen(function* () {
      const held = gate();
      const s = yield* setup(
        { a: "x <-", b: "y <- x", c: "z <-" },
        { running: (label) => (label === "c" ? held.pass : Effect.void) },
      );

      yield* s.finish("a");
      const long = yield* s.run("c");
      yield* held.entered;
      yield* s.edit([deleteCell("a")]);
      yield* s.edit([{ kind: "create_cell", cell: cell("a", "x <-") }]);
      yield* held.open;
      yield* s.notebook.awaitRun(long.id);
      yield* s.finish("b");

      // The deletion took the result of `a`, so what `b` read must be a new one.
      const entries = yield* s.snapshot;
      const read = records<Protocol.Execution>(entries, "execution").find(
        (item) => item.cell_id === "b",
      );
      const x = records<Protocol.Variable>(entries, "variable").find(
        (item) => item.name === "x",
      );

      expect(x).toBeDefined();
      expect(read?.state).toMatchObject({ depends_on: { x: x?.revision } });
    }).pipe(Effect.scoped),
  );
});

group("a cell that reads an import", () => {
  it.live("is judged by the value that arrived, whatever the last one was", () =>
    Effect.gen(function* () {
      const values = ["number", "word", "number", "word"];
      const s = yield* setup(
        { a: "load z", b: "y <- z", c: "x <- y" },
        {
          spool: { load: () => Effect.sync(() => values.shift() ?? "") },
          checking: (code, namespace) =>
            code === "y <- z" && namespace.get("z") === "word" ? "z is a word" : null,
        },
      );
      const outcomes = Effect.gen(function* () {
        yield* s.finish("a");
        const executions = records<Protocol.Execution>(yield* s.snapshot, "execution");

        return ["b", "c"].map((id) => {
          const { state } = executions.findLast((item) => item.cell_id === id) ?? {};

          return state?.status === "completed" ? state.outcome.kind : state?.status;
        });
      });

      expect(yield* outcomes).toEqual(["succeeded", "succeeded"]);
      expect(yield* outcomes).toEqual(["failed", "skipped"]);
      expect(yield* outcomes).toEqual(["succeeded", "succeeded"]);
      expect(yield* outcomes).toEqual(["failed", "skipped"]);
    }).pipe(Effect.scoped),
  );

  /** A reader that does not fit the value of the import, with the errors clients see. */
  const misfit = Effect.fnUntraced(function* (load: Effect.Effect<string>) {
    const s = yield* setup(
      { a: "load z", b: "y <- z", c: "x <-" },
      {
        spool: { load: () => load },
        checking: (code, namespace) =>
          code === "y <- z" && namespace.get("z") === "word" ? "z is a word" : null,
      },
    );
    const errors = Effect.gen(function* () {
      const analysis = yield* s.notebook.analysis;

      expect(analysis?.document_etag).toBe((yield* s.notebook.document).etag);

      return Object.entries(analysis?.cells ?? {}).flatMap(([id, { diagnostics }]) =>
        diagnostics.map(({ message }) => `${id}: ${message}`),
      );
    });

    return { ...s, errors };
  });

  it.live(
    "shows its error in the analysis from the run on until the runtime ends",
    () =>
      Effect.gen(function* () {
        const s = yield* misfit(Effect.succeed("word"));

        yield* quiet;
        expect(yield* s.errors).toEqual([]);
        yield* s.finish("a");
        expect(yield* s.errors).toEqual(["b: z is a word"]);
        yield* s.edit([{ kind: "create_cell", cell: cell("d", "w <-") }]);
        yield* quiet;
        expect(yield* s.errors).toEqual(["b: z is a word"]);

        yield* s.host.restart({ key: null, notebookId: n1, body: {} });
        yield* quiet;
        expect(yield* s.errors).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.live("shows its error in the document that an edit during the run left", () =>
    Effect.gen(function* () {
      for (const [id, code, errors] of [
        ["b", "y <-", []],
        ["c", "w <-", ["b: z is a word"]],
      ] as const) {
        const held = gate();
        const s = yield* misfit(Effect.as(held.pass, "word"));
        const run = yield* s.run("a");

        yield* held.entered;
        yield* s.edit([{ kind: "replace_cell", base_etag: "*", cell: cell(id, code) }]);
        yield* quiet;
        yield* held.open;
        yield* s.notebook.awaitRun(run.id);
        yield* quiet;
        expect(yield* s.errors).toEqual(errors);
      }
    }).pipe(Effect.scoped),
  );
});

group("a runtime that ends on its own", () => {
  it.live("takes its run along, though a transfer of the run is still under way", () =>
    Effect.gen(function* () {
      const held = gate();
      const s = yield* setup(
        { a: "x <-", b: "load z", c: "y <- x z" },
        { spool: { load: () => Effect.as(held.pass, "far") } },
      );
      const run = yield* s.run("a");

      yield* held.entered;
      s.launches[0]?.exit("crashed");
      expect((yield* s.notebook.awaitRun(run.id))?.state).toMatchObject({
        outcome: { kind: "failed", message: "crashed" },
      });
      yield* s.start;
      yield* held.open;
      yield* quiet;

      // Nothing of the run reaches the runtime that started since.
      expect(s.ran.filter((entry) => entry.startsWith("2"))).toEqual([]);
      yield* s.finish("c");
      expect(s.ran.filter((entry) => entry.startsWith("2"))).toEqual([
        "2 a",
        "2 z=far",
        "2 c x=a z=far",
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("leaves its replacement's live values alone when a restart meets it", () =>
    Effect.gen(function* () {
      const held = gate();
      const s = yield* setup(
        { a: "live pick 3", b: "y <- pick" },
        { closing: (session) => (session === 1 ? held.pass : Effect.void) },
      );

      // The restart reaches the engine before the notebook applied the exit.
      s.launches[0]?.exit("crashed");
      const next = yield* s.host.restart({ key: null, notebookId: n1, body: {} });

      yield* s.notebook.awaitRuntime(next.id);
      yield* held.open;
      yield* quiet;
      yield* s.commit("pick", 4);
      yield* s.finish("b");
      expect(s.ran).toEqual(["2 pick=4", "2 b pick=4"]);
    }).pipe(Effect.scoped),
  );

  it.live("ends failed when its launch throws", () =>
    Effect.gen(function* () {
      const s = yield* setup(
        {},
        {
          launching: (session) => {
            if (session === 2) {
              throw new Error("No worker module");
            }
          },
        },
      );

      yield* s.host.restart({ key: null, notebookId: n1, body: {} });
      yield* quiet;
      expect((yield* s.notebook.runtime)?.state).toMatchObject({
        status: "ended",
        outcome: { kind: "failed", message: "No worker module" },
      });
    }).pipe(Effect.scoped),
  );
});

group("a runtime that is stopped", () => {
  it.live("ends only once its run let go of a transfer", () =>
    Effect.gen(function* () {
      const held = gate();
      const s = yield* setup(
        { a: "x <-", b: "load z", c: "y <- x z" },
        { spool: { load: () => Effect.as(held.pass, "far") } },
      );

      yield* s.run("a");
      yield* held.entered;
      yield* s.host.stop({ key: null, notebookId: n1, body: {} });
      yield* quiet;
      expect((yield* s.notebook.runtime)?.state.status).toBe("stopping");
      yield* held.open;
      yield* quiet;
      expect((yield* s.notebook.runtime)?.state.status).toBe("ended");
      // The run was asked to end, so its next cell never started.
      const last = records<Protocol.Execution>(yield* s.snapshot, "execution").find(
        (item) => item.cell_id === "c",
      );

      expect(last?.state).toMatchObject({
        started_at: null,
        outcome: { kind: "cancelled" },
      });
    }).pipe(Effect.scoped),
  );
});

group("a live value", () => {
  it.live("binds null once a client committed it", () =>
    Effect.gen(function* () {
      const s = yield* setup({ a: "live pick 3", b: "y <- pick" });

      yield* s.commit("pick", null);
      yield* s.finish("a");
      expect(s.ran).toEqual(["1 pick=null", "1 b pick=null"]);
    }).pipe(Effect.scoped),
  );

  it.live("runs its readers though an edit lands as the commit asks for them", () =>
    Effect.gen(function* () {
      const held = gate();
      const s = yield* setup(
        { a: "live pick 3", b: "y <- pick", c: "z <-" },
        { assigning: held.pass },
      );
      const unlock = yield* Deferred.make<void>();

      yield* s.finish("a");
      const committing = yield* Effect.forkChild(s.commit("pick", 4));
      yield* held.entered;
      // A report under way holds the lock, and the edit waits for it before the commit does.
      yield* lockOf(s.notebook)
        .withPermits(1)(Deferred.await(unlock))
        .pipe(Effect.forkChild);
      yield* quiet;
      const editing = yield* Effect.forkChild(
        s.edit([{ kind: "replace_cell", base_etag: "*", cell: cell("c", "w <-") }]),
      );
      yield* quiet;
      yield* held.open;
      yield* quiet;
      yield* Deferred.succeed(unlock, undefined);
      yield* Fiber.join(editing);
      yield* Fiber.join(committing);
      yield* quiet;

      expect(s.ran).toEqual(["1 pick=3", "1 b pick=3", "1 b pick=4"]);
    }).pipe(Effect.scoped),
  );

  it.live("never leaves a cell that read the earlier value looking current", () =>
    Effect.gen(function* () {
      const assigning = gate();
      const first = gate();
      let gated = false;
      const s = yield* setup(
        { a: "live pick 3", b: "y <- pick", c: "z <- pick y" },
        {
          onCellChange: "lazy",
          assigning: assigning.pass,
          running: (label) => (label === "b" && gated ? first.pass : Effect.void),
        },
      );

      yield* s.finish("a");
      yield* s.finish("c");
      gated = true;
      const run = yield* s.host.run({
        key: null,
        notebookId: n1,
        body: { cells: [{ id: cellId("b") }, { id: cellId("c") }] },
      });
      yield* first.entered;
      const committing = yield* Effect.forkChild(s.commit("pick", 4));
      yield* assigning.entered;
      // `c` runs while the value is on its way to the namespace.
      yield* first.open;
      yield* s.notebook.awaitRun(run.id);
      yield* assigning.open;
      yield* Fiber.join(committing);

      const entries = yield* s.snapshot;
      const read = records<Protocol.Execution>(entries, "execution").find(
        (item) => item.cell_id === "c",
      );
      const pick = records<Protocol.Variable>(entries, "variable").find(
        (item) => item.name === "pick",
      );

      expect(s.ran.at(-1)).toBe("1 c pick=3 y=b");
      expect(pick?.revision.update).toBe(1);
      expect(read?.state).toMatchObject({ depends_on: { pick: { update: 0 } } });
    }).pipe(Effect.scoped),
  );

  it.live("names a commit on its value and on the run it queued or joined", () =>
    Effect.gen(function* () {
      const held = gate();
      let gated = false;
      const s = yield* setup(
        { a: "live pick 3", b: "y <- pick", c: "z <-" },
        { running: (label) => (gated && label === "c" ? held.pass : Effect.void) },
      );

      yield* s.host.run({
        key: "somebody",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }, { id: cellId("c") }] },
      });
      yield* quiet;
      const seen: Array<Records.Entry> = [];
      const events = yield* s.host.events({ notebookId: n1 });
      yield* events.pipe(
        Stream.runForEach((entry) => Effect.sync(() => void seen.push(entry))),
        Effect.forkScoped,
      );
      yield* quiet;
      seen.length = 0;
      gated = true;
      yield* s.run("c");
      yield* held.entered;
      yield* s.commit("pick", 4, "first");
      yield* s.commit("pick", 5, "second");
      yield* held.open;
      yield* quiet;

      const keyed = (key: string, event: string) =>
        seen.filter(
          (entry) => entry.event === event && entry.data["request_id"] === key,
        );
      const runOf = (key: string) =>
        keyed(key, "run").map((e) => body<Protocol.Run>(e).id);
      const [run] = runOf("first");

      // One run read both values. It is the first commit's, and the second one finds it.
      expect(new Set(runOf("first"))).toEqual(new Set([run]));
      expect(runOf("second")).toEqual([run]);
      expect(
        ["first", "second"].map((key) =>
          keyed(key, "variable")
            .map((entry) => body<Protocol.Variable>(entry))
            .flatMap(({ name, preview }) => (name === "pick" ? [preview] : [])),
        ),
      ).toEqual([["4"], ["5"]]);
      const executions = seen
        .filter((entry) => entry.event === "execution")
        .filter((entry) => body<Protocol.Execution>(entry).run_id === run);
      expect(executions.map((entry) => entry.data["request_id"])).toEqual([
        "first",
        "first",
        "first",
      ]);
      expect(body<Protocol.Execution>(executions.at(-1)!).state).toMatchObject({
        depends_on: { pick: { update: 2 } },
      });
      expect(seen.some((entry) => entry.data["request_id"] === "somebody")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("reruns its readers once for the values committed while they wait", () =>
    Effect.gen(function* () {
      const first = gate();
      const s = yield* setup(
        { a: "live pick 0", b: "y <- pick" },
        { running: (_, __, reads) => (reads === "pick=1" ? first.pass : Effect.void) },
      );

      yield* s.finish("a");
      yield* s.commit("pick", 1);
      yield* first.entered;

      for (let value = 2; value <= 20; value++) {
        yield* s.commit("pick", value);
      }
      yield* first.open;
      yield* quiet;

      expect(s.ran).toEqual(["1 pick=0", "1 b pick=0", "1 b pick=1", "1 b pick=20"]);
    }).pipe(Effect.scoped),
  );

  it.live(
    "reruns a reader that was deleted and brought back while its rerun waited",
    () =>
      Effect.gen(function* () {
        const long = gate();
        const s = yield* setup(
          { a: "live pick 0", c: "z <-", b: "y <- pick" },
          { running: (label) => (label === "c" ? long.pass : Effect.void) },
        );

        yield* s.finish("a");
        const { etag } = yield* s.notebook.document;
        yield* s.run("c");
        yield* long.entered;
        yield* s.commit("pick", 1);
        yield* s.edit([deleteCell("b")]);
        yield* s.edit([{ kind: "create_cell", cell: cell("b", "y <- pick") }]);
        // The document reads as it did, so only its version tells the two apart.
        expect((yield* s.notebook.document).etag).toBe(etag);
        yield* s.commit("pick", 2);
        yield* long.open;
        yield* quiet;

        const read = records<Protocol.Execution>(yield* s.snapshot, "execution").find(
          (item) => item.cell_id === "b",
        );

        expect(read?.state).toMatchObject({
          outcome: { kind: "succeeded" },
          depends_on: { pick: { update: 2 } },
        });
      }).pipe(Effect.scoped),
  );
});

group("a trial", () => {
  it.live.each(["notebook.edit", "runtime.run"])(
    "is offered only to a client that may do what it does, not without %s",
    (missing) =>
      Effect.gen(function* () {
        const { host, notebook, start, ran } = yield* setup(
          { price: "price" },
          {
            trying: gate(),
            operations: Host.operations.filter((op) => op !== missing),
          },
        );

        yield* start;
        expect(host.record(n1)?.operations).not.toContain("mori.cell.try");
        const { cells } = yield* notebook.document;
        const refused = yield* host
          .tryCell({
            key: null,
            notebookId: n1,
            body: {
              id: cellId("price"),
              base_etag: cells.get("price")?.etag ?? Schemas.Etag.make("gone"),
              code: "price cost",
            },
          })
          .pipe(Effect.flip);

        expect(refused).toMatchObject({ _tag: "ForbiddenProblem" });
        expect(ran).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.live("gives the runtime back when it ends as it is asked to stop", () =>
    Effect.gen(function* () {
      const trying = gate();
      const { host, notebook, start, run, ran } = yield* setup(
        { price: "price", tax: "tax" },
        { trying },
      );

      yield* start;
      const { cells } = yield* notebook.document;
      const tried = yield* Effect.forkChild(
        host.tryCell({
          key: null,
          notebookId: n1,
          body: {
            id: cellId("price"),
            base_etag: cells.get("price")?.etag ?? Schemas.Etag.make("gone"),
            code: "price cost",
          },
        }),
      );

      yield* trying.entered;
      // Someone else runs a cell, for whom the trial makes way.
      const { id } = yield* run("tax");
      const done = yield* notebook.awaitRun(id).pipe(Effect.timeoutOption("5 seconds"));

      expect(done).toMatchObject({ _tag: "Some" });
      expect(yield* Fiber.join(tried)).toEqual({
        kind: "stopped",
        by: "other-work",
      });
      expect(ran).toEqual(["1 tried price", "1 took back", "1 tax"]);
    }).pipe(Effect.scoped),
  );
});
