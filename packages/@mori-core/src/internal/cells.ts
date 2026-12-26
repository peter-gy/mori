/**
 * The backend of one document of a `Cells` engine: plans runs and evaluates them in
 * the engine's session.
 *
 * `Cells.ts` describes what a run evaluates and when a result is current.
 *
 * @module
 */
import * as Bindings from "@mori/protocol/Bindings";
import type * as Syntax from "@mori/protocol/Syntax";
import { Cause, Effect, Exit, Fiber, FiberSet, Result, Scope } from "effect";
import * as Backend from "../Backend.ts";
import type * as Cells from "../Cells.ts";
import type * as Document from "../Document.ts";
import * as Graph from "../Graph.ts";
import * as Ids from "../Ids.ts";
import * as Protocol from "../Protocol.ts";
import * as Retained from "../Retained.ts";
import * as Runner from "../Runner.ts";
import type * as Transfer from "../Transfer.ts";

/** The run an execution belongs to. */
interface Work<C extends Cells.Cell> {
  readonly runId: Protocol.RunId;
  /** The runtime the run was handed to, which no later one takes over. */
  readonly runtime: Runtime<C>;
  /** What the session cancels the run's executions by. */
  readonly token: number;
  /** Aborts once the run was cancelled or interrupted, or its runtime ended. */
  readonly signal: AbortSignal;
}

/** A value the runtime declared as a binding, which clients may change. */
interface Live<C> {
  readonly binding: Bindings.Declaration;
  /** Whether the cell that declares it runs again when it changes. */
  readonly read: boolean;
  /** The cell that declares it. */
  readonly cellId: string;
  readonly cell: C;
}

/**
 * One runtime, from its start until it ends, with everything its namespace holds. Work
 * that outlives the runtime, as a transfer under way does, changes nothing of the next.
 */
interface Runtime<C extends Cells.Cell> {
  readonly id: Protocol.RuntimeId;
  readonly results: Graph.Results;
  /** The live values it declared when it started, with their current values. */
  readonly live: Map<string, Live<C>>;
  /** Its evaluator, from the end of its launch until the runtime ends. */
  session: Cells.Session<C> | null;
  /** The scope the session lives in. */
  scope: Scope.Closeable | null;
  launching: Fiber.Fiber<void> | null;
}

/** What one document's backend needs from its engine and host. */
export interface Options<C extends Cells.Cell> {
  readonly kind: string;
  readonly syntax: {
    readonly language: string;
    readonly describe: (code: string) => Syntax.Description;
  };
  readonly parse: (code: string) => C;
  readonly graph: Omit<Graph.Options, "spool">;
  readonly refine?: Cells.Spec<C>["refine"];
  readonly launch: Cells.Spec<C>["launch"];
  readonly fingerprint: (code: string) => string;
  readonly onCellChange: "autorun" | "lazy";
  readonly save?: Backend.Backend["save"];
  /** Where import and export forms reach values another engine owns. */
  readonly spool?: Transfer.Spool | undefined;
}

const label = (cell: Document.Cell) => (cell.name === "_" ? cell.id : cell.name);

/** What clients get to change for a live value. */
const declarationOf = ({
  name: id,
  label,
  value,
  control,
}: Extract<Graph.Live, { problem: null }>): Bindings.Declaration =>
  label === undefined ? { id, value, control } : { id, label, value, control };

/** What an execution reports when its runtime has no session. */
const cancelledRun: Cells.Done = { result: { status: "cancelled" }, updated: [] };

/** A refused transfer, as a session reports a failure. */
const refused = (message: string): Cells.Result => ({
  status: "failed",
  name: "TransferError",
  message,
  traceback: "TransferError: " + message,
  range: null,
});

/** Builds the backend of one document. */
export const make = <C extends Cells.Cell>(options: Options<C>): Backend.Make =>
  Effect.fnUntraced(function* (ctx) {
    const scope = yield* Scope.Scope;
    const report = (event: Backend.Event) => Effect.runSync(ctx.report(event));
    /** The last readings that `refine` gave, each with the code it is of. */
    let refined: ReadonlyMap<string, { readonly code: string; readonly cell: C }> =
      new Map();
    /** A cell's reading: the refined one while its code is the same, or else its own. */
    const readingOf = ({ id, code }: Document.Cell): C | undefined => {
      const known = refined.get(id);

      if (known?.code === code) {
        return known.cell;
      }
      try {
        return options.parse(code);
      } catch {
        return undefined;
      }
    };
    const analyze = (document: Document.State) =>
      Graph.analyze(
        document,
        options.refine === undefined
          ? options.parse
          : new Map(
              [...document.cells.values()].flatMap((cell) => {
                const reading = readingOf(cell);

                return reading === undefined ? [] : [[cell.id, reading] as const];
              }),
            ),
        { ...options.graph, spool: options.spool !== undefined },
      );
    /** The cells of a document as an engine takes them when it reads them together. */
    const partsOf = (document: Document.State): ReadonlyArray<Cells.Part<C>> =>
      [...document.cells.values()].flatMap(({ id, code }) => {
        try {
          return [{ id, code, cell: options.parse(code) }];
        } catch {
          return [];
        }
      });
    /** A failed outcome for an error the session reported, or a refused transfer. */
    const thrown = (
      result: Extract<Cells.Result, { status: "failed" }>,
      kind: "exception" | "transfer" = "exception",
    ): Protocol.ExecutionOutcome => ({
      kind: "failed",
      error: {
        kind,
        source: options.kind,
        severity: "error",
        message: result.message,
        range: result.range,
        name: result.name ?? "Error",
        traceback: { mimetype: "text/plain", data: result.traceback },
        related: [],
      },
    });
    const unparsed = (message: string): Graph.Diagnostic => ({
      source: options.kind,
      kind: "syntax-error",
      severity: "error",
      message,
      range: null,
      related: [],
    });
    const tables = Retained.make();

    const display = (
      runId: Protocol.RunId,
      cellId: Protocol.CellId | null,
      executionId: Protocol.ExecutionId,
      { output: media, rows }: Extract<Cells.Result, { status: "succeeded" }>,
    ) => {
      if (media !== null || rows !== undefined) {
        report(tables.show({ executionId, runId, cellId, media, rows }));
      }
    };
    /** The runtime that started last, or null once it ended. */
    let current: Runtime<C> | null = null;
    /** The token of the run accepted last. */
    let token = 0;
    /** The latest revision of the document that a run or an analysis came with. */
    let committed = ctx.document;

    // A run can arrive before the analysis of its revision, and the analysis after it.
    const seen = (document: Document.State) => {
      if (document.version >= committed.version) {
        committed = document;
      }
    };

    /** Reads the cells of `document` together, for an engine whose cells need it. */
    const refine = (document: Document.State): Effect.Effect<void> =>
      Effect.suspend(() => {
        const read = current?.session?.refine ?? options.refine;

        if (read === undefined) {
          return Effect.void;
        }

        return Effect.flatMap(read(partsOf(document)), (readings) =>
          Effect.sync(() => {
            // A reading that took long gives way to the one of a later revision.
            if (document.version >= committed.version) {
              refined = new Map(
                [...document.cells.values()].flatMap(({ id, code }) => {
                  const cell = readings.get(id);

                  return cell === undefined ? [] : [[id, { code, cell }] as const];
                }),
              );
            }
          }),
        );
      });

    /** Removes `names` from the namespace of a runtime's session, if one runs. */
    const forget = ({ session }: Runtime<C>, names: ReadonlyArray<string>) =>
      names.length > 0 && session !== null ? session.forget(names) : Effect.void;

    const detaching = yield* FiberSet.make<void>();
    const forkDetach = yield* FiberSet.runtime(detaching)();

    /**
     * Ends a runtime at once, with the run it works on, and answers the effect that
     * closes its launch and session.
     */
    const end = (runtime: Runtime<C>) => {
      const { launching, scope: opened } = runtime;

      if (current === runtime) {
        current = null;
      }
      runtime.session = null;
      runtime.scope = null;
      runner.active()?.controller.abort();

      return Effect.andThen(
        launching === null ? Effect.void : Fiber.interrupt(launching),
        opened === null ? Effect.void : Scope.close(opened, Exit.void),
      );
    };

    /** Ends the runtime there is, and waits until every session has closed. */
    const shutdown = () =>
      Effect.andThen(
        current === null ? Effect.void : end(current),
        FiberSet.awaitEmpty(detaching),
      );

    /** What the session of `runtime` reports, until the runtime ends. */
    const handlers = (runtime: Runtime<C>) => {
      const lose = (event: Backend.Event) => {
        if (current === runtime) {
          forkDetach(end(runtime));
          report(event);
        }
      };

      return {
        console: (executionId: string, stream: "stdout" | "stderr", text: string) =>
          report(
            Backend.Event.ConsoleAppended({
              executionId: Protocol.Schemas.ExecutionId.make(executionId),
              content: { kind: "text", stream, text },
            }),
          ),
        reset: (reason: string) =>
          lose(Backend.Event.Reset({ runtimeId: runtime.id, reason })),
        exit: (reason: string) =>
          lose(Backend.Event.Exited({ runtimeId: runtime.id, reason })),
      };
    };

    /** Drops the live values that `leaves` picks, so no client can change them. */
    const retire = (
      { id: runtimeId, live }: Runtime<C>,
      leaves: (value: Live<C>, name: string) => boolean,
    ) => {
      for (const [name, value] of live) {
        if (leaves(value, name)) {
          live.delete(name);
          report(Backend.Event.BindingRemoved({ runtimeId, id: name }));
        }
      }
    };

    /**
     * Forgets the names and live values whose cell left `document` or, given its `graph`,
     * no longer defines them.
     */
    const prune = (
      runtime: Runtime<C>,
      document: Document.State,
      graph?: Graph.Graph<C>,
    ) =>
      Effect.suspend(() => {
        const gone = runtime.results.prune(document, graph);

        for (const name of gone) {
          report(Backend.Event.VariableUnbound({ runtimeId: runtime.id, name }));
        }
        retire(
          runtime,
          ({ cellId }, name) =>
            !document.cells.has(cellId) ||
            (graph !== undefined && !(graph.cells[cellId]?.defs ?? []).includes(name)),
        );

        return forget(runtime, gone);
      });

    /** Forgets what deleted cells bound, unless a run is using the namespace. */
    const pruneDeleted = Effect.suspend(() =>
      current !== null && runner.active() === null
        ? prune(current, committed)
        : Effect.void,
    );

    const runner: Runner.Runner = yield* Runner.make({
      report: ctx.report,
      released: pruneDeleted,
    });

    /** The JSON a live cell binds: what its binding holds, or else what its code says. */
    const liveText = (
      { live }: Runtime<C>,
      form: Extract<Graph.Form, { kind: "live" }>,
    ) => {
      const held = live.get(form.name);

      // A client can commit null, which is a value like any other.
      return JSON.stringify(
        held === undefined
          ? form.problem === null
            ? form.value
            : null
          : held.binding.value,
      );
    };

    /**
     * Runs an import or export form: an import binds the JSON its spool holds for the
     * handle, and an export captures what the session serialized, whose receipt becomes
     * the execution's output.
     */
    const transfer = Effect.fnUntraced(function* (
      cell: C,
      form: Exclude<Graph.Form, { kind: "live" }>,
      executionId: Protocol.ExecutionId,
      { runtime, token }: Work<C>,
    ) {
      const spool = options.spool;
      const running = runtime.session;

      if (running === null) {
        return cancelledRun.result;
      }

      if (spool === undefined) {
        return refused(
          "This host has no spool, so " + options.graph.transfer + " cannot run here",
        );
      }

      if (form.kind === "load") {
        if (form.handle === null) {
          return refused(
            "mori has not transferred " + form.name + " to " + options.kind,
          );
        }

        const text = yield* Effect.result(
          spool.load({ notebookId: ctx.notebookId, handle: form.handle }),
        );

        if (Result.isFailure(text)) {
          return refused(text.failure.message);
        }

        const { result } = yield* running.load({
          executionId,
          token,
          name: form.name,
          cell,
          text: text.success,
        });

        return result;
      }

      const { result } = yield* running.export({
        executionId,
        token,
        name: form.name,
        limit: spool.limit,
      });

      if (result.status !== "succeeded") {
        return result;
      }
      const request = { notebookId: ctx.notebookId, name: form.name };
      const capture =
        result.arrow && spool.captureTable
          ? spool.captureTable({ ...request, chunks: result.arrow })
          : result.json !== undefined
            ? spool.capture({ ...request, json: result.json })
            : undefined;
      if (!capture) {
        return refused("The spool cannot capture this table");
      }
      const receipt = yield* Effect.result(capture);

      return Result.isFailure(receipt)
        ? refused(receipt.failure.message)
        : { status: "succeeded" as const, output: receipt.success, variables: [] };
    });

    /** Completes a cell's execution, whose output replaces the cell's earlier one. */
    const complete = (
      cell: Document.Cell,
      executionId: Protocol.ExecutionId,
      dependsOn: Graph.Inputs,
      outcome: Protocol.ExecutionOutcome,
    ) => {
      report(Backend.Event.Completed({ executionId, dependsOn, outcome }));
      tables.completed(cell.id, executionId);
    };

    /** Puts the value of `live` where the namespace holds `name`, and says so. */
    const assign = Effect.fnUntraced(function* (
      runtime: Runtime<C>,
      name: string,
      { binding: { value }, cell }: Live<C>,
    ) {
      // The namespace changes before the revision does, so a cell that runs in between
      // can look outdated, and none looks current with the earlier value.
      yield* runtime.session?.assign(name, JSON.stringify(value), cell) ?? Effect.void;

      if (!runtime.results.update(name)) {
        return false;
      }
      report(
        Backend.Event.VariableUpdated({
          runtimeId: runtime.id,
          name,
          preview: typeof value === "string" ? value : JSON.stringify(value),
        }),
      );

      return true;
    });

    /** Evaluates a cell whose start the run reported. */
    const evaluate = Effect.fnUntraced(function* (
      cell: Document.Cell,
      executionId: Protocol.ExecutionId,
      graph: Graph.Graph<C>,
      work: Work<C>,
    ) {
      const { runtime, token } = work;
      const { results } = runtime;
      const parsed = graph.sources.get(cell.id);
      const refs = graph.cells[cell.id]?.refs ?? [];
      const dependsOn = results.inputs(refs);
      const blocked = Graph.blocking(graph.cells[cell.id]);

      if (blocked !== undefined || parsed === undefined) {
        complete(
          cell,
          executionId,
          dependsOn,
          Graph.diagnosed(blocked ?? unparsed("The cell does not parse")),
        );

        return "failed" as const;
      }

      const { form } = parsed;
      const running = runtime.session;
      let result: Cells.Result;
      let changed: ReadonlyArray<Graph.Declared> = [];

      if (running === null) {
        result = cancelledRun.result;
      } else if (form === null) {
        const lives = parsed.lives ?? [];
        const texts = () =>
          new Map(lives.map((live) => [live.name, liveText(runtime, live)] as const));
        const held = texts();

        ({ result } = yield* running.run({
          executionId,
          id: cell.id,
          token,
          code: cell.code,
          cell: parsed,
          label: label(cell),
          inputs: refs.filter((name) => results.revision(name) !== undefined),
          outputs: parsed.defs,
          track: [],
          live: held,
        }));
        // A client can commit another value while the code runs, which no name holds yet.
        // Code that only declares it gets the value once its names are bound. Code that
        // reads it runs again as an execution of its own.
        const now = texts();

        changed =
          result.status === "succeeded"
            ? lives.filter(({ name }) => now.get(name) !== held.get(name))
            : [];
        const late = changed.find(({ read }) => read);

        if (late !== undefined && options.onCellChange === "autorun") {
          forkDetach(rerun(runtime, late.name));
        }
      } else if (form.kind === "live") {
        let loaded: string;

        // A client can commit another value while the session loads one, which no name
        // holds yet, so the cell loads again. Nothing yields between the last comparison
        // and the binding, and a commit after it assigns the bound name.
        do {
          loaded = liveText(runtime, form);
          ({ result } = yield* running.load({
            executionId,
            token,
            name: form.name,
            cell: parsed,
            text: loaded,
          }));
        } while (result.status === "succeeded" && liveText(runtime, form) !== loaded);
      } else {
        result = yield* transfer(parsed, form, executionId, work);
      }

      switch (result.status) {
        case "succeeded": {
          display(work.runId, cell.id, executionId, result);

          for (const variable of result.variables) {
            results.bind(variable.name, cell, executionId);
            report(Backend.Event.VariableBound({ executionId, ...variable }));
          }
          for (const { name, read } of changed) {
            const live = runtime.live.get(name);

            if (!read && live !== undefined) {
              yield* assign(runtime, name, live);
            }
          }

          results.succeed(cell, dependsOn);
          break;
        }
        case "failed":
          complete(
            cell,
            executionId,
            dependsOn,
            thrown(result, parsed.form === null ? "exception" : "transfer"),
          );

          return result.status;
        case "cancelled":
          break;
      }
      complete(cell, executionId, dependsOn, { kind: result.status });

      return result.status;
    });

    const runCells = Effect.fnUntraced(function* (run: Backend.CellRun, work: Work<C>) {
      const { runtime } = work;
      const { results } = runtime;

      seen(run.document);
      yield* refine(run.document);
      const graph = analyze(run.document);

      yield* prune(runtime, run.document, graph);
      const cells = Graph.plan(run, graph, results, options.onCellChange);
      const executions = cells.map((cell) => ({
        id: Ids.execution(),
        cellId: cell.id,
        codeFingerprint: cell.code_fingerprint,
      }));
      const rebound = new Set(
        cells.flatMap(({ id }) => {
          const parsed = graph.sources.get(id);

          return parsed === undefined || Graph.blocking(graph.cells[id]) !== undefined
            ? []
            : parsed.defs.filter(
                (name) => !Graph.livesOf(parsed).some((live) => live.name === name),
              );
        }),
      );

      // The executions of the cells a run plans retire, so their names leave the
      // namespace, and a name bound by other code is no live value from here on.
      yield* forget(runtime, results.release(new Set(cells.map((cell) => cell.id))));
      retire(runtime, (_value, name) => rebound.has(name));
      report(Backend.Event.Planned({ runId: run.runId, executions }));
      yield* (
        runtime.session?.plan?.(
          partsOf(run.document),
          cells.map(({ id }) => id),
        ) ?? Effect.void
      );
      const ended = new Map<string, Graph.Skip>();
      let outcome: Runner.Outcome = "succeeded";

      for (const [index, cell] of cells.entries()) {
        const executionId = executions[index]?.id;

        if (executionId === undefined) {
          continue;
        }

        // From this check to the report of the cell's skip or start nothing yields, so
        // a cancellation either comes first and the cell neither skips nor starts, or
        // finds that reported.
        if (work.signal.aborted) {
          return "cancelled" as const;
        }

        const analysis = graph.cells[cell.id];
        const skip = Graph.skip(cell, analysis, ended);

        if (skip !== undefined) {
          ended.set(cell.id, skip);
          complete(
            cell,
            executionId,
            results.inputs(analysis?.refs ?? []),
            Graph.skipped(skip, cell.id),
          );
          continue;
        }

        report(Backend.Event.Started({ executionId }));

        const status = yield* evaluate(cell, executionId, graph, work);

        if (status === "cancelled") {
          return status;
        }

        if (status === "failed") {
          outcome = "failed";
          ended.set(cell.id, { reason: "upstream-failed", cause: cell.id });
        }
      }

      return outcome;
    });

    const execute = Effect.fnUntraced(function* (run: Backend.CodeRun, work: Work<C>) {
      const { runtime } = work;
      const { results } = runtime;
      const executionId = Ids.execution();
      const parsed = options.parse(run.code);

      // The scratch run holds the namespace, so a cell deleted during an earlier run
      // has its names forgotten now.
      yield* prune(runtime, committed);
      report(
        Backend.Event.Planned({
          runId: run.runId,
          executions: [
            {
              id: executionId,
              cellId: null,
              codeFingerprint: Protocol.Schemas.CodeFingerprint.make(
                options.fingerprint(run.code),
              ),
            },
          ],
        }),
      );

      if (work.signal.aborted) {
        return "cancelled" as const;
      }

      report(Backend.Event.Started({ executionId }));

      if (parsed.error !== null) {
        report(
          Backend.Event.Completed({
            executionId,
            outcome: Graph.diagnosed(parsed.error),
          }),
        );

        return "failed" as const;
      }

      // Assigned names start from the namespace too, so `a += 1` reads the value of `a`.
      const inputs = [
        ...new Set([
          ...parsed.reads,
          ...(parsed.calls ?? []),
          ...(parsed.assigned ?? []),
        ]),
      ].filter((name) => results.revision(name) !== undefined);
      const running = runtime.session;
      const { result, updated } = running
        ? yield* running.run({
            executionId,
            id: null,
            token: work.token,
            code: run.code,
            cell: parsed,
            label: "scratch",
            inputs,
            outputs: [],
            track: inputs,
            live: new Map(),
          })
        : cancelledRun;

      for (const variable of updated) {
        if (results.update(variable.name)) {
          report(Backend.Event.VariableUpdated({ runtimeId: runtime.id, ...variable }));
        }
      }

      if (result.status === "succeeded") {
        display(run.runId, null, executionId, result);
      }

      report(
        Backend.Event.Completed({
          executionId,
          outcome:
            result.status === "failed" ? thrown(result) : { kind: result.status },
        }),
      );

      return result.status;
    });

    /** Hands a run to the runner under a token of its own. */
    const accept = (
      runId: Protocol.RunId,
      work: (work: Work<C>) => Effect.Effect<Runner.Outcome>,
    ) =>
      Effect.suspend(() => {
        const own = ++token;
        const runtime = current;

        return runner.accept(runId, (signal) =>
          // The runtime can end on its own as the notebook hands it a run.
          runtime === null
            ? Effect.succeed("cancelled")
            : work({ runId, runtime, token: own, signal }),
        );
      });

    // A run that is asked to end goes on until its session let go of the execution.
    const interrupt = Effect.suspend(() => {
      runner.active()?.controller.abort();

      return current?.session?.interrupt ?? Effect.void;
    });

    const cancel = (runId: Protocol.RunId) =>
      Effect.suspend(() => {
        const active = runner.active();

        if (active?.runId !== runId) {
          return Effect.void;
        }
        active.controller.abort();

        return current?.session?.cancel?.(token) ?? Effect.void;
      });

    yield* Effect.addFinalizer(() =>
      Effect.suspend(shutdown).pipe(Effect.ensuring(Effect.sync(tables.clear))),
    );

    /** Starts the session of `runtime` and reports it running, unless it ends first. */
    const launch = (runtime: Runtime<C>, graph: Graph.Graph<C>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const opened = yield* Scope.make();
          const started = yield* Effect.suspend(() =>
            options.launch({ cells: graph.sources, ...handlers(runtime) }),
          ).pipe(Scope.provide(opened), restore, Effect.exit);

          if (current !== runtime) {
            yield* Scope.close(opened, Exit.void);

            return;
          }

          if (Exit.isFailure(started)) {
            const error = Cause.squash(started.cause);

            current = null;
            yield* Scope.close(opened, Exit.void);

            if (Cause.hasDies(started.cause)) {
              yield* Effect.logError("mori.runtime.launch_died", started.cause);
            }
            report(
              Backend.Event.Exited({
                runtimeId: runtime.id,
                reason: error instanceof Error ? error.message : String(error),
              }),
            );

            return;
          }
          runtime.session = started.value;
          runtime.scope = opened;
          report(
            Backend.Event.Running({
              runtimeId: runtime.id,
              version: started.value.version,
              // A cell deleted during the launch took its live value along.
              bindings: [...runtime.live.values()].map(({ binding }) => binding),
            }),
          );
        }),
      );

    /**
     * Has the notebook run the cells that read `name`, whose value a client changed.
     *
     * The notebook declines a run for a document an edit has replaced meanwhile, and the
     * edit runs nothing, so the readers are then found in the document it left.
     */
    const rerun = (runtime: Runtime<C>, name: string): Effect.Effect<void> =>
      Effect.suspend(() => {
        const document = ctx.currentDocument?.() ?? committed;
        const graph = analyze(document);
        const declared = runtime.live.get(name);
        const readers = [...document.cells.values()].flatMap((cell) =>
          graph.cells[cell.id]?.refs.includes(name) ||
          (declared?.read === true && declared.cellId === cell.id)
            ? [cell.id]
            : [],
        );

        return ctx.schedule === undefined || current !== runtime
          ? Effect.void
          : Effect.flatMap(
              ctx.schedule(runtime.id, document.version, readers),
              (scheduled) =>
                scheduled === null &&
                ctx.currentDocument?.().version !== document.version
                  ? rerun(runtime, name)
                  : Effect.void,
            );
      });

    const backend: Backend.Backend = {
      queryRelation: tables.query,
      prepare: () => Effect.void,
      start: (runtimeId) =>
        Effect.suspend(() => {
          const live: Runtime<C>["live"] = new Map();
          const runtime: Runtime<C> = {
            id: runtimeId,
            results: new Graph.Results(),
            live,
            session: null,
            scope: null,
            launching: null,
          };
          const graph = analyze(ctx.currentDocument?.() ?? committed);

          for (const [id, parsed] of graph.sources) {
            if (Graph.blocking(graph.cells[id]) !== undefined) {
              continue;
            }
            for (const form of Graph.livesOf(parsed)) {
              if (form.problem === null) {
                live.set(form.name, {
                  binding: declarationOf(form),
                  read: form.read,
                  cellId: id,
                  cell: parsed,
                });
              }
            }
          }

          current = runtime;

          return launch(runtime, graph).pipe(
            Effect.forkIn(scope),
            Effect.flatMap((fiber) =>
              Effect.sync(() => {
                runtime.launching = fiber;
              }),
            ),
          );
        }),
      commitBinding: (id, value) =>
        Effect.gen(function* () {
          const runtime = current;
          const held = runtime?.live.get(id);

          if (runtime === null || held === undefined) {
            return yield* new Protocol.Problems.NotFoundProblem({
              detail: `The runtime has no live value ${id}`,
            });
          }
          if (!Bindings.accepts(held.binding.control, value)) {
            return yield* new Protocol.Problems.InvalidRequestProblem({
              detail: `The live value ${id} does not accept this value`,
            });
          }
          const { results, session } = runtime;

          runtime.live.set(id, { ...held, binding: { ...held.binding, value } });

          if (session === null || results.revision(id) === undefined) {
            return;
          }
          if (
            !(yield* assign(runtime, id, {
              ...held,
              binding: { ...held.binding, value },
            }))
          ) {
            return;
          }

          // Under `lazy`, an owner such as a composite host runs the readers itself.
          if (options.onCellChange === "autorun") {
            yield* rerun(runtime, id);
          }
        }),
      syntax: options.syntax,
      readValue: (name, revision, accept) =>
        Effect.suspend(() =>
          current !== null &&
          current.session !== null &&
          Graph.sameRevision(current.results.revision(name), revision)
            ? current.session.read(name, revision, accept)
            : Effect.succeed(null),
        ),
      stop: (runtimeId) =>
        Effect.suspend(() =>
          // The runtime ends within the call, and its run lets go before the report.
          shutdown().pipe(
            Effect.andThen(
              runner.whenIdle(
                Effect.sync(() => report(Backend.Event.Stopped({ runtimeId }))),
              ),
            ),
            Effect.forkIn(scope),
            Effect.asVoid,
          ),
        ),
      runCells: (run) => accept(run.runId, (work) => runCells(run, work)),
      execute: (run) => accept(run.runId, (work) => execute(run, work)),
      cancel,
      interrupt,
      replyInput: (inputId) =>
        Effect.fail(
          new Protocol.Problems.NotFoundProblem({ detail: `No input ${inputId}` }),
        ),
      forget: tables.forget,
      analyze: (document) =>
        Effect.suspend(() => {
          seen(document);

          return refine(document).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                const graph = analyze(document);

                return pruneDeleted.pipe(Effect.as(graph.cells));
              }),
            ),
          );
        }),
      save: options.save,
    };

    return backend;
  });
