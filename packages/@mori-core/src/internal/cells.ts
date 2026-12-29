/**
 * The backend of one document of a `Cells` engine: plans runs and evaluates them in
 * the engine's session.
 *
 * `Cells.ts` describes what a run evaluates and when a result is current.
 *
 * @module
 */
import * as Results from "@mori/protocol/Results";
import * as Bindings from "@mori/protocol/Bindings";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Option,
  Result,
  Scope,
} from "effect";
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
interface Work<C extends Cells.Cell, S extends Cells.Session<C>> {
  readonly runId: Protocol.RunId;
  /** The runtime the run was handed to, which no later one takes over. */
  readonly runtime: Runtime<C, S>;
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
  /** The request that committed the current value, or null for one the code gives. */
  readonly requestId: string | null;
}

/** Code the session tried, or tries, that no run has taken over. */
interface Trial {
  readonly executionId: Protocol.ExecutionId;
  readonly cellId: string;
  readonly code: string;
  /** The JSON of the live values it ran with. */
  readonly live: ReadonlyMap<string, string>;
  readonly console: Array<Protocol.ConsoleContent>;
  /** What it did, or null while it runs. */
  result: Cells.Result | null;
  /** How long that took, in milliseconds. */
  took: number;
  /** Done once the session let go of it, whatever came of it. */
  readonly ended: Deferred.Deferred<void>;
  /** Done once a run took it over or it was taken back. */
  readonly settled: Deferred.Deferred<void>;
}

/** How long a trial may keep a client waiting who changes a value, and one who reads one. */
const courtesy = { change: "100 millis", read: "1 second" } as const;

/** How many seconds a trial may take before it is no trial any more. */
const longest = 10;

/**
 * One runtime, from its start until it ends, with everything its namespace holds. Work
 * that outlives the runtime, as a transfer under way does, changes nothing of the next.
 */
interface Runtime<C extends Cells.Cell, S extends Cells.Session<C>> {
  readonly id: Protocol.RuntimeId;
  readonly results: Graph.Results;
  /** The live values it declared when it started, with their current values. */
  readonly live: Map<string, Live<C>>;
  /** Its evaluator, from the end of its launch until the runtime ends. */
  session: S | null;
  /** The scope the session lives in. */
  scope: Scope.Closeable | null;
  /** The work under way that only an interruption stops, by its token. */
  readonly working: Map<number, Fiber.Fiber<unknown>>;
  launching: Fiber.Fiber<void> | null;
  trial: Trial | null;
  /** Whether it holds a value that the reading of a document can depend on. */
  informed: boolean;
}

/** The functions of a spec that not every engine has. */
type Abilities<
  C extends Cells.Cell,
  S extends Cells.Session<C>,
  O extends Cells.Opened<C, S>,
> = Pick<Cells.Spec<C, S, O>, "assign" | "trials" | "solve" | "exportTable">;

/**
 * The optional commands that the backends of an engine have, from its spec, which a host
 * knows before a document opens. {@link make} builds a backend with these.
 */
export const commandsOf = <
  C extends Cells.Cell,
  S extends Cells.Session<C>,
  O extends Cells.Opened<C, S>,
>({
  assign,
  trials,
  solve,
  exportTable,
}: Abilities<C, S, O>): ReadonlyArray<Backend.Command> => [
  "execute",
  "queryRelation",
  "readValue",
  ...(assign === undefined ? [] : (["commitBinding"] as const)),
  ...(trials === undefined ? [] : (["rehearse"] as const)),
  ...(solve === undefined ? [] : (["solve"] as const)),
  ...(exportTable === undefined ? [] : (["exportRelation"] as const)),
];

/** What one document's backend needs from its engine and host. */
export interface Options<
  C extends Cells.Cell,
  S extends Cells.Session<C>,
  O extends Cells.Opened<C, S> = Cells.Opened<C, S>,
> {
  readonly kind: string;
  readonly syntax: NonNullable<Backend.Backend["syntax"]>;
  readonly parse: (code: string) => C;
  readonly graph: Omit<Graph.Options, "spool">;
  /** Opens the document, whose readings and runtimes it answers. */
  readonly open: Effect.Effect<O, Backend.BackendError, Scope.Scope>;
  readonly fingerprint: (code: string) => string;
  readonly abilities: Abilities<C, S, O>;
  readonly onCellChange: "autorun" | "lazy";
  readonly save?: Backend.Backend["save"];
  /** Where imports reach values another engine owns. */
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
export const make = <
  C extends Cells.Cell,
  S extends Cells.Session<C>,
  O extends Cells.Opened<C, S>,
>(
  options: Options<C, S, O>,
): Backend.Make =>
  Effect.fnUntraced(function* (ctx) {
    const scope = yield* Scope.Scope;
    const { abilities } = options;
    const opened = yield* options.open;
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
    const analyze = (document: Document.State, readings?: ReadonlyMap<string, C>) =>
      Graph.analyze(
        document,
        opened.refine === undefined
          ? options.parse
          : new Map(
              [...document.cells.values()].flatMap((cell) => {
                const reading = readings?.get(cell.id) ?? readingOf(cell);

                return reading === undefined ? [] : [[cell.id, reading] as const];
              }),
            ),
        { ...options.graph, spool: options.spool !== undefined },
      );
    /** The cells of a document as their own code reads. */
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
        kind: result.kind ?? kind,
        source: options.kind,
        severity: "error",
        message: result.message,
        range: result.range,
        name: result.name ?? "Error",
        traceback:
          result.traceback === null
            ? null
            : { mimetype: "text/plain", data: result.traceback },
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
      { output: media = null, rows }: Exclude<Cells.Result, { status: "cancelled" }>,
    ) => {
      if (media !== null || rows !== undefined) {
        report(tables.show({ executionId, runId, cellId, media, rows }));
      }
    };
    /** The runtime that started last, or null once it ended. */
    let current: Runtime<C, S> | null = null;
    /** How the runtime tries cells, once its session is there and when it can. */
    const trialsOf = ({ session }: Runtime<C, S>) =>
      session === null ? undefined : abilities.trials?.(session);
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
    const readTogether = (document: Document.State) =>
      Effect.suspend(() => {
        const read = current?.session?.refine ?? opened.refine;

        return read === undefined ? Effect.succeed(undefined) : read(partsOf(document));
      });
    /** The version `refined` is of, and whether a runtime's values are part of it. */
    let landed = { version: -1, informed: false };
    /** Reads the cells of a revision together, also for every later look at them. */
    const refine = (document: Document.State) =>
      Effect.suspend(() => {
        const reader = current;

        return Effect.tap(readTogether(document), (readings) =>
          Effect.sync(() => {
            // A reading that took long gives way to the one of a later revision.
            if (readings !== undefined && document.version >= committed.version) {
              landed = {
                version: document.version,
                informed: reader?.informed === true,
              };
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

    /** Takes back what a trial did, or stops one that still runs. */
    const giveUp = (runtime: Runtime<C, S>, trial: Trial): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (runtime.trial !== trial) {
          return Effect.void;
        }
        if (trial.result === null) {
          // It can succeed in the moment it is asked to stop, and waits to be taken back
          // then.
          return Effect.andThen(
            halt(runtime),
            Effect.andThen(
              Deferred.await(trial.ended),
              Effect.suspend(() => giveUp(runtime, trial)),
            ),
          );
        }

        return Effect.andThen(
          trialsOf(runtime)?.undo ?? Effect.void,
          settle(runtime, trial),
        );
      });
    const settle = (runtime: Runtime<C, S>, trial: Trial) =>
      Effect.sync(() => {
        if (runtime.trial === trial) {
          runtime.trial = null;
        }
        Deferred.doneUnsafe(trial.settled, Exit.void);
      });
    /** Waits until no trial holds the namespace, for a while, and then ends the one that does. */
    const free = (
      runtime: Runtime<C, S>,
      who: keyof typeof courtesy = "change",
    ): Effect.Effect<void> =>
      Effect.suspend(() => {
        const { trial } = runtime;

        return trial === null
          ? Effect.void
          : Deferred.await(trial.settled).pipe(
              Effect.timeoutOrElse({
                duration: courtesy[who],
                orElse: () => giveUp(runtime, trial),
              }),
              Effect.andThen(free(runtime, who)),
            );
      });

    /** Removes `names` from the namespace of a runtime's session, if one runs. */
    const forget = (runtime: Runtime<C, S>, names: ReadonlyArray<string>) =>
      names.length === 0
        ? Effect.void
        : Effect.andThen(
            free(runtime),
            Effect.suspend(() => runtime.session?.forget(names) ?? Effect.void),
          );

    const detaching = yield* FiberSet.make<void>();
    const forkDetach = yield* FiberSet.runtime(detaching)();

    /**
     * Ends a runtime at once, with the run it works on, and answers the effect that
     * closes its launch and session.
     */
    const end = (runtime: Runtime<C, S>) => {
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

    /** Stops the work under way in a runtime's session, or what `of` names of it. */
    const halt = ({ session, working }: Runtime<C, S>, of?: number) =>
      Effect.suspend(() => {
        if (session?.stops !== undefined) {
          return of === undefined ? session.stops.all : session.stops.run(of);
        }
        for (const [token, fiber] of working) {
          if (of === undefined || of === token) {
            fiber.interruptUnsafe();
          }
        }

        return Effect.void;
      });
    /**
     * Waits for what a session does for `token`, or answers null once {@link halt} ended
     * it. The work ends before the session's scope closes, whoever asks first.
     */
    const stoppable = <A>(
      { runtime, token }: Pick<Work<C, S>, "runtime" | "token">,
      work: (session: S) => Effect.Effect<A>,
    ): Effect.Effect<A | null> =>
      Effect.suspend(() => {
        const { session, scope: held, working } = runtime;

        if (session === null || held === null) {
          return Effect.succeed(null);
        }
        if (session.stops !== undefined) {
          return work(session);
        }

        return Effect.flatMap(
          Effect.forkIn(
            Effect.suspend(() => work(session)),
            held,
          ),
          (fiber) => {
            working.set(token, fiber);

            return Effect.flatMap(Fiber.await(fiber), (exit) => {
              working.delete(token);

              return Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                ? Effect.succeed(null)
                : exit;
            });
          },
        );
      });
    /** An execution in the session of a run's runtime. */
    const inSession = (
      work: Work<C, S>,
      evaluate: (session: S) => Effect.Effect<Cells.Done>,
    ) =>
      // A run can be asked to end between two steps of an execution.
      work.signal.aborted
        ? Effect.succeed(cancelledRun)
        : Effect.map(stoppable(work, evaluate), (done) => done ?? cancelledRun);

    const print = (
      executionId: Protocol.ExecutionId,
      content: Protocol.ConsoleContent,
    ) => report(Backend.Event.ConsoleAppended({ executionId, content }));

    /** What the session of `runtime` reports, until the runtime ends. */
    const handlers = (runtime: Runtime<C, S>) => {
      const lose = (event: Backend.Event) => {
        if (current === runtime) {
          forkDetach(end(runtime));
          report(event);
        }
      };

      const append = (executionId: string, content: Protocol.ConsoleContent) => {
        // Nobody knows the execution of a trial until a run takes it over.
        if (runtime.trial?.executionId === executionId) {
          runtime.trial.console.push(content);

          return;
        }
        print(Protocol.Schemas.ExecutionId.make(executionId), content);
      };

      return {
        console: (executionId: string, stream: "stdout" | "stderr", text: string) =>
          append(executionId, { kind: "text", stream, text }),
        show: (executionId: string, media: Protocol.Media) =>
          append(executionId, { kind: "media", media }),
        reset: (reason: string) =>
          lose(Backend.Event.Reset({ runtimeId: runtime.id, reason })),
        exit: (reason: string) =>
          lose(Backend.Event.Exited({ runtimeId: runtime.id, reason })),
      };
    };

    /** Drops the live values that `leaves` picks, so no client can change them. */
    const retire = (
      { id: runtimeId, live }: Runtime<C, S>,
      leaves: (value: Live<C>, name: string) => boolean,
      cause?: Backend.Cause,
    ) => {
      for (const [name, value] of live) {
        if (leaves(value, name)) {
          live.delete(name);
          report(Backend.Event.BindingRemoved({ runtimeId, id: name, cause }));
        }
      }
    };

    /**
     * Forgets the names and live values whose cell left `document` or, given its `graph`,
     * no longer defines them. `cause` is the run that found them gone.
     */
    const prune = (
      runtime: Runtime<C, S>,
      document: Document.State,
      graph?: Graph.Graph<C>,
      cause?: Backend.Cause,
    ) =>
      Effect.suspend(() => {
        const gone = runtime.results.prune(document, graph);

        for (const name of gone) {
          report(Backend.Event.VariableUnbound({ runtimeId: runtime.id, name, cause }));
        }
        retire(
          runtime,
          ({ cellId }, name) =>
            !document.cells.has(cellId) ||
            (graph !== undefined && !(graph.cells[cellId]?.defs ?? []).includes(name)),
          cause,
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
      { live }: Runtime<C, S>,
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

    /** Runs an import, which binds what the spool holds for its handle. */
    const transfer = Effect.fnUntraced(function* (
      id: string,
      cell: C,
      form: Extract<Graph.Form, { kind: "load" }>,
      executionId: Protocol.ExecutionId,
      work: Work<C, S>,
    ) {
      const { token } = work;
      const spool = options.spool;
      const running = work.runtime.session;

      if (running === null) {
        return cancelledRun.result;
      }

      if (spool === undefined) {
        return refused(
          "This host has no spool, so " + options.graph.transfer + " cannot run here",
        );
      }

      if (form.handle === null) {
        return refused("mori has not transferred " + form.name + " to " + options.kind);
      }

      const request = { notebookId: ctx.notebookId, handle: form.handle };
      const own = { executionId, token, id, name: form.name, cell };
      const { tables: taken } = running;

      if (taken && spool.loadTable && form.handle.endsWith(".arrow")) {
        const table = yield* Effect.result(
          spool.loadTable({ ...request, dialect: taken.dialect }),
        );

        return Result.isFailure(table)
          ? refused(table.failure.message)
          : (yield* inSession(work, () => taken.load({ ...own, ...table.success })))
              .result;
      }
      const text = yield* Effect.result(spool.load(request));

      if (Result.isFailure(text)) {
        return refused(text.failure.message);
      }

      const { result } = yield* inSession(work, (session) =>
        session.load({ ...own, text: text.success }),
      );

      return result;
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
      runtime: Runtime<C, S>,
      name: string,
      { binding: { value }, cell, requestId }: Live<C>,
    ) {
      // The namespace changes before the revision does, so a cell that runs in between
      // can look outdated, and none looks current with the earlier value.
      yield* free(runtime);
      if (runtime.session !== null && abilities.assign !== undefined) {
        const text = JSON.stringify(value);

        yield* abilities.assign(runtime.session, { name, text, cell });
      }

      if (!runtime.results.update(name)) {
        return false;
      }
      report(
        Backend.Event.VariableUpdated({
          runtimeId: runtime.id,
          name,
          preview: typeof value === "string" ? value : JSON.stringify(value),
          cause: { requestId },
        }),
      );

      return true;
    });

    /** Evaluates a cell whose start the run reported, unless `trial` already did. */
    const evaluate = Effect.fnUntraced(function* (
      cell: Document.Cell,
      parsed: C,
      executionId: Protocol.ExecutionId,
      graph: Graph.Graph<C>,
      work: Work<C, S>,
      trial: Trial | null,
    ) {
      const { runtime, token } = work;
      const { results } = runtime;
      const refs = graph.cells[cell.id]?.refs ?? [];
      const dependsOn = results.inputs(refs);
      const { form } = parsed;
      let result: Cells.Result;
      let changed: ReadonlyArray<Graph.Declared> = [];

      if (form === null) {
        const lives = parsed.lives ?? [];
        const held = trial?.live ?? livesOf(runtime, parsed);

        if (trial?.result) {
          ({ result } = trial);
          for (const content of trial.console) {
            print(executionId, content);
          }
        } else {
          ({ result } = yield* inSession(work, (session) =>
            session.run(
              executionOf(runtime, graph, cell, { executionId, token, live: held }),
            ),
          ));
        }
        // A client can commit another value while the code runs, which no name holds yet.
        // Code that only declares it gets the value once its names are bound. Code that
        // reads it runs again as an execution of its own.
        const now = livesOf(runtime, parsed);

        changed =
          result.status === "succeeded"
            ? lives.filter(({ name }) => now.get(name) !== held.get(name))
            : [];
        const late = changed.find(({ read }) => read);

        if (late !== undefined && options.onCellChange === "autorun") {
          forkDetach(
            rerun(runtime, late.name, runtime.live.get(late.name)?.requestId ?? null),
          );
        }
      } else if (form.kind === "live") {
        let loaded: string;

        // A client can commit another value while the session loads one, which no name
        // holds yet, so the cell loads again. Nothing yields between the last comparison
        // and the binding, and a commit after it assigns the bound name.
        do {
          loaded = liveText(runtime, form);
          const text = loaded;

          ({ result } = yield* inSession(work, (session) =>
            session.load({
              executionId,
              token,
              id: cell.id,
              name: form.name,
              cell: parsed,
              text,
            }),
          ));
        } while (result.status === "succeeded" && liveText(runtime, form) !== loaded);
      } else {
        result = yield* transfer(cell.id, parsed, form, executionId, work);
      }

      switch (result.status) {
        case "succeeded": {
          display(
            work.runId,
            cell.id,
            executionId,
            result.parts === undefined || result.output === null
              ? result
              : {
                  ...result,
                  output: Results.attach(result.output, {
                    parts: result.parts,
                    inputs:
                      abilities.solve === undefined
                        ? []
                        : leading(runtime, graph, cell.id),
                  }),
                },
          );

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
          display(work.runId, cell.id, executionId, result);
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

    /**
     * The cells that turn the live value `name` into what `cellId` shows, in order, or
     * null when it does not lead there or passes through another engine.
     */
    const between = (
      { live }: Runtime<C, S>,
      graph: Graph.Graph<C>,
      name: string,
      cellId: string,
    ): ReadonlyArray<string> | null => {
      const declared = live.get(name);
      const readers = Object.keys(graph.cells).filter((id) =>
        declared?.cellId === id
          ? declared.read
          : graph.cells[id]?.refs.includes(name) === true,
      );
      const below = new Set([...readers, ...Graph.descendants(graph, readers)]);
      const slice = new Set([cellId]);

      for (const id of slice) {
        for (const parent of graph.cells[id]?.parents ?? []) {
          if (below.has(parent)) {
            slice.add(parent);
          }
        }
      }

      return declared === undefined ||
        !below.has(cellId) ||
        [...slice].some((id) => graph.sources.get(id)?.form !== null)
        ? null
        : Graph.topological(graph, slice, Object.keys(graph.cells));
    };

    /** The live numbers that lead to what `cellId` shows. */
    const leading = (runtime: Runtime<C, S>, graph: Graph.Graph<C>, cellId: string) =>
      [...runtime.live].flatMap(([name, { binding }]) =>
        binding.control.kind === "number" &&
        between(runtime, graph, name, cellId) !== null
          ? [name]
          : [],
      );

    /** The JSON of the live values that the code of a cell declares. */
    const livesOf = (runtime: Runtime<C, S>, { lives = [] }: C) =>
      new Map(lives.map((live) => [live.name, liveText(runtime, live)] as const));

    /** An execution of a document's cell as the session takes it. */
    const executionOf = (
      { results }: Runtime<C, S>,
      graph: Graph.Graph<C>,
      cell: Document.Cell,
      own: Pick<Cells.Execution<C>, "executionId" | "token" | "live">,
    ): Cells.Execution<C> => {
      const parsed = graph.sources.get(cell.id) ?? options.parse(cell.code);
      const refs = graph.cells[cell.id]?.refs ?? [];

      return {
        ...own,
        id: cell.id,
        code: cell.code,
        cell: parsed,
        label: label(cell),
        inputs: refs.filter((name) => results.revision(name) !== undefined),
        outputs: parsed.defs,
        track: [],
      };
    };

    /** The trial that did what `run` is about to do, or null once there is none. */
    const takeOver = Effect.fnUntraced(function* (
      runtime: Runtime<C, S>,
      run: Pick<Backend.CellRun, "document" | "cellIds">,
      graph: Graph.Graph<C>,
    ) {
      const { trial } = runtime;

      if (trial === null) {
        return null;
      }
      const { cells } = Graph.plan(run, graph, runtime.results, options.onCellChange);
      const cell = cells.find(({ id }) => id === trial.cellId);
      const parsed = graph.sources.get(trial.cellId);
      const live = parsed && livesOf(runtime, parsed);
      const same =
        trial.result?.status === "succeeded" &&
        cell?.code === trial.code &&
        [...trial.live].every(([name, text]) => live?.get(name) === text);
      const kept =
        same &&
        (yield* (
          trialsOf(runtime)?.keep(
            partsOf(run.document),
            cells.map(({ id }) => id),
          ) ?? Effect.succeed(false)
        ));

      if (!kept) {
        yield* giveUp(runtime, trial);

        return null;
      }
      yield* settle(runtime, trial);

      return trial;
    });

    /**
     * Reads the document of a run, or answers null once the run is stopped. Clients see a
     * reading that depends on what the runtime holds, since only a run can make it.
     */
    const read = (document: Document.State, work: Work<C, S>) =>
      Effect.map(
        stoppable(work, () => refine(document)),
        (readings) => {
          if (readings === null) {
            return null;
          }
          const graph = analyze(document, readings);

          if (work.runtime.informed) {
            report(
              Backend.Event.Analyzed({
                runtimeId: work.runtime.id,
                documentEtag: document.etag,
                cells: graph.cells,
              }),
            );
          }

          return graph;
        },
      );

    const runCells = Effect.fnUntraced(function* (
      run: Backend.CellRun,
      work: Work<C, S>,
    ) {
      const { runtime } = work;
      const { results } = runtime;

      seen(run.document);
      const first = yield* read(run.document, work);

      if (first === null) {
        return "cancelled" as const;
      }
      let graph = first;
      /** Whether a value arrived that `graph` does not know yet. */
      let imported = false;
      const trial = yield* takeOver(runtime, run, graph);

      const cause = { runId: run.runId };

      yield* prune(runtime, run.document, graph, cause);
      const { cells, waiting } = Graph.plan(run, graph, results, options.onCellChange);
      const executions = cells.map((cell) => ({
        id: cell.id === trial?.cellId ? trial.executionId : Ids.execution(),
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
      const made = new Set(trial === null ? [] : graph.cells[trial.cellId]?.defs);

      yield* forget(
        runtime,
        results
          .release(new Set(cells.map((cell) => cell.id)))
          .filter((name) => !made.has(name)),
      );
      retire(runtime, (_value, name) => rebound.has(name), cause);
      report(Backend.Event.Planned({ runId: run.runId, executions }));
      const told = yield* stoppable(
        work,
        (session) =>
          session.plan?.(
            partsOf(run.document),
            cells.map(({ id }) => id),
            graph,
          ) ?? Effect.void,
      );

      if (told === null) {
        return "cancelled" as const;
      }
      const ended = new Map<string, Graph.Skip>();
      let outcome: Runner.Outcome = "succeeded";

      for (const [index, cell] of cells.entries()) {
        const executionId = executions[index]?.id;

        if (executionId === undefined) {
          continue;
        }

        // The value of an import can change what the engine knows of its readers, such as
        // whether they fit its type.
        if (imported && graph.sources.get(cell.id)?.form === null) {
          const reread = yield* read(run.document, work);

          if (reread === null) {
            return "cancelled" as const;
          }
          graph = reread;
          imported = false;
        }

        // From this check to the report of the cell's skip or start nothing yields, so
        // a cancellation either comes first and the cell neither skips nor starts, or
        // finds that reported.
        if (work.signal.aborted) {
          return "cancelled" as const;
        }

        const analysis = graph.cells[cell.id];
        const skip = Graph.skip(cell, analysis, ended, waiting);

        if (skip !== undefined) {
          ended.set(cell.id, skip);
          results.skip(cell, analysis?.refs ?? []);
          complete(
            cell,
            executionId,
            results.inputs(analysis?.refs ?? []),
            Graph.skipped(skip, cell.id, analysis?.parents ?? []),
          );
          continue;
        }

        const parsed = graph.sources.get(cell.id);
        const blocked = Graph.blocking(analysis);

        // A cell that its own diagnostic keeps from running ends without starting.
        if (blocked !== undefined || parsed === undefined) {
          outcome = "failed";
          ended.set(cell.id, { reason: "upstream-failed", cause: cell.id });
          complete(
            cell,
            executionId,
            results.inputs(analysis?.refs ?? []),
            Graph.diagnosed(blocked ?? unparsed("The cell does not parse")),
          );
          continue;
        }
        const tried = executionId === trial?.executionId ? trial : null;

        // The trial took the time that the execution would have.
        report(
          Backend.Event.Started({
            executionId,
            at:
              tried === null
                ? undefined
                : Protocol.Schemas.Timestamp.make(
                    new Date(Date.now() - tried.took).toISOString(),
                  ),
          }),
        );

        const status = yield* evaluate(cell, parsed, executionId, graph, work, tried);

        if (status === "cancelled") {
          return status;
        }

        if (status === "failed") {
          outcome = "failed";
          ended.set(cell.id, { reason: "upstream-failed", cause: cell.id });
        }

        if (parsed.form?.kind === "load" && runtime.session?.refine !== undefined) {
          imported = true;
          runtime.informed = true;
        }
      }

      return outcome;
    });

    /** Tries a cell of `document`, which fits as far as the engine can tell without it. */
    const attempt = Effect.fnUntraced(function* (
      runtime: Runtime<C, S>,
      trials: Cells.Trials<C>,
      { document, cellId }: Backend.Rehearsal,
      graph: Graph.Graph<C>,
    ) {
      const run = { document, cellIds: [cellId] };
      const cell = document.cells.get(cellId);
      const parsed = graph.sources.get(cellId);
      const fits = Backend.Rehearsed.Fits({ drop: Effect.void });

      if (current !== runtime || cell === undefined || parsed === undefined) {
        return fits;
      }
      if (runtime.trial !== null) {
        yield* giveUp(runtime, runtime.trial);
      }
      // A cell above has to run first, which a trial of one cell cannot do.
      const alone = Graph.plan(run, graph, runtime.results, "lazy");

      if (alone.cells.length > 1 || alone.waiting.size > 0) {
        return fits;
      }
      const live = livesOf(runtime, parsed);
      const trial: Trial = {
        executionId: Ids.execution(),
        cellId,
        code: cell.code,
        live,
        console: [],
        result: null,
        took: 0,
        ended: Deferred.makeUnsafe<void>(),
        settled: Deferred.makeUnsafe<void>(),
      };

      runtime.trial = trial;
      const began = performance.now();
      const own = ++token;
      const { result } = yield* stoppable({ runtime, token: own }, () =>
        trials.run(
          executionOf(runtime, graph, cell, {
            executionId: trial.executionId,
            token: own,
            live,
          }),
          partsOf(document),
          Graph.plan(run, graph, runtime.results, options.onCellChange).cells.map(
            ({ id }) => id,
          ),
        ),
      ).pipe(
        Effect.map((done) => done ?? cancelledRun),
        Effect.onExit((exit) =>
          Effect.suspend(() => {
            // Whoever gives up the trial looks at it in the same step.
            if (Exit.isSuccess(exit) && exit.value.result.status === "succeeded") {
              trial.result = exit.value.result;
              trial.took = performance.now() - began;
              Deferred.doneUnsafe(trial.ended, Exit.void);

              return Effect.void;
            }
            Deferred.doneUnsafe(trial.ended, Exit.void);

            return settle(runtime, trial);
          }),
        ),
      );

      switch (result.status) {
        case "cancelled":
          return Backend.Rehearsed.Stopped();
        case "failed":
          return Backend.Rehearsed.Refused({
            cellId,
            error: {
              source: options.kind,
              kind: result.kind ?? "exception",
              severity: "error",
              message: result.message,
              range: result.range,
              related: [],
            },
          });
        case "succeeded":
          return Backend.Rehearsed.Fits({ drop: giveUp(runtime, trial) });
      }
    });

    /** What keeps `document` from running that did not keep the last revision from it. */
    const refusal = Effect.fnUntraced(function* (
      { document, cellId }: Backend.Rehearsal,
      graph: Graph.Graph<C>,
    ) {
      const own = Graph.blocking(graph.cells[cellId]);

      if (own !== undefined) {
        return Backend.Rehearsed.Refused({ cellId, error: own });
      }
      const broken = [...document.cells.values()].flatMap(({ id }) => {
        const error = Graph.blocking(graph.cells[id]);

        return error === undefined ? [] : [{ cellId: id, error }];
      });

      if (broken.length === 0) {
        return null;
      }
      yield* refine(committed);
      const before = analyze(committed);
      const found = broken.find(
        ({ cellId: id }) => Graph.blocking(before.cells[id]) === undefined,
      );

      return found === undefined ? null : Backend.Rehearsed.Refused(found);
    });

    const rehearse = Effect.fnUntraced(function* (rehearsal: Backend.Rehearsal) {
      const { document, cellId } = rehearsal;
      const graph = analyze(document, yield* readTogether(document));
      const refused = yield* refusal(rehearsal, graph);
      const runtime = current;
      const trials = runtime === null ? undefined : trialsOf(runtime);

      if (refused !== null) {
        return refused;
      }
      yield* rehearsal.admit;

      return runtime === null ||
        trials === undefined ||
        document.cells.get(cellId)?.config.disabled === true ||
        graph.sources.get(cellId)?.form !== null
        ? Backend.Rehearsed.Fits({ drop: Effect.void })
        : yield* runner.whenIdle(
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const trying = yield* Effect.forkIn(
                  attempt(runtime, trials, rehearsal, graph),
                  scope,
                );

                const takeBack = Effect.andThen(
                  Effect.suspend(() =>
                    runtime.trial === null
                      ? Effect.void
                      : giveUp(runtime, runtime.trial),
                  ),
                  Fiber.await(trying),
                );

                const tried = yield* restore(
                  Effect.timeoutOption(Fiber.join(trying), longest * 1000),
                ).pipe(Effect.onInterrupt(() => takeBack));

                if (Option.isSome(tried)) {
                  return tried.value;
                }
                yield* takeBack;

                return Backend.Rehearsed.Refused({
                  cellId,
                  error: {
                    source: options.kind,
                    kind: "too-long",
                    severity: "error",
                    message: `This was stopped after ${longest} seconds. Run the cell to give it longer`,
                    range: null,
                    related: [],
                  },
                });
              }),
            ),
          );
    });

    /** The token of the last question. */
    let asking = 0;
    /** Finds the value of a live number that gives a result. */
    const solve = Effect.fnUntraced(function* (question: Backend.Question) {
      const { document, cellId, place, target, within, patience } = question;
      const graph = analyze(document);
      const runtime = current;
      const session = runtime?.session;
      const inputs = runtime === null ? [] : leading(runtime, graph, cellId);
      const refuse = (
        reason: Results.Reason,
        message: string,
      ): typeof Results.Solved.Type => ({ kind: "refused", reason, message, inputs });
      const [only, ...more] = question.input === null ? inputs : [question.input];
      const held = only === undefined ? undefined : runtime?.live.get(only);

      if (only !== undefined && more.length > 0) {
        return refuse(
          "several-inputs",
          `Several inputs lead to this result. Name one of ${inputs.join(", ")}`,
        );
      }
      if (
        runtime === null ||
        abilities.solve === undefined ||
        !session ||
        only === undefined ||
        held === undefined ||
        !inputs.includes(only) ||
        held.binding.control.kind !== "number" ||
        typeof held.binding.value !== "number"
      ) {
        return refuse(
          "no-input",
          only === undefined
            ? "No input leads to this result"
            : `${held?.binding.label ?? only} does not lead to this result`,
        );
      }
      const { control, value } = held.binding;
      const name = held.binding.label ?? only;
      const cells = between(runtime, graph, only, cellId) ?? [];

      yield* free(runtime);
      if (current !== runtime || !runtime.results.hold(document, graph, cells)) {
        return refuse("outdated", "This result is out of date. Run its cell again");
      }
      asking = ++token;
      const { solve: look } = abilities;
      const wanted = {
        executionId: Ids.execution(),
        token: asking,
        patience,
        cells: cells.map((id) => {
          const source = graph.sources.get(id);

          return {
            id,
            live: source === undefined ? new Map() : livesOf(runtime, source),
          };
        }),
        place,
        target,
        within,
        input: {
          name: only,
          value,
          min: control.min,
          max: control.max,
          step: control.step,
          continuous: control.continuous === true,
        },
      } satisfies Cells.Question;
      const solved = yield* stoppable({ runtime, token: asking }, (open) =>
        look(open, wanted),
      );

      if (solved === null) {
        return { kind: "stopped" } as const;
      }
      switch (solved.kind) {
        case "unrelated":
          return {
            kind: "unrelated",
            input: only,
            shown: solved.shown,
          } as const;
        case "refused":
          return refuse(
            solved.reason,
            {
              outdated: "This result is out of date. Run its cell again",
              "no-number": "This result has no number to move",
              "no-input": `${name} does not lead to this result`,
              "several-inputs": "Several inputs lead to this result",
              fails: `A cell fails on the way: ${solved.detail ?? ""}`,
              "too-long": "The cells take too long to look for an input",
              varies: "This result differs each time it runs, so no input gives it",
            }[solved.reason],
          );
        default: {
          const { input, result, text } = solved;
          const found = { input: only, value: input, result, text };

          return solved.kind === "found"
            ? { kind: solved.kind, ...found }
            : {
                kind: solved.kind,
                shown: solved.shown,
                ...found,
              };
        }
      }
    });

    const execute = Effect.fnUntraced(function* (
      run: Backend.CodeRun,
      work: Work<C, S>,
    ) {
      const { runtime } = work;
      const { results } = runtime;
      const executionId = Ids.execution();
      const parsed = options.parse(run.code);

      // The scratch run holds the namespace, so a cell deleted during an earlier run
      // has its names forgotten now.
      if (runtime.trial !== null) {
        yield* giveUp(runtime, runtime.trial);
      }
      const cause = { runId: run.runId };

      yield* prune(runtime, committed, undefined, cause);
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
      const { result, updated } = yield* inSession(work, (session) =>
        session.run({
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
        }),
      );

      for (const variable of updated) {
        if (results.update(variable.name)) {
          report(
            Backend.Event.VariableUpdated({
              runtimeId: runtime.id,
              ...variable,
              cause,
            }),
          );
        }
      }

      if (result.status !== "cancelled") {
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
      work: (work: Work<C, S>) => Effect.Effect<Runner.Outcome>,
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

      return current === null ? Effect.void : halt(current);
    });

    const cancel = (runId: Protocol.RunId) =>
      Effect.suspend(() => {
        const active = runner.active();

        if (active?.runId !== runId) {
          return Effect.void;
        }
        active.controller.abort();

        return current === null ? Effect.void : halt(current, token);
      });

    yield* Effect.addFinalizer(() =>
      Effect.suspend(shutdown).pipe(Effect.ensuring(Effect.sync(tables.clear))),
    );

    /** Starts the session of `runtime` and reports it running, unless it ends first. */
    const launch = (runtime: Runtime<C, S>, graph: Graph.Graph<C>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const session = yield* Scope.make();
          const started = yield* Effect.suspend(() =>
            opened.launch({ cells: graph.sources, ...handlers(runtime) }),
          ).pipe(Scope.provide(session), restore, Effect.exit);

          if (current !== runtime) {
            yield* Scope.close(session, Exit.void);

            return;
          }

          if (Exit.isFailure(started)) {
            const error = Cause.squash(started.cause);

            current = null;
            yield* Scope.close(session, Exit.void);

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
          runtime.scope = session;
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
     * Has the notebook run the cells that read `name`, whose value the request
     * `requestId` changed.
     *
     * The notebook declines a run for a document an edit has replaced meanwhile, and the
     * edit runs nothing, so the readers are then found in the document it left.
     */
    const rerun = (
      runtime: Runtime<C, S>,
      name: string,
      requestId: string | null,
    ): Effect.Effect<void> =>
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
              ctx.schedule(
                runtime.id,
                document.version,
                readers,
                requestId === null ? [] : [requestId],
              ),
              (scheduled) =>
                scheduled === null &&
                ctx.currentDocument?.().version !== document.version
                  ? rerun(runtime, name, requestId)
                  : Effect.void,
            );
      });

    const backend: Backend.Backend = {
      queryRelation: tables.query,
      exportRelation:
        abilities.exportTable &&
        ((executionId, revision, format, selection, destination) =>
          Effect.suspend(() => {
            const relation = tables.kept(executionId, revision);

            return relation && abilities.exportTable
              ? Effect.as(
                  abilities.exportTable(opened, {
                    relation,
                    format,
                    selection,
                    destination,
                  }),
                  true,
                )
              : Effect.succeed(false);
          })),
      prepare: () => Effect.void,
      start: (runtimeId) =>
        Effect.suspend(() => {
          const live: Runtime<C, S>["live"] = new Map();
          const runtime: Runtime<C, S> = {
            id: runtimeId,
            results: new Graph.Results(),
            live,
            session: null,
            scope: null,
            working: new Map(),
            launching: null,
            trial: null,
            informed: false,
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
                  requestId: null,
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
      commitBinding:
        abilities.assign &&
        ((id, value, requestId) =>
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

            const live = { ...held, binding: { ...held.binding, value }, requestId };

            runtime.live.set(id, live);

            if (session === null || results.revision(id) === undefined) {
              return;
            }
            if (!(yield* assign(runtime, id, live))) {
              return;
            }

            // Under `lazy`, an owner such as a composite host runs the readers itself.
            if (options.onCellChange === "autorun") {
              yield* rerun(runtime, id, requestId);
            }
          })),
      syntax: options.syntax,
      readValue: (name, revision, accept) =>
        Effect.andThen(
          Effect.suspend(() =>
            current === null ? Effect.void : free(current, "read"),
          ),
          Effect.suspend(() =>
            current !== null &&
            current.session !== null &&
            Graph.sameRevision(current.results.revision(name), revision)
              ? current.session.read(name, revision, accept)
              : Effect.succeed(null),
          ),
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
      rehearse: abilities.trials && rehearse,
      solve: abilities.solve
        ? (question) =>
            runner.whenIdle(
              // A question that is dropped ends in the worker before anything else runs.
              Effect.uninterruptibleMask((restore) =>
                Effect.flatMap(Effect.forkIn(solve(question), scope), (looking) =>
                  restore(Fiber.join(looking)).pipe(
                    Effect.onInterrupt(() =>
                      Effect.andThen(
                        Effect.suspend(() =>
                          current === null ? Effect.void : halt(current, asking),
                        ),
                        Fiber.await(looking),
                      ),
                    ),
                  ),
                ),
              ),
            )
        : undefined,
      execute: (run) => accept(run.runId, (work) => execute(run, work)),
      cancel,
      interrupt,
      forget: tables.forget,
      analyze: (document) =>
        Effect.suspend(() => {
          seen(document);
          // The end of a runtime asks for the reading that was made without its values.
          const isRead =
            landed.version === document.version &&
            !landed.informed &&
            current?.informed !== true;

          return (isRead ? Effect.void : refine(document)).pipe(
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
