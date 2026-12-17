/**
 * The backend of one document of a `Cells` engine: plans runs and evaluates them in
 * the engine's session.
 *
 * `Cells.ts` describes what a run evaluates and when a result is current.
 *
 * @module
 */
import type * as Rows from "@mori/relations";
import * as RelationQuery from "@mori/relations/Query";
import * as Bindings from "@mori/protocol/Bindings";
import type * as Syntax from "@mori/protocol/Syntax";
import { Effect, Exit, Fiber, FiberSet, Result, Scope, Semaphore } from "effect";
import * as Backend from "../Backend.ts";
import type * as Cells from "../Cells.ts";
import type * as Document from "../Document.ts";
import * as Graph from "../Graph.ts";
import * as Ids from "../Ids.ts";
import * as Protocol from "../Protocol.ts";
import type * as Transfer from "../Transfer.ts";

/** The run an execution belongs to, by the token the session cancels it with. */
interface Active {
  readonly runId: Protocol.RunId;
  readonly token: number;
  aborted: boolean;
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

/** The inputs a cell's last successful execution read, to tell whether it is current. */
interface Held {
  readonly fingerprint: string;
  readonly inputs: Readonly<Record<string, Protocol.Revision | null>>;
}

interface Skip {
  readonly reason: "upstream-failed" | "disabled";
  readonly cause: Protocol.CellId;
}

const same = (a: Protocol.Revision | null | undefined, b: Protocol.Revision | null) =>
  (a ?? null) === null
    ? b === null
    : b !== null && a?.execution_id === b.execution_id && a.update === b.update;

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

/** A failed outcome for a diagnostic that keeps a cell from running. */
const diagnosed = (diagnostic: Graph.Diagnostic): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: { ...diagnostic, name: null, traceback: null },
});

/** Builds the backend of one document. */
export const make = <C extends Cells.Cell>(options: Options<C>): Backend.Make =>
  Effect.fnUntraced(function* (ctx) {
    const scope = yield* Scope.Scope;
    const permit = yield* Semaphore.make(1);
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
    /** Which cell's execution bound each name in the session's namespace. */
    const owners = new Map<string, Protocol.CellId>();
    const revisions = new Map<string, Protocol.Revision>();
    const results = new Map<string, Held>();
    /** The live values the runtime declared when it started, with their current values. */
    const live = new Map<
      string,
      {
        readonly binding: Pick<Bindings.Binding, "id" | "value" | "control">;
        readonly cell: C;
      }
    >();
    const relations = new Map<string, { runId: string; rows: Rows.Snapshot }>();

    const display = (
      runId: Protocol.RunId,
      executionId: Protocol.ExecutionId,
      result: Extract<Cells.Result, { status: "succeeded" }>,
    ) => {
      if (result.rows) {
        relations.set(executionId, { runId, rows: result.rows });
      }
      if (result.output !== null || result.rows) {
        report(
          Backend.Event.OutputDisplayed({
            executionId,
            media: result.output,
            relation: result.rows && {
              revision: executionId,
              columns: result.rows.columns,
              rows: result.rows.data.length,
            },
          }),
        );
      }
    };
    let session: Cells.Session<C> | null = null;
    /** The scope the session lives in, closed when its runtime ends. */
    let sessionScope: Scope.Closeable | null = null;
    /** The runtime the session serves, whose namespace variable reports describe. */
    let current: Protocol.RuntimeId | null = null;
    let active: Active | null = null;
    let tokens = 0;
    /** Counts launches and stops, so a launch or session of an ended runtime is ignored. */
    let generation = 0;
    let launching: Fiber.Fiber<void> | null = null;
    /** The latest revision the document analyzed. */
    let committed = ctx.document;

    const forgetAll = () => {
      owners.clear();
      revisions.clear();
      results.clear();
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

        forkDetach(detach());
        forgetAll();
        report(Backend.Event.Reset({ runtimeId, reason }));
      },
      exit: (reason: string) => {
        if (launch !== generation) {
          return;
        }

        forkDetach(detach());
        forgetAll();
        report(Backend.Event.Exited({ runtimeId, reason }));
      },
    });

    /**
     * Whether a cell's last result still holds for `document` once the run evaluates
     * the cells in `rerun`, which `rerun` may gain ancestors as the plan grows.
     */
    const currency = (
      document: Document.State,
      graph: Graph.Graph<C>,
      rerun: ReadonlySet<string>,
    ) => {
      const memo = new Map<string, boolean>();

      const isCurrent = (id: string): boolean => {
        const known = memo.get(id);

        if (known !== undefined) {
          return known;
        }

        memo.set(id, false);
        const cell = document.cells.get(id);
        const last = results.get(id);
        const analysis = graph.cells[id];
        const refs = analysis?.refs ?? [];
        const valid =
          !rerun.has(id) &&
          cell !== undefined &&
          last !== undefined &&
          analysis !== undefined &&
          !cell.config.disabled &&
          Graph.blocking(analysis) === undefined &&
          last.fingerprint === cell.code_fingerprint &&
          Object.keys(last.inputs).length === refs.length &&
          refs.every(
            (name) =>
              Object.hasOwn(last.inputs, name) &&
              same(revisions.get(name), last.inputs[name] ?? null),
          ) &&
          analysis.defs.every((name) => owners.get(name) === id) &&
          (analysis.parents ?? []).every(isCurrent);

        memo.set(id, valid);

        return valid;
      };

      return isCurrent;
    };

    /** The cells a run evaluates, in order. */
    const plan = (run: Backend.CellRun, graph: Graph.Graph<C>) => {
      const selected = new Set<string>(run.cellIds);

      if (options.onCellChange === "autorun") {
        for (const id of Graph.descendants(graph, run.cellIds)) {
          selected.add(id);
        }
      }

      // An ancestor that reads from a selected cell is not current, so it joins the
      // plan as well, and the memo stays valid because only stale cells join.
      const isCurrent = currency(run.document, graph, selected);

      for (const id of selected) {
        for (const parent of graph.cells[id]?.parents ?? []) {
          if (!isCurrent(parent)) {
            selected.add(parent);
          }
        }
      }

      return Graph.topological(graph, selected, [...run.document.cells.keys()]).flatMap(
        (id) => run.document.cells.get(id) ?? [],
      );
    };

    /** Forgets names whose cell left `document` or, per `defines`, no longer defines them. */
    const prune = (
      document: Document.State,
      defines: (owner: Protocol.CellId, name: string) => boolean,
    ) =>
      Effect.suspend(() => {
        const gone = [...owners].flatMap(([name, owner]) =>
          document.cells.has(owner) && defines(owner, name) ? [] : [name],
        );

        for (const name of gone) {
          owners.delete(name);
          revisions.delete(name);

          if (current !== null) {
            report(Backend.Event.VariableUnbound({ runtimeId: current, name }));
          }
        }

        for (const id of results.keys()) {
          if (!document.cells.has(id)) {
            results.delete(id);
          }
        }

        return forget(gone);
      });

    /** Forgets the names of deleted cells, unless a run is using the namespace. */
    const pruneDeleted = Effect.suspend(() =>
      active === null ? prune(committed, () => true) : Effect.void,
    );

    /** Takes the names planned cells bound out of the namespace, as their executions retire. */
    const release = (cellIds: ReadonlySet<string>) =>
      Effect.suspend(() => {
        const names = [...owners].flatMap(([name, owner]) =>
          cellIds.has(owner) ? [name] : [],
        );

        for (const name of names) {
          owners.delete(name);
          revisions.delete(name);
        }

        for (const id of cellIds) {
          results.delete(id);
        }

        return forget(names);
      });

    /**
     * Runs a cell form: an import binds the JSON its spool holds for the handle, an
     * export captures what the session serialized, whose receipt becomes the
     * execution's output, and a live value binds the value its binding holds.
     */
    const transfer = Effect.fnUntraced(function* (
      cell: C,
      form: Graph.Form,
      executionId: Protocol.ExecutionId,
      token: number,
    ) {
      const spool = options.spool;
      const running = session;

      if (running === null) {
        return cancelledRun.result;
      }

      if (form.kind === "live") {
        if (form.problem !== null) {
          return refused(form.problem);
        }
        const { result } = yield* running.load({
          executionId,
          token,
          name: form.name,
          cell,
          text: JSON.stringify(live.get(form.name)?.binding.value ?? form.value),
        });

        return result;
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

    /** Evaluates a cell whose start the run reported. */
    const evaluate = Effect.fnUntraced(function* (
      cell: Document.Cell,
      executionId: Protocol.ExecutionId,
      graph: Graph.Graph<C>,
      state: Active,
    ) {
      const token = state.token;
      const analysis = graph.cells[cell.id];
      const parsed = graph.sources.get(cell.id);
      const refs = analysis?.refs ?? [];
      const dependsOn = Object.fromEntries(
        refs.map((name) => [name, revisions.get(name) ?? null]),
      );
      const blocked = Graph.blocking(analysis);

      if (blocked !== undefined || parsed === undefined) {
        report(
          Backend.Event.Completed({
            executionId,
            dependsOn,
            outcome: diagnosed(
              blocked ?? parsed?.error ?? unparsed("The cell does not parse"),
            ),
          }),
        );

        return "failed" as const;
      }

      const running = session;
      const result =
        parsed.form !== null
          ? yield* transfer(parsed, parsed.form, executionId, token)
          : running === null
            ? cancelledRun.result
            : (yield* running.run({
                executionId,
                token,
                code: cell.code,
                cell: parsed,
                label: label(cell),
                inputs: refs.filter((name) => owners.has(name)),
                outputs: parsed.defs,
                track: [],
              })).result;

      switch (result.status) {
        case "succeeded": {
          display(state.runId, executionId, result);

          for (const variable of result.variables) {
            owners.set(variable.name, cell.id);
            revisions.set(variable.name, { execution_id: executionId, update: 0 });
            report(Backend.Event.VariableBound({ executionId, ...variable }));
          }

          results.set(cell.id, {
            fingerprint: cell.code_fingerprint,
            inputs: dependsOn,
          });
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: { kind: "succeeded" },
            }),
          );

          return "succeeded" as const;
        }
        case "failed":
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: thrown(result, parsed.form === null ? "exception" : "transfer"),
            }),
          );

          return "failed" as const;
        case "cancelled":
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: { kind: "cancelled" },
            }),
          );

          return "cancelled" as const;
      }
    });

    const runCells = Effect.fnUntraced(function* (run: Backend.CellRun, state: Active) {
      const graph = analyze(run.document);

      yield* prune(run.document, (owner, name) =>
        (graph.cells[owner]?.defs ?? []).includes(name),
      );
      const cells = plan(run, graph);
      const executions = cells.map((cell) => ({
        id: Ids.execution(),
        cellId: cell.id,
        codeFingerprint: cell.code_fingerprint,
      }));

      yield* release(new Set(cells.map((cell) => cell.id)));
      report(Backend.Event.Planned({ runId: run.runId, executions }));
      const skipped = new Map<string, Skip>();
      let outcome: "succeeded" | "failed" | "cancelled" = "succeeded";

      for (const [index, cell] of cells.entries()) {
        const executionId = executions[index]?.id;

        if (executionId === undefined) {
          continue;
        }

        // From this check to the report of the cell's skip or start nothing yields, so
        // a cancellation either comes first and the cell neither skips nor starts, or
        // finds that reported.
        if (state.aborted) {
          outcome = "cancelled";
          break;
        }

        const analysis = graph.cells[cell.id];
        const blocked =
          Graph.blocking(analysis) !== undefined || !graph.sources.has(cell.id);
        const upstream = (analysis?.parents ?? []).flatMap((parent) => {
          const skip = skipped.get(parent);

          return skip === undefined ? [] : [{ parent, skip }];
        });

        // A cell's own blocking diagnostic comes before the skips of its parents, so
        // every member of a cycle fails with its diagnostic.
        if (cell.config.disabled || (upstream.length > 0 && !blocked)) {
          const first = upstream[0];
          const skip: Skip = cell.config.disabled
            ? { reason: "disabled", cause: cell.id }
            : (first?.skip ?? { reason: "upstream-failed", cause: cell.id });

          skipped.set(cell.id, { reason: skip.reason, cause: skip.cause });
          const refs = analysis?.refs ?? [];

          report(
            Backend.Event.Completed({
              executionId,
              dependsOn: Object.fromEntries(
                refs.map((name) => [name, revisions.get(name) ?? null]),
              ),
              outcome: {
                kind: "skipped",
                reason: skip.reason,
                message: cell.config.disabled
                  ? "This cell is disabled."
                  : skip.reason === "disabled"
                    ? "A cell this one reads from is disabled."
                    : "A cell this one reads from did not complete.",
                related:
                  skip.cause === cell.id
                    ? []
                    : [
                        {
                          cell_id: skip.cause,
                          range: null,
                          message: "Did not complete",
                        },
                        { cell_id: cell.id, range: null, message: "Reads from it" },
                      ],
              },
            }),
          );
          continue;
        }

        report(Backend.Event.Started({ executionId }));

        const ended = yield* evaluate(cell, executionId, graph, state);

        if (ended === "cancelled") {
          outcome = "cancelled";
          break;
        }

        if (ended === "failed") {
          outcome = "failed";
          skipped.set(cell.id, { reason: "upstream-failed", cause: cell.id });
        }
      }

      report(Backend.Event.RunDone({ runId: run.runId, outcome }));
    });

    const execute = Effect.fnUntraced(function* (run: Backend.CodeRun, state: Active) {
      const executionId = Ids.execution();
      const parsed = options.parse(run.code);

      // The scratch run holds the namespace, so a cell deleted during an earlier run
      // has its names forgotten now.
      yield* prune(committed, () => true);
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

      if (state.aborted) {
        report(Backend.Event.RunDone({ runId: run.runId, outcome: "cancelled" }));

        return;
      }

      report(Backend.Event.Started({ executionId }));

      if (parsed.error !== null) {
        report(
          Backend.Event.Completed({ executionId, outcome: diagnosed(parsed.error) }),
        );
        report(Backend.Event.RunDone({ runId: run.runId, outcome: "failed" }));

        return;
      }

      // Assigned names start from the namespace too, so `a += 1` reads the value of `a`.
      const inputs = [
        ...new Set([
          ...parsed.reads,
          ...(parsed.calls ?? []),
          ...(parsed.assigned ?? []),
        ]),
      ].filter((name) => owners.has(name));
      const running = session;
      const { result, updated } = running
        ? yield* running.run({
            executionId,
            token: state.token,
            code: run.code,
            cell: parsed,
            label: "scratch",
            inputs,
            outputs: [],
            track: inputs,
          })
        : cancelledRun;

      for (const variable of updated) {
        const revision = revisions.get(variable.name);

        if (revision !== undefined && current !== null) {
          revisions.set(variable.name, { ...revision, update: revision.update + 1 });
          report(Backend.Event.VariableUpdated({ runtimeId: current, ...variable }));
        }
      }

      if (result.status === "succeeded") {
        display(run.runId, executionId, result);
      }

      report(
        Backend.Event.Completed({
          executionId,
          outcome:
            result.status === "failed" ? thrown(result) : { kind: result.status },
        }),
      );
      report(Backend.Event.RunDone({ runId: run.runId, outcome: result.status }));
    });

    /**
     * Runs `work` as the active run, one at a time, without blocking the command.
     *
     * The run is active from the moment the document hands it over, so a cancellation
     * that arrives before its work begins still stops it.
     */
    const activate = (
      runId: Protocol.RunId,
      work: (state: Active) => Effect.Effect<void>,
    ) =>
      Effect.suspend(() => {
        const state: Active = { runId, token: ++tokens, aborted: false };

        active = state;

        return work(state).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              if (active === state) {
                active = null;
              }

              return pruneDeleted;
            }),
          ),
          permit.withPermits(1),
          Effect.forkIn(scope),
          Effect.asVoid,
        );
      });

    const interrupt = Effect.suspend(() => {
      if (active !== null) {
        active.aborted = true;
      }

      return session?.interrupt ?? Effect.void;
    });

    const cancel = (runId: Protocol.RunId) =>
      Effect.suspend(() => {
        if (active?.runId !== runId) {
          return Effect.void;
        }

        active.aborted = true;

        return session?.cancel?.(active.token) ?? Effect.void;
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
      shutdown.pipe(Effect.ensuring(Effect.sync(() => relations.clear()))),
    );

    /** Starts the session of `runtimeId` and reports it running, unless it ends first. */
    const launch = (
      runtimeId: Protocol.RuntimeId,
      generationOf: number,
      graph: Graph.Graph<C>,
      bindings: ReadonlyArray<Pick<Bindings.Binding, "id" | "value" | "control">>,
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
            bindings,
          }),
        );
      }).pipe(Effect.uninterruptible);

    const backend: Backend.Backend = {
      queryRelation: (executionId, revision, query) =>
        Effect.try({
          try: () => {
            const held = relations.get(executionId);
            return held && revision === executionId
              ? RelationQuery.query(held.rows, query)
              : null;
          },
          catch: (error) =>
            new Backend.BackendError({
              message: error instanceof Error ? error.message : String(error),
            }),
        }),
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
                cell: parsed,
              });
            }
          }

          const bindings = [...live.values()].map(({ binding }) => binding);

          return launch(runtimeId, launchOf, graph, bindings).pipe(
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

          if (held === undefined || !Bindings.accepts(held.binding.control, value)) {
            return yield* new Protocol.Problems.InvalidRequestProblem({
              detail: `The runtime has no live value ${id} that accepts this value`,
            });
          }
          live.set(id, { ...held, binding: { ...held.binding, value } });
          const revision = revisions.get(id);
          const running = session;

          if (running === null || revision === undefined || current === null) {
            return;
          }
          yield* running.assign(id, JSON.stringify(value), held.cell);
          revisions.set(id, { ...revision, update: revision.update + 1 });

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
          const held = revisions.get(name);

          return session !== null && same(held, revision)
            ? session.read(name, revision, accept)
            : Effect.succeed(null);
        }),
      stop: (runtimeId) =>
        Effect.suspend(() => {
          // The launch in progress sees the new generation and ends its session.
          generation++;

          if (active !== null) {
            active.aborted = true;
          }

          return Effect.gen(function* () {
            yield* shutdown;
            yield* permit.withPermits(1)(Effect.void);
            forgetAll();
            report(Backend.Event.Stopped({ runtimeId }));
          }).pipe(Effect.forkIn(scope), Effect.asVoid);
        }),
      runCells: (run) => activate(run.runId, (state) => runCells(run, state)),
      execute: (run) => activate(run.runId, (state) => execute(run, state)),
      cancel,
      interrupt,
      replyInput: (inputId) =>
        Effect.fail(
          new Protocol.Problems.NotFoundProblem({ detail: `No input ${inputId}` }),
        ),
      forget: (runId) =>
        Effect.sync(() => {
          for (const [executionId, held] of relations) {
            if (held.runId === runId) {
              relations.delete(executionId);
            }
          }
        }),
      analyze: (document) =>
        Effect.suspend(() => {
          const graph = analyze(document);

          committed = document;

          return pruneDeleted.pipe(Effect.as(graph.cells));
        }),
      save: options.save,
    };

    return backend;
  });
