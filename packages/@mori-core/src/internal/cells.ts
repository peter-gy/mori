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
import { Effect, Exit, Fiber, FiberSet, Result, Scope } from "effect";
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
interface Work {
  readonly runId: Protocol.RunId;
  /** What the session cancels the run's executions by. */
  readonly token: number;
  /** Aborts once the run was cancelled or interrupted, or its runtime stops. */
  readonly signal: AbortSignal;
}

/** A value the runtime declared as a binding, which clients may change. */
interface Live<C> {
  readonly binding: Pick<Bindings.Binding, "id" | "value" | "control">;
  /** The cell that declares it. */
  readonly cellId: string;
  readonly cell: C;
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
  readonly launch: Cells.Spec<C>["launch"];
  readonly fingerprint: (code: string) => string;
  readonly onCellChange: "autorun" | "lazy";
  readonly save?: Backend.Backend["save"];
  /** Where import and export forms reach values another engine owns. */
  readonly spool?: Transfer.Spool | undefined;
}

const label = (cell: Document.Cell) => (cell.name === "_" ? cell.id : cell.name);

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
    const analyze = (document: Document.State) =>
      Graph.analyze(document, options.parse, {
        ...options.graph,
        spool: options.spool !== undefined,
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
    const results = new Graph.Results();
    const tables = Retained.make();
    /** The live values the runtime declared when it started, with their current values. */
    const live = new Map<string, Live<C>>();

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
    let session: Cells.Session<C> | null = null;
    /** The scope the session lives in, closed when its runtime ends. */
    let sessionScope: Scope.Closeable | null = null;
    /** The runtime the session serves, whose namespace variable reports describe. */
    let current: Protocol.RuntimeId | null = null;
    /** The token of the run accepted last. */
    let token = 0;
    /** Counts launches and stops, so a launch or session of an ended runtime is ignored. */
    let generation = 0;
    let launching: Fiber.Fiber<void> | null = null;
    /** The latest revision of the document that a run or an analysis came with. */
    let committed = ctx.document;

    // A run can arrive before the analysis of its revision, and the analysis after it.
    const seen = (document: Document.State) => {
      if (document.version >= committed.version) {
        committed = document;
      }
    };

    const forgetAll = () => {
      results.clear();
      live.clear();
    };

    /** Removes `names` from the namespace of the session, if one runs. */
    const forget = (names: ReadonlyArray<string>) =>
      names.length > 0 && session !== null ? session.forget(names) : Effect.void;

    const detaching = yield* FiberSet.make<void>();
    const forkDetach = yield* FiberSet.runtime(detaching)();

    /** Detaches the session at once and answers the effect that ends it. */
    const detach = () => {
      const ending = sessionScope;

      session = null;
      sessionScope = null;

      return ending === null ? Effect.void : Scope.close(ending, Exit.void);
    };

    const handlers = (runtimeId: Protocol.RuntimeId, launch: number) => ({
      console: (executionId: string, stream: "stdout" | "stderr", text: string) =>
        report(
          Backend.Event.ConsoleAppended({
            executionId: Protocol.Schemas.ExecutionId.make(executionId),
            content: { kind: "text", stream, text },
          }),
        ),
      reset: (reason: string) => {
        if (launch !== generation) {
          return;
        }

        generation++;
        forkDetach(detach());
        forgetAll();
        report(Backend.Event.Reset({ runtimeId, reason }));
      },
      exit: (reason: string) => {
        if (launch !== generation) {
          return;
        }

        generation++;
        forkDetach(detach());
        forgetAll();
        report(Backend.Event.Exited({ runtimeId, reason }));
      },
    });

    /** Drops the live values that `leaves` picks, so no client can change them. */
    const retire = (leaves: (value: Live<C>, name: string) => boolean) => {
      for (const [name, value] of live) {
        if (leaves(value, name)) {
          live.delete(name);

          if (current !== null) {
            report(Backend.Event.BindingRemoved({ runtimeId: current, id: name }));
          }
        }
      }
    };

    /**
     * Forgets the names and live values whose cell left `document` or, given its `graph`,
     * no longer defines them.
     */
    const prune = (document: Document.State, graph?: Graph.Graph<C>) =>
      Effect.suspend(() => {
        const gone = results.prune(document, graph);

        for (const name of gone) {
          if (current !== null) {
            report(Backend.Event.VariableUnbound({ runtimeId: current, name }));
          }
        }
        retire(
          ({ cellId }, name) =>
            !document.cells.has(cellId) ||
            (graph !== undefined && !(graph.cells[cellId]?.defs ?? []).includes(name)),
        );

        return forget(gone);
      });

    /** Forgets what deleted cells bound, unless a run is using the namespace. */
    const pruneDeleted = Effect.suspend(() =>
      runner.active() === null ? prune(committed) : Effect.void,
    );

    const runner: Runner.Runner = yield* Runner.make({
      report: ctx.report,
      released: pruneDeleted,
    });

    /** The JSON a live cell binds: what its binding holds, or else what its code says. */
    const liveText = (form: Extract<Graph.Form, { kind: "live" }>) =>
      JSON.stringify(
        live.get(form.name)?.binding.value ??
          (form.problem === null ? form.value : null),
      );

    /**
     * Runs an import or export form: an import binds the JSON its spool holds for the
     * handle, and an export captures what the session serialized, whose receipt becomes
     * the execution's output.
     */
    const transfer = Effect.fnUntraced(function* (
      cell: C,
      form: Exclude<Graph.Form, { kind: "live" }>,
      executionId: Protocol.ExecutionId,
      token: number,
    ) {
      const spool = options.spool;
      const running = session;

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

    /** Evaluates a cell whose start the run reported. */
    const evaluate = Effect.fnUntraced(function* (
      cell: Document.Cell,
      executionId: Protocol.ExecutionId,
      graph: Graph.Graph<C>,
      work: Work,
    ) {
      const { token } = work;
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
      const running = session;
      let result: Cells.Result;

      if (running === null) {
        result = cancelledRun.result;
      } else if (form === null) {
        ({ result } = yield* running.run({
          executionId,
          token,
          code: cell.code,
          cell: parsed,
          label: label(cell),
          inputs: refs.filter((name) => results.revision(name) !== undefined),
          outputs: parsed.defs,
          track: [],
        }));
      } else if (form.kind === "live") {
        let loaded: string;

        // A client can commit another value while the session loads one, which no name
        // holds yet, so the cell loads again. Nothing yields between the last comparison
        // and the binding, and a commit after it assigns the bound name.
        do {
          loaded = liveText(form);
          ({ result } = yield* running.load({
            executionId,
            token,
            name: form.name,
            cell: parsed,
            text: loaded,
          }));
        } while (result.status === "succeeded" && liveText(form) !== loaded);
      } else {
        result = yield* transfer(parsed, form, executionId, token);
      }

      switch (result.status) {
        case "succeeded": {
          display(work.runId, cell.id, executionId, result);

          for (const variable of result.variables) {
            results.bind(variable.name, cell, executionId);
            report(Backend.Event.VariableBound({ executionId, ...variable }));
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

    const runCells = Effect.fnUntraced(function* (run: Backend.CellRun, work: Work) {
      const graph = analyze(run.document);

      seen(run.document);
      yield* prune(run.document, graph);
      const cells = Graph.plan(run, graph, results, options.onCellChange);
      const executions = cells.map((cell) => ({
        id: Ids.execution(),
        cellId: cell.id,
        codeFingerprint: cell.code_fingerprint,
      }));
      const rebound = new Set(
        cells.flatMap(({ id }) => {
          const parsed = graph.sources.get(id);

          return parsed === undefined ||
            parsed.form?.kind === "live" ||
            Graph.blocking(graph.cells[id]) !== undefined
            ? []
            : parsed.defs;
        }),
      );

      // The executions of the cells a run plans retire, so their names leave the
      // namespace, and a name bound by other code is no live value from here on.
      yield* forget(results.release(new Set(cells.map((cell) => cell.id))));
      retire((_value, name) => rebound.has(name));
      report(Backend.Event.Planned({ runId: run.runId, executions }));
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

    const execute = Effect.fnUntraced(function* (run: Backend.CodeRun, work: Work) {
      const executionId = Ids.execution();
      const parsed = options.parse(run.code);

      // The scratch run holds the namespace, so a cell deleted during an earlier run
      // has its names forgotten now.
      yield* prune(committed);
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
      const running = session;
      const { result, updated } = running
        ? yield* running.run({
            executionId,
            token: work.token,
            code: run.code,
            cell: parsed,
            label: "scratch",
            inputs,
            outputs: [],
            track: inputs,
          })
        : cancelledRun;

      for (const variable of updated) {
        if (current !== null && results.update(variable.name)) {
          report(Backend.Event.VariableUpdated({ runtimeId: current, ...variable }));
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
      work: (work: Work) => Effect.Effect<Runner.Outcome>,
    ) =>
      Effect.suspend(() => {
        const own = ++token;

        return runner.accept(runId, (signal) => work({ runId, token: own, signal }));
      });

    // A run that is asked to end goes on until its session let go of the execution.
    const interrupt = Effect.suspend(() => {
      runner.active()?.controller.abort();

      return session?.interrupt ?? Effect.void;
    });

    const cancel = (runId: Protocol.RunId) =>
      Effect.suspend(() => {
        const active = runner.active();

        if (active?.runId !== runId) {
          return Effect.void;
        }
        active.controller.abort();

        return session?.cancel?.(token) ?? Effect.void;
      });

    /** Ends the runtime's launch and session, whichever exist. */
    const shutdown = Effect.suspend(() => {
      const launch = launching;

      generation++;
      launching = null;

      return (launch === null ? Effect.void : Fiber.interrupt(launch)).pipe(
        Effect.andThen(Effect.suspend(detach)),
        Effect.andThen(FiberSet.awaitEmpty(detaching)),
      );
    });

    yield* Effect.addFinalizer(() =>
      shutdown.pipe(Effect.ensuring(Effect.sync(tables.clear))),
    );

    /** Starts the session of `runtimeId` and reports it running, unless it ends first. */
    const launch = (
      runtimeId: Protocol.RuntimeId,
      generationOf: number,
      graph: Graph.Graph<C>,
    ) =>
      Effect.gen(function* () {
        const opened = yield* Scope.make();
        const started = yield* options
          .launch({ cells: graph.sources, ...handlers(runtimeId, generationOf) })
          .pipe(Scope.provide(opened), Effect.result);

        if (Result.isFailure(started)) {
          yield* Scope.close(opened, Exit.void);

          if (generationOf === generation) {
            report(
              Backend.Event.Exited({ runtimeId, reason: started.failure.message }),
            );
          }

          return;
        }

        if (generationOf !== generation) {
          yield* Scope.close(opened, Exit.void);

          return;
        }

        session = started.success;
        sessionScope = opened;
        report(
          Backend.Event.Running({
            runtimeId,
            version: started.success.version,
            // A cell deleted during the launch took its live value along.
            bindings: [...live.values()].map(({ binding }) => binding),
          }),
        );
      }).pipe(Effect.uninterruptible);

    const backend: Backend.Backend = {
      queryRelation: tables.query,
      prepare: () => Effect.void,
      start: (runtimeId) =>
        Effect.suspend(() => {
          const launchOf = ++generation;

          current = runtimeId;
          live.clear();

          const graph = analyze(ctx.currentDocument?.() ?? committed);

          for (const [id, parsed] of graph.sources) {
            const form = parsed.form;

            if (
              form?.kind === "live" &&
              form.problem === null &&
              Graph.blocking(graph.cells[id]) === undefined
            ) {
              live.set(form.name, {
                binding: { id: form.name, value: form.value, control: form.control },
                cellId: id,
                cell: parsed,
              });
            }
          }

          return launch(runtimeId, launchOf, graph).pipe(
            Effect.forkIn(scope),
            Effect.flatMap((fiber) =>
              Effect.sync(() => {
                launching = fiber;
              }),
            ),
          );
        }),
      commitBinding: (id, value) =>
        Effect.gen(function* () {
          const held = live.get(id);

          if (held === undefined) {
            return yield* new Protocol.Problems.NotFoundProblem({
              detail: `The runtime has no live value ${id}`,
            });
          }
          if (!Bindings.accepts(held.binding.control, value)) {
            return yield* new Protocol.Problems.InvalidRequestProblem({
              detail: `The live value ${id} does not accept this value`,
            });
          }
          live.set(id, { ...held, binding: { ...held.binding, value } });
          const running = session;

          if (running === null || current === null || !results.update(id)) {
            return;
          }
          yield* running.assign(id, JSON.stringify(value), held.cell);
          report(
            Backend.Event.VariableUpdated({
              runtimeId: current,
              name: id,
              preview: typeof value === "string" ? value : JSON.stringify(value),
            }),
          );

          // Under `lazy`, an owner such as a composite host runs the readers itself.
          if (options.onCellChange !== "autorun" || ctx.schedule === undefined) {
            return;
          }
          const document = ctx.currentDocument?.() ?? committed;
          const graph = analyze(document);
          const readers = [...document.cells.values()].flatMap((cell) =>
            graph.cells[cell.id]?.refs.includes(id) ? [cell.id] : [],
          );

          yield* ctx.schedule(current, document.etag, readers);
        }),
      syntax: options.syntax,
      readValue: (name, revision, accept) =>
        Effect.suspend(() => {
          return session !== null &&
            Graph.sameRevision(results.revision(name), revision)
            ? session.read(name, revision, accept)
            : Effect.succeed(null);
        }),
      stop: (runtimeId) =>
        Effect.suspend(() => {
          // The launch in progress sees the new generation and ends its session.
          generation++;

          runner.active()?.controller.abort();

          return Effect.gen(function* () {
            yield* shutdown;
            yield* runner.whenIdle(Effect.sync(forgetAll));
            report(Backend.Event.Stopped({ runtimeId }));
          }).pipe(Effect.forkIn(scope), Effect.asVoid);
        }),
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
          const graph = analyze(document);

          seen(document);

          return pruneDeleted.pipe(Effect.as(graph.cells));
        }),
      save: options.save,
    };

    return backend;
  });
