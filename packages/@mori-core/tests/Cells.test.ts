import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import type * as Backend from "../src/Backend.ts";
import * as CellFile from "../src/CellFile.ts";
import * as Cells from "../src/Cells.ts";
import * as Document from "../src/Document.ts";
import type * as Engine from "../src/Engine.ts";
import * as Ids from "../src/Ids.ts";
import { Schemas } from "../src/Protocol.ts";

const engine: Engine.Engine = {
  kind: "quiet",
  name: "Quiet",
  description: "Cells that do nothing",
  language: "plaintext",
  logos: [],
  extensions: ["quiet"],
  guides: { host: { title: "Quiet", body: "" }, cells: "" },
  load: () => Promise.reject(new Error("The test holds the backend itself")),
};

const nothing: Cells.Done = { result: { status: "cancelled" }, updated: [] };

const session: Cells.Session<Cells.Cell> = {
  run: () => Effect.succeed(nothing),
  load: () => Effect.succeed(nothing),
  export: () => Effect.succeed(nothing),
  forget: () => Effect.void,
  read: () => Effect.succeed(null),
};

/** A backend whose launches the test takes part in, with what it reported. */
const setup = Effect.fnUntraced(function* (
  launched: (context: Cells.Launch<Cells.Cell>) => void = () => undefined,
) {
  const reports: Array<Backend.Event> = [];
  const launches: Array<Cells.Launch<Cells.Cell>> = [];
  /** The launches whose session has closed, counted from one. */
  const closed: Array<number> = [];
  const notebookId = Schemas.NotebookId.make("n1");
  const backend = yield* Cells.backend(
    engine,
    {
      formats: [CellFile.make("#")],
      parse: (): Cells.Cell => ({ defs: [], reads: [], error: null, form: null }),
      open: () =>
        Effect.succeed({
          launch: (context) =>
            Effect.gen(function* () {
              const launch = launches.push(context);

              yield* Effect.addFinalizer(() => Effect.sync(() => closed.push(launch)));
              launched(context);

              return session;
            }),
        }),
      forms: { accepts: () => false, load: () => "", export: () => "" },
    },
    { onCellChange: "autorun" },
  )({
    notebookId,
    document: Document.make({ notebookId, cells: [] }),
    report: (event) =>
      Effect.sync(() => {
        reports.push(event);
      }),
  });
  const start = Effect.gen(function* () {
    const id = Ids.runtime();

    yield* backend.start(id, undefined);
    yield* Effect.repeat(Effect.yieldNow, { times: 20 });

    return id;
  });

  return { reports, launches, closed, start };
});

it.live("lets nothing a lost session says reach the runtime that replaced it", () =>
  Effect.gen(function* () {
    const { reports, launches, start } = yield* setup();
    const first = yield* start;

    launches[0]?.reset("lost");
    // The session's process ends as well, before and after the replacement starts.
    launches[0]?.exit("late");
    const second = yield* start;

    launches[0]?.exit("later");
    launches[0]?.reset("latest");
    yield* Effect.repeat(Effect.yieldNow, { times: 20 });
    expect(
      reports.map((event) => [event._tag, "runtimeId" in event ? event.runtimeId : ""]),
    ).toEqual([
      ["Running", first],
      ["Reset", first],
      ["Running", second],
    ]);
  }).pipe(Effect.scoped),
);

it.live("closes a session that ended as it launched, and reports it exited alone", () =>
  Effect.gen(function* () {
    const { reports, closed, start } = yield* setup((context) => context.exit("gone"));

    yield* start;
    expect(reports.map((event) => event._tag)).toEqual(["Exited"]);
    // Nothing else holds the session, so its worker would live as long as the document.
    expect(closed).toEqual([1]);
  }).pipe(Effect.scoped),
);

it.live("loads a live value again when a client commits another during its load", () =>
  Effect.gen(function* () {
    const reports: Array<Backend.Event> = [];
    const loaded: Array<string> = [];
    const assigned: Array<string> = [];
    const loading = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const notebookId = Schemas.NotebookId.make("n1");
    const cellId = Schemas.CellId.make("gravity");
    const document = Document.make({
      notebookId,
      cells: [{ id: cellId, code: "live" }],
    });
    const control = { kind: "number", min: 0, max: 20, step: 1 } as const;
    const backend = yield* Cells.backend(
      engine,
      {
        formats: [CellFile.make("#")],
        parse: (): Cells.Cell => ({
          defs: ["gravity"],
          reads: [],
          error: null,
          form: { kind: "live", name: "gravity", value: 1, control, problem: null },
        }),
        open: () =>
          Effect.succeed({
            launch: () =>
              Effect.succeed({
                ...session,
                load: ({ name, text }) =>
                  Effect.gen(function* () {
                    loaded.push(text);
                    yield* Deferred.succeed(loading, undefined);
                    yield* Deferred.await(release);

                    return {
                      result: {
                        status: "succeeded",
                        output: null,
                        variables: [{ name, type: "number", preview: text }],
                      },
                      updated: [],
                    };
                  }),
              }),
          }),
        assign: (_session, { text }) =>
          Effect.sync(() => {
            assigned.push(text);
          }),
        forms: { accepts: () => false, load: () => "", export: () => "" },
      },
      { onCellChange: "autorun" },
    )({
      notebookId,
      document,
      report: (event) =>
        Effect.sync(() => {
          reports.push(event);
        }),
    });
    const commit = backend.commitBinding ?? (() => Effect.die("No commits"));
    const ended = () => reports.some((event) => event._tag === "RunDone");

    yield* backend.start(Ids.runtime(), undefined);
    yield* Effect.repeat(Effect.yieldNow, { times: 20 });
    yield* backend.runCells({ runId: Ids.run(), document, cellIds: [cellId] });
    yield* Deferred.await(loading);
    yield* commit("gravity", 5);
    yield* Deferred.succeed(release, undefined);
    yield* Effect.repeat(Effect.yieldNow, { until: ended });
    yield* commit("gravity", 7);

    expect(loaded).toEqual(["1", "5"]);
    expect(assigned).toEqual(["7"]);
    // Each change of the variable is reported, in the order it reached the namespace.
    expect(
      reports.flatMap((event) =>
        event._tag === "VariableBound" || event._tag === "VariableUpdated"
          ? [[event._tag, event.preview]]
          : [],
      ),
    ).toEqual([
      ["VariableBound", "5"],
      ["VariableUpdated", "7"],
    ]);
  }).pipe(Effect.scoped),
);

it.live("keeps what a new cell bound when its run came before its analysis", () =>
  Effect.gen(function* () {
    const reports: Array<Backend.Event> = [];
    const notebookId = Schemas.NotebookId.make("n1");
    const id = Schemas.CellId.make("a");
    const before = Document.make({ notebookId, cells: [] });
    const edited = Document.apply(before, [
      { kind: "create_cell", cell: { id, code: "x" } },
    ]);

    if (edited._tag !== "Applied") {
      throw new Error("The edit did not apply");
    }
    const backend = yield* Cells.backend(
      engine,
      {
        formats: [CellFile.make("#")],
        parse: (): Cells.Cell => ({ defs: ["x"], reads: [], error: null, form: null }),
        open: () =>
          Effect.succeed({
            launch: () =>
              Effect.succeed({
                ...session,
                run: () =>
                  Effect.succeed({
                    result: {
                      status: "succeeded",
                      output: null,
                      variables: [{ name: "x", type: "number", preview: "1" }],
                    },
                    updated: [],
                  }),
              }),
          }),
        forms: { accepts: () => false, load: () => "", export: () => "" },
      },
      { onCellChange: "autorun" },
    )({
      notebookId,
      document: before,
      report: (event) =>
        Effect.sync(() => {
          reports.push(event);
        }),
    });

    yield* backend.start(Ids.runtime(), undefined);
    yield* Effect.repeat(Effect.yieldNow, { times: 20 });
    yield* backend.runCells({
      runId: Ids.run(),
      document: edited.state,
      cellIds: [id],
    });
    yield* Effect.repeat(Effect.yieldNow, { times: 50 });

    expect(reports.map((event) => event._tag)).toEqual([
      "Running",
      "Planned",
      "Started",
      "VariableBound",
      "Completed",
      "RunDone",
    ]);
  }).pipe(Effect.scoped),
);

/** Runs one cell of a session without `stops`, and tells what happened, in order. */
const single = Effect.fnUntraced(function* (
  run: (seen: Array<string>) => Effect.Effect<Cells.Done>,
  more: (seen: Array<string>) => Partial<Cells.Session<Cells.Cell>> = () => ({}),
  awaited = "Started",
) {
  const seen: Array<string> = [];
  const reports: Array<Backend.Event> = [];
  const notebookId = Schemas.NotebookId.make("n1");
  const cellId = Schemas.CellId.make("a");
  const document = Document.make({ notebookId, cells: [{ id: cellId, code: "" }] });
  const backend = yield* Cells.backend(
    engine,
    {
      formats: [CellFile.make("#")],
      parse: (): Cells.Cell => ({ defs: [], reads: [], error: null, form: null }),
      open: () =>
        Effect.succeed({
          launch: () =>
            Effect.as(
              Effect.addFinalizer(() => Effect.sync(() => seen.push("session closed"))),
              { ...session, run: () => run(seen), ...more(seen) },
            ),
        }),
      forms: { accepts: () => false, load: () => "", export: () => "" },
    },
    { onCellChange: "autorun" },
  )({
    notebookId,
    document,
    report: (event) =>
      Effect.sync(() => {
        reports.push(event);
        seen.push(event._tag);
      }),
  });
  const runtimeId = Ids.runtime();
  const runId = Ids.run();
  const until = (tag: string) =>
    Effect.repeat(Effect.yieldNow, { until: () => seen.includes(tag), times: 1000 });

  yield* backend.start(runtimeId, undefined);
  yield* until("Running");
  yield* backend.runCells({ runId, document, cellIds: [cellId] });
  yield* until(awaited);

  return { backend, runtimeId, runId, seen, reports, until };
});

/** An execution that ends only when it is interrupted, and takes a while to let go. */
const endless = (seen: Array<string>) =>
  Effect.never.pipe(
    Effect.onInterrupt(() =>
      Effect.andThen(
        Effect.repeat(Effect.yieldNow, { times: 20 }),
        Effect.sync(() => seen.push("let go")),
      ),
    ),
  );

it.live("ends the execution of a session that cannot stop it, before it goes on", () =>
  Effect.gen(function* () {
    const { backend, runId, seen, reports, until } = yield* single(endless);

    yield* Effect.repeat(Effect.yieldNow, { times: 20 });
    yield* backend.cancel(runId);
    yield* until("RunDone");
    expect(seen.slice(3)).toEqual(["let go", "Completed", "RunDone"]);
    expect(reports.at(-1)).toMatchObject({ outcome: "cancelled" });
  }).pipe(Effect.scoped),
);

it.live("closes a session once its execution let go of what it used", () =>
  Effect.gen(function* () {
    const { backend, runtimeId, seen, until } = yield* single(endless);

    yield* Effect.repeat(Effect.yieldNow, { times: 20 });
    yield* backend.stop(runtimeId);
    yield* until("Stopped");
    expect(seen.indexOf("let go")).toBeGreaterThan(0);
    expect(seen.indexOf("session closed")).toBeGreaterThan(seen.indexOf("let go"));
    expect(seen.at(-1)).toBe("Stopped");
  }).pipe(Effect.scoped),
);

it.live(
  "shows what a failed execution shows, and says what kind of failure it was",
  () =>
    Effect.gen(function* () {
      const output = { mimetype: "text/plain", data: "404" };
      const { reports, until } = yield* single(() =>
        Effect.succeed({
          result: {
            status: "failed",
            kind: "assert",
            name: "AssertError",
            message: "Expected 200",
            traceback: null,
            range: null,
            output,
          },
          updated: [],
        }),
      );

      yield* until("RunDone");
      expect(reports.slice(-3)).toMatchObject([
        { _tag: "OutputDisplayed", media: output },
        {
          _tag: "Completed",
          outcome: { kind: "failed", error: { kind: "assert", traceback: null } },
        },
        { _tag: "RunDone", outcome: "failed" },
      ]);
    }).pipe(Effect.scoped),
);

it.live("offers commits and exports only when the engine has a function for them", () =>
  Effect.gen(function* () {
    const notebookId = Schemas.NotebookId.make("n1");
    const context = {
      notebookId,
      document: Document.make({ notebookId, cells: [] }),
      report: () => Effect.void,
    };
    const spec = {
      formats: [CellFile.make("#")],
      parse: (): Cells.Cell => ({ defs: [], reads: [], error: null, form: null }),
      forms: { accepts: () => false, load: () => "", export: () => "" },
    } as const;
    const opened = { launch: () => Effect.succeed(session) };
    const run = { onCellChange: "autorun" } as const;
    const plain = yield* Cells.backend(
      engine,
      { ...spec, open: () => Effect.succeed(opened) },
      run,
    )(context);
    const able = yield* Cells.backend(
      engine,
      {
        ...spec,
        assign: () => Effect.void,
        open: () => Effect.succeed({ ...opened, exportTable: () => Effect.void }),
      },
      run,
    )(context);

    expect([plain.commitBinding, plain.exportRelation]).toEqual([undefined, undefined]);
    expect(able.commitBinding).toBeDefined();
    expect(able.exportRelation).toBeDefined();
  }).pipe(Effect.scoped),
);

it.live("lets a session finish what it does with a plan before it closes", () =>
  Effect.gen(function* () {
    const { backend, runtimeId, seen, until } = yield* single(
      () => Effect.succeed(nothing),
      (events) => ({ plan: () => endless(events) }),
      "Planned",
    );

    yield* Effect.repeat(Effect.yieldNow, { times: 20 });
    yield* backend.stop(runtimeId);
    yield* until("Stopped");
    expect(seen.indexOf("let go")).toBeGreaterThan(0);
    expect(seen.indexOf("session closed")).toBeGreaterThan(seen.indexOf("let go"));
    expect(seen).not.toContain("Started");
    expect(seen.at(-1)).toBe("Stopped");
  }).pipe(Effect.scoped),
);

it.live("stops a trial and a search of a session that cannot stop them", () =>
  Effect.gen(function* () {
    const seen: Array<string> = [];
    const notebookId = Schemas.NotebookId.make("n1");
    const cellId = Schemas.CellId.make("a");
    const document = Document.make({ notebookId, cells: [{ id: cellId, code: "" }] });
    const control = { kind: "number", min: 0, max: 9, step: 1 } as const;
    const live = { kind: "live", name: "x", value: 1, control, problem: null } as const;
    const bound: Cells.Done = {
      result: {
        status: "succeeded",
        output: null,
        variables: [{ name: "x", type: "number", preview: "1" }],
      },
      updated: [],
    };
    const backend = yield* Cells.backend(
      engine,
      {
        formats: [CellFile.make("#")],
        parse: (): Cells.Cell => ({
          defs: ["x"],
          reads: [],
          error: null,
          form: null,
          lives: [{ ...live, read: true }],
        }),
        open: () =>
          Effect.succeed({
            launch: () =>
              Effect.succeed({ ...session, run: () => Effect.succeed(bound) }),
          }),
        trials: () => ({
          run: () => endless(seen),
          keep: () => Effect.succeed(false),
          undo: Effect.void,
        }),
        solve: () => endless(seen),
        forms: { accepts: () => false, load: () => "", export: () => "" },
      },
      { onCellChange: "autorun" },
    )({
      notebookId,
      document,
      report: ({ _tag }) => Effect.sync(() => seen.push(_tag)),
    });
    const until = (tag: string) =>
      Effect.repeat(Effect.yieldNow, { until: () => seen.includes(tag), times: 1000 });

    yield* backend.start(Ids.runtime(), undefined);
    yield* until("Running");
    const trying = yield* Effect.forkChild(
      backend.rehearse?.({ document, cellId, admit: Effect.void }) ?? Effect.void,
    );

    yield* Effect.repeat(Effect.yieldNow, { times: 50 });
    yield* Fiber.interrupt(trying);
    expect(seen.filter((event) => event === "let go")).toHaveLength(1);

    yield* backend.runCells({ runId: Ids.run(), document, cellIds: [cellId] });
    yield* until("RunDone");
    const looking = yield* Effect.forkChild(
      backend.solve?.({
        document,
        cellId,
        place: null,
        target: 3,
        within: null,
        patience: 1000,
        input: null,
      }) ?? Effect.void,
    );

    yield* Effect.repeat(Effect.yieldNow, { times: 50 });
    yield* Fiber.interrupt(looking);
    expect(seen.filter((event) => event === "let go")).toHaveLength(2);
  }).pipe(Effect.scoped),
);

it.live("says what kind of failure refused a trial", () =>
  Effect.gen(function* () {
    const notebookId = Schemas.NotebookId.make("n1");
    const cellId = Schemas.CellId.make("a");
    const document = Document.make({ notebookId, cells: [{ id: cellId, code: "" }] });
    const seen: Array<string> = [];
    const backend = yield* Cells.backend(
      engine,
      {
        formats: [CellFile.make("#")],
        parse: (): Cells.Cell => ({ defs: [], reads: [], error: null, form: null }),
        open: () => Effect.succeed({ launch: () => Effect.succeed(session) }),
        trials: () => ({
          run: () =>
            Effect.succeed({
              result: {
                status: "failed",
                kind: "compile",
                name: null,
                message: "No such name",
                traceback: null,
                range: null,
              },
              updated: [],
            }),
          keep: () => Effect.succeed(false),
          undo: Effect.void,
        }),
        forms: { accepts: () => false, load: () => "", export: () => "" },
      },
      { onCellChange: "autorun" },
    )({
      notebookId,
      document,
      report: ({ _tag }) => Effect.sync(() => seen.push(_tag)),
    });

    yield* backend.start(Ids.runtime(), undefined);
    yield* Effect.repeat(Effect.yieldNow, {
      until: () => seen.includes("Running"),
      times: 1000,
    });
    const refused = yield* (
      backend.rehearse?.({
        document,
        cellId,
        admit: Effect.void,
      }) ?? Effect.void
    );

    expect(refused).toMatchObject({ _tag: "Refused", error: { kind: "compile" } });
  }).pipe(Effect.scoped),
);
