/**
 * The backend of a composite notebook, which runs its cells on other hosts.
 *
 * Each engine evaluates the composite's cells of its kind in private child notebooks,
 * and the coordinator mirrors what the children report as the composite's own runs,
 * executions, and variables, under public ids it mints. A composite run plans against
 * the document it was accepted in, then runs its engine segments in a scope the run
 * owns, so the notebook lock is free while it works. Segments of different engines that
 * share no value go on side by side, and an engine works on one at a time.
 *
 * Between engines a value crosses as immutable bytes. The coordinator reads it from the
 * engine that holds it, at the revision its name holds, once a planned cell of another
 * engine needs it, and a bridge cell materializes a fresh copy in the consumer's child
 * run. It reads before the steps of a run begin and as each step ends, when no cell can
 * change the value under it. The first read of a revision goes into the spool, and every
 * later reader of that revision gets the same bytes. So a cell keeps its result when
 * somebody adds a reader, and runs again only when the bytes are gone.
 *
 * The engine hosts run in the composite's process and the coordinator calls them
 * directly, so every call answers with its result or the problem it was refused with.
 * Each child run is an attempt, admitted in one step under the coordinator's lock:
 * the step checks the run's fence, stages the attempt's blobs, and asks the child to
 * admit the run, which answers with the child run or refuses it. Cancelling,
 * interrupting, and stopping set the fences, take the same lock, and cancel each
 * admitted child run and its transfers by its id, so a fenced run is never admitted and an interrupt never reaches a successor. Before they answer they apply
 * every record the children delivered, so a run whose child started before the
 * cancellation already shows it. An attempt ends when its child run completes, when
 * its child runtime has ended, or when its child notebook was deleted. Its run waits
 * for that before it goes on, runs reach the coordinator one at a time, and a runtime
 * starts no child runtime before the previous one's shutdown ended its attempts, so
 * an engine never holds two attempts.
 *
 * An engine can take long to open or to start, or never do it. A fence interrupts the run
 * that waits for that, which stops what it began, so a cancellation, a stop, and a
 * deletion never wait for the engine.
 *
 * The coordinator follows every child through its host's log, in log order. It ends
 * an attempt when its child run completes, and hands every other record about the
 * child's executions to the composite runtime's {@link Mirror}, which translates it into
 * the composite's own record. {@link Results} holds that record for the coordinator, the
 * mirror, and the links alike. A child runtime that ends or is replaced without the
 * coordinator asking ends the composite runtime at once, and a stop ends it once every
 * child runtime it started has ended. Both go through one shutdown, which releases the
 * links and reports the engines ended.
 *
 * An accepted run ends with one `RunDone`, also when its orchestration breaks off.
 *
 * @module
 */
import * as Backend from "@mori/core/Backend";
import * as Graph from "@mori/core/Graph";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import * as Trace from "@mori/core/Trace";
import type { Solved } from "@mori/protocol/Results";
import type * as Bindings from "@mori/protocol/Bindings";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Result,
  Scope,
  Semaphore,
} from "effect";
import { marked } from "marked";
import * as Bundle from "@mori/protocol/Bundle";
import * as Analysis from "./Analysis.ts";
import * as Child from "./Child.ts";
import * as Engines from "./internal/engines.ts";
import type * as Engine from "@mori/core/Engine";
import * as Grammar from "./Grammar.ts";
import * as Links from "./Links.ts";
import * as Mirror from "./Mirror.ts";
import * as Syntax from "./Syntax.ts";
import * as Plan from "./Plan.ts";
import * as Projection from "./Projection.ts";
import * as Results from "./Results.ts";
import * as Run from "./Run.ts";
import type { Attempt, RunState, Segment, Staged } from "./Run.ts";
import * as Sources from "./Sources.ts";
import type * as Spool from "./Spool.ts";

/** What a composite notebook's backend runs on. */
export interface Options {
  readonly root?: string;
  readonly grants?: ReadonlyArray<Sources.Grant> | undefined;
  /** The host's own composite notebooks, which every composite on it may link. */
  readonly own?: Sources.Own | undefined;
  /** The composite host's instance, which names its cells in ancestry. */
  readonly instance: string;
  /** The most links a linked value may have crossed. Defaults to 8. */
  readonly linkDepth?: number | undefined;
  /** The longest a link waits for its source at a time. Defaults to five minutes. */
  readonly linkTimeout?: Duration.Input | undefined;
  /** Declared markers and languages, including engines missing a local program. */
  readonly languages: ReadonlyMap<string, string>;
  /** How to install the program of each declared engine that lacks one. */
  readonly missing?: ReadonlyMap<string, string> | undefined;
  readonly engines: ReadonlyArray<{
    readonly engine: Engines.Engine;
    readonly connection: Engines.Connection;
  }>;
  readonly spool: Spool.Spool;
  /** Whether running a cell runs the cells that read from it, across engines. */
  readonly onCellChange: "autorun" | "lazy";
  readonly save?: Backend.Backend["save"];
}

/** What a composite runtime's preparation started: one child runtime per engine. */
interface Prepared {
  readonly children: ReadonlyArray<{
    readonly kind: string;
    readonly child: Child.Child;
    readonly runtime: Protocol.Runtime;
  }>;
  /** Marks the children adopted, so the preparation's scope leaves them running. */
  readonly adopt: () => void;
}

/** A child's binding that the composite runtime forwards, and the runtime that holds it. */
interface Forwarded {
  readonly child: Child.Child;
  readonly runtime: Protocol.RuntimeId;
}

/** The composite runtime: the child runtimes it started and the records it mirrors. */
interface Runtime {
  readonly id: Protocol.RuntimeId;
  readonly scope: Scope.Closeable;
  /** The child runtime it started on each engine. */
  readonly children: Map<string, string>;
  /** The engines whose child runtime it is starting, each done once that start settles. */
  readonly starting: Map<string, Deferred.Deferred<void>>;
  readonly mirror: Mirror.Mirror;
  /**
   * The staged value each engine's bridges last loaded, by engine and name. A segment
   * leaves a bridge that already holds its staged revision alone, so the child keeps
   * the cells that read it current.
   */
  readonly loaded: Map<string, Map<string, Staged>>;
  /** What each engine's child holds of the document and, once it came, how it read that. */
  readonly written: Map<string, Written>;
  /**
   * The child that declared each binding the runtime forwards, with its runtime. An entry
   * leaves with the child's binding, and none joins later.
   */
  readonly bindings: Map<string, Forwarded>;
  /** The committed values whose readers still have to run. */
  readonly changed: Set<string>;
  /** The requests that changed them, whose runs of the readers are still to be asked for. */
  readonly requests: Set<string>;
  /** Whether a fiber of the runtime looks for the readers of `changed`. */
  rerunning: boolean;
  /**
   * `live` until a stop or a fault. A `stopping` runtime still mirrors what its children
   * report as they end, and an `ended` one mirrors nothing.
   */
  phase: "live" | "stopping" | "ended";
}

/** The cells a run wrote into a child, and the child's analysis of them. */
interface Written {
  /** The etag of the child's document. */
  readonly etag: string;
  /** The cells of its engine, as {@link sourceOf} writes them. */
  readonly source: string;
  readonly analysis: Protocol.Analysis | null;
}

/** The cells of an engine as far as they decide how it reads them. */
const sourceOf = ({ info }: Analysis.Result, engine: string) =>
  JSON.stringify(
    [...info.values()].flatMap((cell) =>
      cell.engine === engine ? [[cell.id, cell.parsed.body]] : [],
    ),
  );

/** Refuses a binding commit the runtime cannot forward to an engine. */
const refuse = (detail: string) =>
  new Protocol.Problems.InvalidRequestProblem({ detail });

/** Answers a commit to a binding that left its engine's runtime. */
const gone = (id: string) =>
  new Protocol.Problems.NotFoundProblem({ detail: `The runtime has no binding ${id}` });

/** The binding `id` as the child that declared it holds it now, if it still does. */
const offered = (
  { child, runtime }: Forwarded,
  id: string,
): Effect.Effect<Bindings.Binding | undefined> =>
  Effect.map(child.bindings ?? Effect.succeed([]), (bindings) =>
    bindings.find((binding) => binding.id === id && binding.runtime_id === runtime),
  );

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const infoOf = (run: Pick<RunState, "analysis">, cell: string) =>
  run.analysis?.info.get(cell);

/** The foreign names a cell reads, with the cells that define them. */
const foreignReads = (run: Pick<RunState, "analysis">, cell: string) => {
  const engine = infoOf(run, cell)?.engine;

  return (run.analysis?.cells[cell]?.refs ?? []).filter((name) => {
    const definer = run.analysis?.definers.get(name);

    return definer !== undefined && infoOf(run, definer)?.engine !== engine;
  });
};

/** Waits for `effect`, or for the run's fence, whichever comes first. */
const unlessFenced = <A, E, R>(run: RunState, effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(effect, Effect.as(Deferred.await(run.fence), undefined));

/**
 * Stops a child's runtime, or its engine's start of one, and answers once it has ended. A
 * child that refuses or does not answer is deleted instead, which ends its runs as surely,
 * and the next run opens a fresh one.
 */
const halt = (projection: Projection.Projection, child: Child.Child) =>
  Effect.catch(child.stop, () => projection.retire(child));

/**
 * The optional commands of a composite's backends. A document can do for its cells what
 * one of its engines can. The composite reads values itself, also those of its links, and
 * it has no scratch code, which would belong to no engine.
 */
export const commandsOf = (
  engines: Options["engines"],
): ReadonlyArray<Backend.Command> => {
  const offered = new Set(
    engines.flatMap(({ connection }) => Engines.operationsOf(connection)),
  );

  return Backend.commandsFor([...offered.add("mori.value.read")]).filter(
    (command) => command !== "execute",
  );
};

/** Builds the backend of one composite notebook. */
export const make =
  (options: Options): Backend.Make =>
  (ctx) =>
    Effect.gen(function* () {
      const scope = yield* Scope.Scope;
      const lock = yield* Semaphore.make(1);
      const locked = <A, E>(effect: Effect.Effect<A, E>) => lock.withPermits(1)(effect);
      const report = ctx.report;
      /** Held while a running child's document is read and written, so edits never cross. */
      const writing = yield* Semaphore.make(1);

      const results = Results.make({ report, release: options.spool.release });
      const attempts = new Set<Attempt>();

      // The spool outlives the notebook, so what the notebook pinned goes with it. This
      // runs last, once the links and the engines can adopt and stage nothing more.
      yield* Effect.addFinalizer(() =>
        Effect.forEach(
          [...attempts],
          (attempt) => options.spool.settle(attempt.child.id),
          { discard: true },
        ).pipe(Effect.andThen(results.clear)),
      );

      /**
       * The captures each segment under way chose for its bridges, by name. They count as
       * read from the choice on, since the engine may take long to open before the attempt
       * stages them, and until the segment's executions record what they read.
       */
      const chosen = new Set<ReadonlyMap<string, Staged>>();
      const runs = new Map<string, RunState>();
      /** Shutdowns under way, which end child runtimes a later runtime must not reuse. */
      const shutdowns = new Set<Deferred.Deferred<void>>();
      /**
       * What the spool keeps of `name` at a revision, `gone` once the disk lost it, or
       * undefined when no cell of another engine read it. Another read of a view could give
       * other bytes than its readers got, so a revision that is gone is not read again.
       */
      const kept = (
        name: string,
        revision: Protocol.Revision,
      ): Staged | "gone" | undefined => {
        const digest = results.capture(name, revision)?.digest;

        return digest === undefined
          ? undefined
          : options.spool.blob(digest) === undefined
            ? "gone"
            : { revision, digest };
      };
      /**
       * The newest that is kept of what `name` holds. A commit can change the value after a
       * run read it for its cells, and only the next run reads the change. A cell that runs
       * until then gets what was read and records that revision, so it shows outdated.
       */
      const newest = (name: string) => {
        const held = results.binding(name)?.revision;

        for (
          let update = held?.update ?? -1;
          held !== undefined && update >= 0;
          update--
        ) {
          const found = kept(name, { ...held, update });

          if (found !== undefined) {
            return found;
          }
        }

        return undefined;
      };
      let runtime: Runtime | null = null;
      const live = () => (runtime?.phase === "live" ? runtime : null);

      const projections = new Map<string, Projection.Projection>();

      let statusDocument = ctx.document;
      let graph: Analysis.Result | undefined;
      /** The cells of `graph` as last reported with what the runtime found in them. */
      let told = "";
      /** The record last published, which a link source's followers wake on. */
      let published = "";
      const publishState: Effect.Effect<void> = Effect.suspend(() => {
        const linked: Protocol.Links = {
          notebook_id: ctx.notebookId,
          document_etag: statusDocument.etag,
          host_id: options.instance,
          links: links.state(statusDocument),
        };
        const next = JSON.stringify(linked);

        // Composites that link each other follow each other's records, so publishing
        // an unchanged one would wake the other side to publish its own, and so on.
        if (next === published) {
          return Effect.void;
        }
        published = next;

        return report(Backend.Event.Links({ links: linked }));
      });
      /** The cells that read `name` from `cell`. */
      const readers = (cell: string, name: string) =>
        statusDocument.cells
          .values()
          .filter(
            (c) =>
              graph?.cells[c.id]?.parents?.some((p) => p === cell) &&
              graph.cells[c.id]?.refs.includes(name),
          )
          .map((c) => c.id)
          .toArray();
      const links = yield* Links.make({
        sources: new Sources.Sources(
          options.root ?? ".",
          options.grants ?? [],
          options.own,
        ),
        spool: options.spool,
        context: ctx,
        document: () => ctx.currentDocument?.() ?? statusDocument,
        runtime: () => live()?.id,
        publish: publishState,
        results,
        staged: (name, revision) =>
          [...chosen].some((captures) => {
            const held = captures.get(name)?.revision;
            return (
              held?.execution_id === revision.execution_id &&
              held.update === revision.update
            );
          }),
        readers,
        downstream: (cell, name) => {
          const reached = new Set<string>(readers(cell, name));

          for (const id of reached) {
            for (const other of statusDocument.cells.keys()) {
              if (graph?.cells[other]?.parents?.some((parent) => parent === id)) {
                reached.add(other);
              }
            }
          }

          return reached;
        },
        instance: options.instance,
        depth: options.linkDepth ?? 8,
        patience: Duration.fromInputUnsafe(options.linkTimeout ?? "5 minutes"),
        autorun: options.onCellChange === "autorun",
      });
      // ---- segments ------------------------------------------------------

      /** Publishes a segment's record as it stands now. */
      const publishSegment = (run: RunState, segment: Segment) =>
        report(Backend.Event.Segment({ segment: Run.record(run, segment) }));

      // ---- attempts ------------------------------------------------------

      /** Ends an attempt, which lets its run go on and unstages its blobs. */
      const end = (attempt: Attempt) =>
        Effect.suspend(() => {
          if (!attempts.delete(attempt)) {
            return Effect.void;
          }

          Deferred.doneUnsafe(attempt.done, Exit.void);

          return attempt.bridges.size > 0
            ? options.spool.settle(attempt.child.id)
            : Effect.void;
        });

      const attemptOf = (kind: string, childRun: string) => {
        for (const attempt of attempts) {
          if (attempt.kind === kind && attempt.childRun === childRun) {
            return attempt;
          }
        }

        return undefined;
      };

      /** Applies every record the execution children delivered. Runs under the lock. */
      const drain = Effect.suspend(() =>
        Effect.forEach(
          [...projections.values()],
          (projection) => projection.running()?.drain ?? Effect.void,
          { discard: true },
        ),
      );

      /** Reports a run's end once, whichever of its orchestration or a fault gets there. */
      const finish = (
        run: RunState,
        outcome: "succeeded" | "failed" | "cancelled",
        message?: string,
      ) =>
        Effect.suspend(() => {
          if (run.done) {
            return Effect.void;
          }

          run.done = true;

          // What a cancelled run left ends cancelled with it.
          return (run.fenced ? Effect.void : settle(run, true)).pipe(
            Effect.andThen(tell),
            Effect.andThen(
              report(Backend.Event.RunDone({ runId: run.id, outcome, message })),
            ),
          );
        });

      const fenceAll = () => {
        for (const run of runs.values()) {
          Run.fence(run);
        }
      };

      /**
       * Cancels the child run of each attempt `revoked` selects, by its id, and applies
       * what the children delivered meanwhile. Runs under the lock, after the fences.
       *
       * Each cancellation has taken effect when it returns, so a child run the
       * cancellation found queued never starts, and each start a child made before then
       * is published before the command that revoked it answers.
       */
      const revoke = (revoked: (attempt: Attempt) => boolean) =>
        Effect.gen(function* () {
          for (const attempt of attempts) {
            if (revoked(attempt)) {
              // The child may not let go of its run while a transfer of it waits.
              yield* Effect.all(
                [
                  attempt.child.cancel(attempt.childRun),
                  options.spool.cancel(attempt.child.id),
                ],
                { concurrency: "unbounded", discard: true },
              );
            }
          }

          yield* drain;
        });

      // ---- the composite runtime -----------------------------------------

      /** Ends the composite runtime because a child it relies on is gone or changed. */
      const fault = (reason: string) =>
        Effect.gen(function* () {
          const current = live();

          if (current === null) {
            return;
          }

          current.phase = "ended";

          // The runtime exited on its own, so each unfinished run fails with its reason
          // and an execution it started fails indeterminate, since no engine can say
          // what became of it. Core cancels the queued ones as the run ends. Each run is
          // settled before its fence, which would wake its orchestration to report it
          // cancelled, so the outcome is the same however the fibers interleave.
          for (const run of runs.values()) {
            if (!run.done) {
              for (const execution of run.executions.values()) {
                if (execution.state.status === "running") {
                  yield* results.complete(
                    execution,
                    Run.failure("indeterminate", reason),
                  );
                }
              }

              yield* finish(run, "failed", reason);
            }

            Run.fence(run);
          }

          const ending = shutdown(current);

          yield* report(Backend.Event.Exited({ runtimeId: current.id, reason }));
          yield* ending.pipe(Effect.forkIn(scope));
        });

      /**
       * Releases what a stopped or faulted composite runtime held: its links at once,
       * then every child runtime it started, every attempt on them, and its scope.
       *
       * The shutdown counts as under way from the call, before its effect runs, so a
       * later runtime that waits for shutdowns never misses it.
       */
      const shutdown = (current: Runtime) => {
        const settled = Deferred.makeUnsafe<void>();

        shutdowns.add(settled);
        links.reset();

        return Effect.gen(function* () {
          yield* publishState;
          // A child runtime still starting is among the children once its start settles,
          // or was halted, since the fences cut the starts short.
          yield* Effect.forEach([...current.starting.values()], Deferred.await, {
            discard: true,
          });
          yield* Effect.forEach(
            [...current.children.keys()],
            (kind) =>
              Effect.suspend(() => {
                const projection = projections.get(kind);
                const child = projection?.running();

                return projection === undefined || child === undefined
                  ? Effect.void
                  : halt(projection, child);
              }),
            { concurrency: "unbounded", discard: true },
          );
          yield* locked(
            Effect.gen(function* () {
              yield* drain;

              // Every child runtime the composite started has ended, so no attempt goes on.
              for (const attempt of attempts) {
                yield* end(attempt);
              }

              results.begin(null);
              current.phase = "ended";
            }),
          );

          yield* Scope.close(current.scope, Exit.void);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              shutdowns.delete(settled);
              Deferred.doneUnsafe(settled, Exit.void);
            }),
          ),
        );
      };

      // ---- the children's records ----------------------------------------

      /** Ends the composite runtime when the child runtime it started ended or was replaced. */
      const correlate = (kind: string, child: Protocol.Runtime) =>
        Effect.gen(function* () {
          const current = live();
          const held = current?.children.get(kind);

          if (current === null || held === undefined || current.starting.has(kind)) {
            return;
          }

          if (child.id === held && child.state.status === "ended") {
            const { outcome } = child.state;
            const why = outcome.kind === "failed" ? outcome.message : null;

            return yield* fault(
              `The ${kind} engine's runtime ended${why === null ? "" : `. ${why}`}`,
            );
          }

          if (child.id !== held && child.state.status !== "ended") {
            return yield* fault(`The ${kind} engine's runtime was replaced`);
          }
        });

      /** Withdraws the binding `id` once the child of `kind` that declared it lost it. */
      const withdraw = (current: Runtime, kind: string, id: string) =>
        Effect.gen(function* () {
          const target = current.bindings.get(id);

          // Another engine can hold the same name, and an earlier runtime of the child
          // can have lost it, so the child's own records decide.
          if (
            target === undefined ||
            target.child !== projections.get(kind)?.running() ||
            (yield* offered(target, id)) !== undefined
          ) {
            return;
          }

          current.bindings.delete(id);
          yield* report(Backend.Event.BindingRemoved({ runtimeId: current.id, id }));
        });

      /** Handles one record of an execution child's log, in log order. */
      const observe = (kind: string, record: Child.Record) =>
        Effect.gen(function* () {
          if (record._tag === "Invalid") {
            return yield* fault(
              `The ${kind} engine broke the protocol: ${record.message}`,
            );
          }

          const current = runtime;

          // The coordinator's account of the child is gone, as when it dropped records
          // the coordinator never saw or its engine's process was retired, so a runtime
          // that holds the child faults, and the next run opens a fresh one.
          if (record._tag === "Lost") {
            return current !== null &&
              (current.children.has(kind) || current.starting.has(kind))
              ? yield* fault(`The ${kind} engine lost its records: ${record.message}`)
              : undefined;
          }

          if (record._tag === "Runtime") {
            return yield* correlate(kind, record.runtime);
          }

          if (current === null || current.phase === "ended") {
            return;
          }

          if (record._tag === "BindingRemoved") {
            return yield* withdraw(current, kind, record.id);
          }

          if (record._tag === "Analysis") {
            const written = current.written.get(kind);

            if (written?.etag !== record.analysis.document_etag) {
              return;
            }
            current.written.set(kind, { ...written, analysis: record.analysis });

            return yield* tell;
          }

          if (record._tag !== "Run") {
            return yield* current.mirror.observe(kind, record);
          }

          const attempt = attemptOf(kind, record.run.id);

          // A child publishes a run's completion after its executions and items.
          if (attempt !== undefined && record.run.state.status === "completed") {
            yield* end(attempt);
          }
        });

      for (const { engine, connection } of options.engines) {
        projections.set(
          engine.kind,
          yield* Projection.make({
            notebookId: ctx.notebookId,
            engine,
            connection,
            // A record that cannot be applied would end the child's feed, and with it
            // every run that waits for a later record.
            observe: (record) =>
              Effect.catchDefect(observe(engine.kind, record), (defect) =>
                Effect.logError("mori.engine.record_failed", Cause.die(defect)).pipe(
                  Effect.annotateLogs({
                    notebook_id: ctx.notebookId,
                    engine: engine.kind,
                    record: record._tag,
                  }),
                  Effect.andThen(
                    fault(
                      `A record of the ${engine.kind} engine could not be applied: ${describe(defect)}`,
                    ),
                  ),
                ),
              ),
            locked,
          }),
        );
      }

      const analyzer = yield* Analysis.make(
        projections,
        options.languages,
        options.missing,
      );

      /**
       * Deletes the live values whose cells left the document from the children that hold
       * them, unless a run is using them. A child otherwise learns of a deletion with the
       * next run of its engine, and clients could change a value that no cell declares.
       * The child withdraws the binding, which withdraws the forwarded one.
       */
      const pruneLive = Effect.suspend(() => {
        const current = live();

        if (current === null || current.bindings.size === 0) {
          return Effect.void;
        }

        return Effect.forEach(
          [...current.children.keys()].flatMap((kind) => projections.get(kind) ?? []),
          (projection) => {
            const child = projection.running();

            return child?.bindings === undefined
              ? Effect.void
              : writing.withPermits(1)(
                  // A run writes its cells in a turn of its own, so one that began before
                  // this turn finds them again when it is admitted.
                  Effect.suspend(() =>
                    runs.values().some((run) => !run.done)
                      ? Effect.void
                      : removeLive(projection, child),
                  ),
                );
          },
          { discard: true },
        );
      });

      /** Deletes from `child` the live cells that the document no longer holds. */
      const removeLive = Effect.fnUntraced(function* (
        projection: Projection.Projection,
        child: Child.Child,
      ) {
        const document = ctx.currentDocument?.() ?? statusDocument;
        const deleted = [...(yield* child.document).cells.values()].filter((cell) => {
          const owner = projection.owner(cell.id);

          return (
            owner?.kind === "cell" &&
            !document.cells.has(owner.id) &&
            projection.engine.forms.declares(cell.code).length > 0
          );
        });

        if (deleted.length > 0) {
          // The next run writes the whole document, so a refused edit is made up for.
          yield* Effect.ignore(
            child.edit(
              deleted.map((cell) => ({
                kind: "delete_cell",
                id: Protocol.Schemas.CellId.make(cell.id),
                base_etag: cell.etag,
              })),
            ),
          );
        }
      });

      /** The bindings a composite cell declares, as its engine reads the code below the marker. */
      const declares = (code: string): ReadonlyArray<Engine.Declares> => {
        const { kind, body } = Grammar.parse(code);

        return (
          options.engines
            .find(({ engine }) => engine.kind === kind)
            ?.engine.forms.declares(body) ?? []
        );
      };

      /**
       * Asks for a run of the cells that read a committed value, in a fiber of the runtime.
       *
       * Only the analysis of the document says which cells those are, and an engine can
       * take long over it. So a commit never waits here, since every later command waits
       * for the commit. The notebook declines a run for a document an edit replaced
       * meanwhile, and the readers are then found in the new one. When an analysis fails,
       * the next one that succeeds asks again.
       */
      const rerun = Effect.suspend(() => {
        const current = live();
        const schedule = ctx.schedule;

        if (
          options.onCellChange !== "autorun" ||
          schedule === undefined ||
          current === null ||
          current.rerunning ||
          current.changed.size === 0
        ) {
          return Effect.void;
        }
        const latest = () => ctx.currentDocument?.() ?? statusDocument;

        current.rerunning = true;

        return Effect.gen(function* () {
          while (current.changed.size > 0 && live() === current) {
            const document = latest();
            const analysis = yield* Effect.option(analyzer.latest(document));

            if (latest().version !== document.version) {
              continue;
            }

            if (Option.isNone(analysis)) {
              return;
            }
            const changed = [...current.changed];
            const readers = [...document.cells.values()].flatMap((cell) => {
              const refs = analysis.value.cells[cell.id]?.refs ?? [];

              // A cell that computes with a value it declares itself does not refer to it.
              const own = new Set(
                declares(cell.code).flatMap(({ name, read }) => (read ? [name] : [])),
              );

              return changed.some((id) => refs.includes(id) || own.has(id))
                ? [cell.id]
                : [];
            });

            const requests = [...current.requests];

            current.changed.clear();
            current.requests.clear();

            if (
              (yield* schedule(current.id, document.version, readers, requests)) ===
                null &&
              latest().version !== document.version
            ) {
              for (const id of changed) {
                current.changed.add(id);
              }
              // A commit that came meanwhile is the later one.
              const later = [...current.requests];

              current.requests.clear();
              for (const requestId of [...requests, ...later]) {
                current.requests.add(requestId);
              }
            }
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              current.rerunning = false;
            }),
          ),
          Effect.forkIn(current.scope),
          Effect.asVoid,
        );
      });

      // ---- orchestration -------------------------------------------------

      const markdown = (run: RunState, exec: Results.Execution) =>
        Effect.gen(function* () {
          const body = infoOf(run, exec.cell)?.parsed.body ?? "";
          const html = marked.parse(body, { async: false });

          yield* results.start(exec);
          yield* results.display(
            exec,
            // The source rides beside the HTML for clients that draw Markdown.
            Bundle.make({
              "text/html": `<div class="markdown">${html}</div>`,
              "text/markdown": body,
            }),
            null,
          );
          yield* results.complete(exec, { kind: "succeeded" });
        });

      /** The revisions that the names a cell reads hold now. */
      const readsOf = (run: RunState, cell: string): Results.Reads =>
        Object.fromEntries(
          (run.analysis?.cells[cell]?.refs ?? []).map((name) => [
            name,
            results.binding(name)?.revision ?? null,
          ]),
        );

      /**
       * Completes the cells of `run` that a step could not run, once every cell above them
       * ended, with the revisions they would have read. At the end of a run nothing more
       * can end, so `last` completes the rest as well.
       */
      const settle = (run: RunState, last = false) =>
        Effect.gen(function* () {
          for (const [cell, outcome] of run.settling) {
            const exec = run.executions.get(cell);
            const node = run.analysis?.cells[cell];
            const waits = (node?.parents ?? []).some((parent) => {
              const above = run.executions.get(parent);

              // A cell that fails binds nothing, so a cycle waits for none of its members.
              return (
                above !== undefined &&
                above.state.status !== "completed" &&
                run.settling.get(parent)?.kind !== "failed"
              );
            });

            if (waits && !last) {
              continue;
            }
            run.settling.delete(cell);
            if (exec !== undefined) {
              yield* results.complete(exec, outcome, readsOf(run, cell));
            }
          }
        });

      /**
       * The executions of `cells` that a step can run. The others are disabled, wait for a
       * manual ancestor, have an error in the run's analysis, or read from a cell that did
       * not succeed.
       */
      const gate = (run: RunState, cells: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const runnable: Array<Results.Execution> = [];

          for (const cell of cells) {
            const exec = run.executions.get(cell);
            const source = run.document.cells.get(cell);

            if (
              exec === undefined ||
              source === undefined ||
              exec.state.status === "completed"
            ) {
              continue;
            }
            const outcome = Run.prevented(run, source);

            if (outcome === undefined) {
              runnable.push(exec);
            } else {
              run.settling.set(cell, outcome);
              yield* settle(run);
            }
          }

          return runnable;
        });

      /** Starts a child runtime for `kind` in the composite runtime, unless one is live. */
      const ensureRuntime = Effect.fnUntraced(function* (kind: string) {
        const current = live();
        const projection = projections.get(kind);
        const ended = new Child.ChildError({ message: "The runtime ended" });

        if (current === null || projection === undefined) {
          return yield* ended;
        }

        // The child runtimes of an earlier composite runtime end before this one starts
        // any, so it never adopts one of them.
        yield* Effect.forEach([...shutdowns], Deferred.await, { discard: true });

        const child = yield* projection.execution;
        const held = current.children.get(kind);

        if (held !== undefined && (yield* child.live)?.id === held) {
          return child;
        }

        yield* Effect.uninterruptibleMask((restore) =>
          Effect.suspend(() => {
            // Checking the runtime and registering the start are one synchronous step, so
            // a shutdown either waits for this start or the start sees the runtime
            // stopping and never begins.
            if (live() !== current) {
              return Effect.fail(ended);
            }

            const settled = Deferred.makeUnsafe<void>();

            current.starting.set(kind, settled);

            return restore(child.start).pipe(
              Effect.tap((begun) =>
                Effect.sync(() => {
                  current.children.set(kind, begun.id);
                }),
              ),
              // An engine may never finish starting. The run that gives it up stops it,
              // so a shutdown that waits for the start finds nothing left running.
              Effect.onInterrupt(() => halt(projection, child)),
              Effect.ensuring(
                Effect.sync(() => {
                  current.starting.delete(kind);
                  Deferred.doneUnsafe(settled, Exit.void);
                }),
              ),
            );
          }),
        );

        if (live() !== current) {
          return yield* ended;
        }

        return child;
      });

      /** Runs one engine segment, holding the captures it chooses until it ends. */
      const segment = (run: RunState, kind: string, step: Plan.Step, record: Segment) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const captures = new Map<string, Staged>();

            chosen.add(captures);

            return captures;
          }),
          (captures) => evaluate(run, kind, step, record, captures),
          (captures) =>
            Effect.sync(() => {
              chosen.delete(captures);

              // A link keeps publishing a sample the segment chose and never read.
              if (captures.size > 0) {
                links.changed();
              }
            }),
        );

      /** What a cell of `run` gets for `name` of another engine, or why it gets nothing. */
      const given = (run: RunState, name: string): Staged | string => {
        const revision = results.binding(name)?.revision;
        const refused = run.refused.get(name);

        if (revision === undefined) {
          return `${name} is not bound, because the cell that defines it ran without binding it`;
        }
        if (refused !== undefined && Graph.sameRevision(refused.revision, revision)) {
          return `${name} cannot cross to another engine: ${refused.reason}`;
        }
        const found = newest(name);

        return found === undefined || found === "gone"
          ? `The bytes that were read of ${name} are gone from the disk`
          : found;
      };

      /** Runs one engine segment of a composite run as one child run. */
      const evaluate = Effect.fnUntraced(function* (
        run: RunState,
        kind: string,
        step: Plan.Step,
        record: Segment,
        staged: Map<string, Staged>,
      ) {
        const projection = projections.get(kind);

        if (projection === undefined) {
          return;
        }

        const accepts = projection.engine.forms.accepts;

        const runnable = yield* locked(
          Effect.gen(function* () {
            const ready: Array<Results.Execution> = [];

            // Cells come in plan order, so a cell that fails here makes its readers
            // later in the step skip.
            for (const cell of step.cells) {
              const [exec] = yield* gate(run, [cell]);

              if (exec === undefined) {
                continue;
              }

              const reads = foreignReads(run, cell).map(
                (name) => [name, given(run, name)] as const,
              );
              const missing = reads.find(([, value]) => typeof value === "string");

              for (const [name, value] of reads) {
                if (typeof value !== "string") {
                  staged.set(name, value);
                }
              }
              if (missing === undefined) {
                ready.push(exec);
              } else {
                const [name, reason] = missing;
                const definer = run.analysis?.definers.get(name);

                // Reading its values is the first thing that the cell does.
                yield* results.start(exec);
                yield* results.complete(
                  exec,
                  Run.failure(
                    "transfer",
                    String(reason),
                    definer === undefined ? [] : [Run.defines(definer, name)],
                  ),
                  readsOf(run, cell),
                );
              }
            }

            return ready;
          }),
        );

        if (runnable.length === 0 || run.fenced) {
          return;
        }

        // A fenced run's unfinished executions end cancelled with the run instead.
        const failAll = (message: string) =>
          locked(
            Effect.forEach(
              runnable,
              (exec) =>
                run.fenced
                  ? Effect.void
                  : results.complete(
                      exec,
                      Run.failure("engine", message),
                      readsOf(run, exec.cell),
                    ),
              { discard: true },
            ),
          );

        const opened = yield* unlessFenced(run, ensureRuntime(kind)).pipe(
          Effect.result,
        );

        if (Result.isFailure(opened)) {
          return yield* failAll(opened.failure.message);
        }

        if (opened.success === undefined || run.fenced) {
          return;
        }

        const child = opened.success;
        const analysis = run.analysis;
        const cells = [...run.document.cells.values()].filter(
          (cell) => analysis?.info.get(cell.id)?.engine === kind,
        );
        const requested = new Set(runnable.map((exec) => exec.cell));
        const needed = new Set(
          runnable.flatMap((exec) => foreignReads(run, exec.cell)),
        );
        const read = new Set(cells.flatMap((cell) => foreignReads(run, cell.id)));
        const config = {
          column: null,
          disabled: false,
          hide_code: false,
          expand_output: false,
        };
        const bridged = [...read].filter(accepts).sort();
        const forms = child.forms;
        const loaded = runtime?.loaded.get(kind) ?? new Map<string, Staged>();
        // A bridge an earlier segment loaded at the same revision still holds it.
        // Loading it again would make the child rerun its readers under new revisions
        // and outdate what other engines already read from them.
        const loads = (name: string) => {
          const held = staged.get(name);
          const before = loaded.get(name);

          return (
            needed.has(name) &&
            (held === undefined ||
              before === undefined ||
              before.digest !== held.digest ||
              before.revision.execution_id !== held.revision.execution_id ||
              before.revision.update !== held.revision.update)
          );
        };

        const before = yield* unlessFenced(run, child.document);

        if (before === undefined) {
          return;
        }

        const bridges = bridged.map((name): Projection.Entry => {
          const held = staged.get(name);
          const code = needed.has(name)
            ? forms.load(
                name,
                held === undefined
                  ? null
                  : (options.spool.blob(held.digest)?.handle ?? null),
              )
            : (projection.bridgeCode(before, name) ?? forms.load(name, null));

          return { id: projection.bridge(name), code, name: "_", config };
        });
        const entries: Array<Projection.Entry> = [
          ...bridges,
          ...cells.map((cell) => ({
            id: projection.cell(cell.id),
            code: analysis?.info.get(cell.id)?.parsed.body ?? "",
            name: cell.name,
            config: cell.config,
          })),
        ];

        const written = yield* unlessFenced(
          run,
          writing.withPermits(1)(projection.write(child, entries)),
        ).pipe(Effect.result);

        if (Result.isFailure(written)) {
          return yield* failAll(written.failure.message);
        }

        if (written.success === undefined) {
          return;
        }

        const { etags, document: etag } = written.success;

        if (analysis !== null && runtime?.written.get(kind)?.etag !== etag) {
          runtime?.written.set(kind, {
            etag,
            source: sourceOf(analysis, kind),
            analysis: null,
          });
        }
        const request = [
          ...bridged.flatMap((name) => (loads(name) ? [projection.bridge(name)] : [])),
          ...cells.flatMap((cell) =>
            requested.has(cell.id) ? [projection.cell(cell.id)] : [],
          ),
        ].flatMap((id) => {
          const etag = etags.get(id);

          return etag === undefined ? [] : [{ id, etag }];
        });

        // One admission step: the fence, the staged blobs, and the child's answer
        // change together, under the lock that cancellation takes.
        const admitted = yield* locked(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const current = runtime;

              if (run.fenced || current === null || current.phase === "ended") {
                return { _tag: "Fenced" } as const;
              }

              // A segment that reads no value of another engine never waits for the spool,
              // which another notebook may keep busy.
              const stages = staged.size > 0;

              if (stages) {
                yield* unlessFenced(
                  run,
                  options.spool.stage(
                    child.id,
                    [...staged.values()].map((held) => held.digest),
                  ),
                );
              }

              // A cancellation fences the run before it takes the lock held here.
              if (run.fenced) {
                if (stages) {
                  yield* options.spool.settle(child.id);
                }

                return { _tag: "Fenced" } as const;
              }

              const answer = yield* child.run(request).pipe(Effect.result);

              if (Result.isFailure(answer)) {
                if (stages) {
                  yield* options.spool.settle(child.id);
                }

                return { _tag: "Refused", message: answer.failure.message } as const;
              }

              const attempt: Attempt = {
                kind,
                child,
                run,
                segment: record,
                childRun: answer.success.id,
                planned: new Map(
                  runnable.map((exec) => [projection.cell(exec.cell), exec]),
                ),
                bridges: new Map(
                  [...staged].map(([name, held]) => [projection.bridge(name), held]),
                ),
                failures: new Map(),
                done: Deferred.makeUnsafe<void>(),
                abandoned: false,
              };

              attempts.add(attempt);
              current.loaded.set(kind, new Map([...loaded, ...staged]));

              for (const [name, held] of staged) {
                const blob = options.spool.blob(held.digest);

                if (blob !== undefined) {
                  record.inputs.set(projection.bridge(name), {
                    name,
                    revision: held.revision,
                    digest: held.digest,
                    encoding: blob.handle.endsWith(".arrow") ? "arrow" : "json",
                    bytes: blob.bytes,
                    capture_ms: results.capture(name, held.revision)?.ms ?? null,
                    materialize_ms: null,
                  });
                }
              }

              if (record.inputs.size > 0) {
                yield* publishSegment(run, record);
              }

              return { _tag: "Admitted", attempt } as const;
            }),
          ),
        );

        if (admitted._tag === "Fenced") {
          return;
        }

        if (admitted._tag === "Refused") {
          return yield* failAll(admitted.message);
        }

        // The run goes on once its attempt ended, so an engine never holds two.
        yield* Deferred.await(admitted.attempt.done).pipe(
          Trace.span("Child.completed", {
            engine: kind,
            child_id: child.id,
            run_id: admitted.attempt.childRun,
          }),
        );

        // The child's runtime may report its end after the attempt's. The report says why it
        // ended, and an attempt whose report is not there yet faults the runtime here.
        if (admitted.attempt.abandoned) {
          yield* locked(
            Effect.andThen(
              drain,
              Effect.suspend(() =>
                run.fenced ? Effect.void : fault(`The ${kind} engine's runtime ended`),
              ),
            ),
          );
        }

        yield* locked(
          Effect.forEach(
            runnable.filter((exec) => exec.state.status !== "completed"),
            (exec) =>
              run.fenced
                ? Effect.void
                : results.complete(
                    exec,
                    Run.failure(
                      "indeterminate",
                      `The ${kind} engine did not run this cell`,
                    ),
                    readsOf(run, exec.cell),
                  ),
            { discard: true },
          ),
        );
      });

      /**
       * Ends a run whose orchestration broke off, as `failed` with what went wrong, or as
       * `cancelled` when its runtime ended first. The engines let go of its child runs
       * before, as they do before a cancelled run ends.
       */
      const abandon = Effect.fnUntraced(function* (
        run: RunState,
        cause: Cause.Cause<never>,
      ) {
        if (Cause.hasInterruptsOnly(cause)) {
          return yield* finish(run, "cancelled");
        }

        yield* Effect.logError("mori.run.died", cause).pipe(
          Effect.annotateLogs({ run_id: run.id }),
        );
        const mine = [...attempts].filter((attempt) => attempt.run === run);

        yield* locked(
          Effect.andThen(
            Effect.sync(() => Run.fence(run)),
            revoke((attempt) => mine.includes(attempt)),
          ),
        );
        yield* Effect.forEach(mine, (attempt) => Deferred.await(attempt.done), {
          discard: true,
        });
        yield* finish(run, "failed", describe(Cause.squash(cause)));
      });

      /**
       * Lets go of what `name` had before `revision`, now that a newer value of it is kept.
       * A segment under way may have chosen the older one and not staged it yet.
       */
      const trim = (name: string, revision: Protocol.Revision) =>
        Effect.suspend(() => {
          const needed = results.supersede(name, revision);

          return needed === null
            ? Effect.void
            : options.spool.release(
                Results.owner(revision.execution_id),
                new Set([
                  ...needed,
                  ...[...chosen].flatMap((captures) =>
                    [...captures.values()].map(({ digest }) => digest),
                  ),
                ]),
              );
        });

      /**
       * Reads what `name` holds from its engine and keeps it, unless it was read at that
       * revision before. The first answer counts, also for every later cell of the run when
       * the value could not cross. No lock is held, so a cancellation ends the read.
       */
      const take = Effect.fnUntraced(function* (run: RunState, name: string) {
        for (;;) {
          const revision = results.binding(name)?.revision;
          const mirror = runtime?.mirror;
          const before = run.refused.get(name)?.revision;

          if (
            run.fenced ||
            mirror === undefined ||
            revision === undefined ||
            kept(name, revision) !== undefined ||
            (before !== undefined && Graph.sameRevision(before, revision))
          ) {
            return;
          }
          const refuse = (reason: string) => {
            run.refused.set(name, { revision, reason });
          };
          const began = Date.now();
          const read = yield* unlessFenced(
            run,
            Effect.result(mirror.read(name, revision)),
          );
          const ms = Date.now() - began;

          if (read === undefined) {
            return;
          }
          if (Result.isFailure(read)) {
            return refuse(read.failure.message);
          }
          const value = read.success;

          if (value !== null && "refused" in value) {
            return refuse(value.refused);
          }
          if (value !== null && "chunks" in value) {
            // The disk may take its time, and a cancelled run leaves at once. The notebook
            // files what the spool pins all the same, so its release finds the pin.
            const keeping = yield* options.spool
              .keep(Results.owner(revision.execution_id), name, value)
              .pipe(
                Effect.tap(({ digest }) =>
                  Effect.sync(() => results.file(name, revision, digest, ms)),
                ),
                Effect.result,
                Effect.tap((answer) =>
                  Result.isSuccess(answer)
                    ? Effect.forkIn(trim(name, revision), scope)
                    : Effect.void,
                ),
                Effect.forkIn(scope),
              );
            const answer = yield* unlessFenced(run, Fiber.join(keeping));

            return answer !== undefined && Result.isFailure(answer)
              ? refuse(answer.failure.message)
              : undefined;
          }
          // The engine is ahead of what its records told so far.
          yield* locked(drain);

          if (Graph.sameRevision(results.binding(name)?.revision, revision)) {
            return refuse("its engine no longer holds it");
          }
        }
      });

      /**
       * Reads the values that cells of `run` still need from other engines, or from the
       * engine `kind` alone.
       */
      const collect = (run: RunState, kind?: string) =>
        Effect.suspend(() => {
          const names = new Set(
            run.executions
              .values()
              .filter(({ state }) => state.status !== "completed")
              .flatMap(({ cell }) => foreignReads(run, cell)),
          );

          return Effect.forEach(
            names.values().filter((name) => {
              const definer = run.analysis?.definers.get(name) ?? "";

              return kind === undefined || infoOf(run, definer)?.engine === kind;
            }),
            (name) => take(run, name),
            { discard: true },
          );
        });

      /** Runs one step of a plan. */
      const work = Effect.fnUntraced(function* (
        run: RunState,
        step: Plan.Step,
        record: Segment,
      ) {
        if (step.engine === "md") {
          for (const exec of yield* locked(gate(run, step.cells))) {
            // The start reads the fence in the same step, so a cancelled run starts
            // nothing.
            yield* locked(
              Effect.suspend(() => (run.fenced ? Effect.void : markdown(run, exec))),
            );
          }
        } else if (step.engine === "link") {
          for (const exec of yield* locked(gate(run, step.cells))) {
            const cell = run.document.cells.get(exec.cell);
            const generation = runtime?.id;
            if (!cell || !generation || run.fenced) {
              continue;
            }
            yield* results.start(exec);
            const result = yield* Effect.result(
              unlessFenced(run, links.run(cell, generation, exec)),
            );
            yield* results.complete(
              exec,
              run.fenced
                ? { kind: "cancelled" }
                : Result.isFailure(result)
                  ? Run.failure(
                      result.failure.kind === "link-cycle" ? "link-cycle" : "link",
                      result.failure.message,
                    )
                  : { kind: "succeeded" },
            );
          }
        } else if (step.engine === null) {
          yield* locked(gate(run, step.cells));
        } else {
          yield* segment(run, step.engine, step, record);
        }

        yield* locked(settle(run));
        // The engine's next step waits for this one, so no cell has changed a value yet.
        if (step.engine !== null) {
          yield* collect(run, step.engine);
        }
      });

      /** What a plan needs to know of the values that `current` holds. */
      const holding = (current: Runtime | null): Plan.Input["state"] => ({
        latest: results.latest,
        revision: (name) => results.binding(name)?.revision,
        binder: (name) => results.binding(name)?.cell,
        runtimeId: current?.id,
        readable: (name, revision) => kept(name, revision) !== "gone",
        loaded: (engine, name, revision) => {
          const held = current?.loaded.get(engine)?.get(name)?.revision;

          return (
            held?.execution_id === revision.execution_id &&
            held.update === revision.update
          );
        },
      });

      const orchestrate = Effect.fnUntraced(function* (run: RunState) {
        const analysis = yield* unlessFenced(run, analyzer.hold(run.document)).pipe(
          Effect.result,
        );

        if (Result.isFailure(analysis)) {
          return yield* finish(run, "failed", analysis.failure.message);
        }

        if (analysis.success === undefined || run.fenced) {
          return yield* finish(run, "cancelled");
        }

        const result = analysis.success;

        run.analysis = result;

        const plan = yield* locked(
          Effect.gen(function* () {
            const current = runtime;
            const made = Plan.make({
              document: run.document,
              analysis: result,
              requested: run.requested,
              mode: options.onCellChange,
              contained: (kind) => projections.get(kind)?.engine.contained === true,
              state: holding(current),
            });

            run.waiting = made.waiting;
            yield* Run.plan(results, run, made.cells);

            run.segments = made.steps.map((step): Segment => ({
              id: Ids.make("seg"),
              engine: step.engine,
              executions: step.cells.flatMap((cell) => run.executions.get(cell) ?? []),
              inputs: new Map(),
            }));

            for (const record of run.segments) {
              yield* publishSegment(run, record);
            }

            return made;
          }),
        );

        // The engines are at rest, so each value is what its cell and those after it left.
        yield* collect(run);

        // Steps go on side by side where the plan lets them. One lets go of those that wait
        // for it however it ends, also when the fence kept it from beginning.
        const ended = plan.steps.map(() => Deferred.makeUnsafe<void>());

        yield* Effect.forEach(
          plan.steps.entries(),
          ([index, step]) => {
            const record = run.segments[index];

            return Effect.forEach(
              step.after,
              (before) => (ended[before] ? Deferred.await(ended[before]) : Effect.void),
              { discard: true },
            ).pipe(
              Effect.andThen(
                Effect.suspend(() =>
                  run.fenced || record === undefined
                    ? Effect.void
                    : work(run, step, record),
                ),
              ),
              Effect.ensuring(
                Effect.suspend(() =>
                  ended[index]
                    ? Deferred.succeed(ended[index], undefined)
                    : Effect.void,
                ),
              ),
            );
          },
          { concurrency: "unbounded", discard: true },
        );

        yield* finish(
          run,
          run.fenced ? "cancelled" : Run.failed(run) ? "failed" : "succeeded",
        );
      });

      /** The engines the latest document's cells name, in the order the host lists them. */
      const needed = () => {
        const kinds = new Set(
          [...statusDocument.cells.values()].map(
            (cell) => Grammar.parse(cell.code).kind,
          ),
        );

        return options.engines.flatMap(({ engine }) =>
          kinds.has(engine.kind) ? [engine.kind] : [],
        );
      };

      // Each cell of an engine's kind as a run writes it into the engine's projection.
      const engineCells = (kind: string) => {
        const document = ctx.currentDocument?.() ?? statusDocument;

        return [...document.cells.values()].flatMap((cell): Array<Projection.Entry> => {
          const parsed = Grammar.parse(cell.code);
          const projection = projections.get(kind);

          return parsed.kind === kind && projection !== undefined
            ? [
                {
                  id: projection.cell(cell.id),
                  code: parsed.body,
                  name: cell.name,
                  config: cell.config,
                },
              ]
            : [];
        });
      };
      /** The analysis of the latest document with what the runtime found in its cells. */
      const informed = (result: Analysis.Result) => {
        const current = live();
        const readings = [...(current?.written ?? [])].flatMap(
          ([kind, { source, analysis }]) => {
            const projection = projections.get(kind);

            return projection === undefined ||
              analysis === null ||
              source !== sourceOf(result, kind)
              ? []
              : [
                  [
                    kind,
                    {
                      projection,
                      analysis,
                      loaded: current?.loaded.get(kind) ?? new Map<string, Staged>(),
                    },
                  ] as const,
                ];
          },
        );

        return readings.length === 0
          ? result.cells
          : Analysis.informed(result, new Map(readings), results.binding);
      };
      /**
       * Reports what the runtime found in the cells of the document. While an analysis of
       * the document is under way, that one takes the finding in.
       */
      const tell: Effect.Effect<void> = Effect.suspend(() => {
        const current = live();

        if (
          current === null ||
          current.written.size === 0 ||
          graph === undefined ||
          graph.etag !== (ctx.currentDocument?.() ?? statusDocument).etag
        ) {
          return Effect.void;
        }
        const cells = informed(graph);
        const next = JSON.stringify(cells);

        if (next === told) {
          return Effect.void;
        }
        told = next;

        return report(
          Backend.Event.Analyzed({
            runtimeId: current.id,
            documentEtag: graph.etag,
            cells,
          }),
        );
      });
      /**
       * Tries a cell in the child that runs it, which alone knows the types of the values
       * that other engines handed over. The composite checks what no engine can see, such
       * as a name that a cell of another engine reads.
       */
      const rehearse = Effect.fnUntraced(function* ({
        document,
        cellId,
        admit,
      }: Backend.Rehearsal) {
        const untried = Effect.as(admit, Backend.Rehearsed.Fits({ drop: Effect.void }));
        const analysis = yield* analyzer.hold(document);
        const broken = [...document.cells.values()].flatMap(({ id }) => {
          const error = Analysis.blocking(analysis.cells[id]);

          return error === undefined ? [] : [{ cellId: id, error }];
        });
        const own = broken.find((cell) => cell.cellId === cellId);

        if (own !== undefined) {
          return Backend.Rehearsed.Refused(own);
        }
        if (broken.length > 0) {
          const before = yield* analyzer.hold(
            ctx.currentDocument?.() ?? statusDocument,
          );
          const found = broken.find(
            ({ cellId: id }) => Analysis.blocking(before.cells[id]) === undefined,
          );

          if (found !== undefined) {
            return Backend.Rehearsed.Refused(found);
          }
        }
        const current = live();
        const cell = document.cells.get(cellId);
        const info = analysis.info.get(cellId);
        const kind = info?.engine;
        const projection = projections.get(kind ?? "");
        const child = projection?.running();

        if (
          current === null ||
          cell === undefined ||
          info === undefined ||
          projection === undefined ||
          child?.rehearse === undefined ||
          typeof kind !== "string" ||
          !current.children.has(kind)
        ) {
          return yield* untried;
        }
        const state = holding(current);
        const alone =
          Plan.make({
            document,
            analysis,
            requested: [cellId],
            mode: "lazy",
            contained: () => true,
            state,
          }).cells.length === 1;
        const held = yield* child.document;
        const others = [...document.cells.values()].filter(
          ({ id }) => id !== cellId && analysis.info.get(id)?.engine === kind,
        );
        const bridges = new Set(
          [...held.cells.keys()].flatMap((id) => {
            const owner = projection.owner(id);

            return owner?.kind === "bridge" ? [owner.name] : [];
          }),
        );
        const reads = foreignReads({ analysis }, cellId).filter(
          projection.engine.forms.accepts,
        );

        // The child has to hold the document as it is, and every value that the cell reads.
        if (
          !alone ||
          reads.some((name) => {
            const revision = state.revision(name);

            return (
              !bridges.has(name) ||
              revision === undefined ||
              !state.loaded(kind, name, revision)
            );
          }) ||
          others.some(
            ({ id }) =>
              held.cells.get(projection.cell(id))?.code !==
              analysis.info.get(id)?.parsed.body,
          )
        ) {
          return yield* untried;
        }
        const tried = yield* child.rehearse(
          {
            id: Protocol.Schemas.CellId.make(projection.cell(cellId)),
            code: info.parsed.body,
            name: cell.name,
            config: cell.config,
          },
          admit,
        );

        if (tried._tag !== "Refused") {
          return tried;
        }
        const owner = projection.owner(tried.cellId);
        const id = Protocol.Schemas.CellId.make(
          owner?.kind === "cell" ? owner.id : cellId,
        );
        const parsed = analysis.info.get(id)?.parsed ?? info.parsed;

        return Backend.Rehearsed.Refused({
          cellId: id,
          error: {
            ...tried.error,
            range: Grammar.shift(tried.error.range, parsed),
            related: [],
          },
        });
      });

      /**
       * Asks the child that runs a cell, which knows the inputs of its own engine. A value
       * that passes through another engine on the way ends there.
       */
      const solve = Effect.fnUntraced(function* (question: Backend.Question) {
        const { document, cellId, place, target, within, patience, input } = question;
        const analysis = yield* analyzer.hold(document);
        const kind = analysis.info.get(cellId)?.engine;
        const projection = projections.get(kind ?? "");
        const child = projection?.running();
        const outdated: Solved = {
          kind: "refused",
          reason: "outdated",
          message: "This result is out of date. Run its cell again",
          inputs: [],
        };

        if (projection === undefined || live() === null) {
          return outdated;
        }
        if (child?.solve === undefined) {
          return {
            ...outdated,
            reason: "no-input",
            message: "No input leads to this result",
          } satisfies Solved;
        }
        const held = yield* child.document;
        const etagOf = (id: string) => {
          const cell = held.cells.get(projection.cell(id));

          return cell?.code === analysis.info.get(id)?.parsed.body
            ? cell?.etag
            : undefined;
        };
        const etag = etagOf(cellId);
        // The cells on the way run as the child has them, so those have to be current too.
        const stale = [...document.cells.values()].some(
          ({ id }) =>
            analysis.info.get(id)?.engine === kind &&
            held.cells.has(projection.cell(id)) &&
            etagOf(id) === undefined,
        );

        return etag === undefined || stale
          ? outdated
          : yield* child.solve({
              cell_id: Protocol.Schemas.CellId.make(projection.cell(cellId)),
              etag: Protocol.Schemas.Etag.make(etag),
              ...(place !== null && { place }),
              target,
              time_ms: patience,
              ...(within !== null && { within }),
              ...(input !== null && { input }),
            });
      });

      const backend: Backend.Backend<Prepared> = {
        queryRelation: (executionId, revision, query) =>
          Effect.suspend(() => {
            const held = results.execution(executionId)?.table;
            if (
              !held ||
              held.descriptor.revision !== revision ||
              !held.child.queryRelation ||
              held.child.lost()
            ) {
              return Effect.succeed(null);
            }
            return held.child
              .queryRelation(held.execution, revision, query)
              .pipe(
                Effect.mapError(
                  (error) => new Backend.BackendError({ message: error.message }),
                ),
              );
          }),
        exportRelation: (executionId, revision, format, selection, destination) =>
          Effect.suspend(() => {
            const held = results.execution(executionId)?.table;
            if (
              !held ||
              held.descriptor.revision !== revision ||
              !held.child.exportRelation ||
              held.child.lost()
            ) {
              return Effect.succeed(false);
            }
            return held.child
              .exportRelation(held.execution, revision, format, selection, destination)
              .pipe(
                Effect.mapError((error) =>
                  error._tag === "ConflictProblem"
                    ? error
                    : new Backend.BackendError({ message: error.message }),
                ),
              );
          }),
        commitBinding: (id, value, requestId) =>
          Effect.gen(function* () {
            const current = live();
            const target = current?.bindings.get(id);
            const held = target && (yield* offered(target, id));

            if (!current || !target?.child.commitBinding || held === undefined) {
              return yield* gone(id);
            }
            yield* target.child
              .commitBinding(
                id,
                {
                  runtime_id: target.runtime,
                  revision: held.revision,
                  value,
                },
                requestId,
              )
              .pipe(
                Effect.catchTags({
                  InvalidRequestProblem: (problem) => Effect.fail(problem),
                  StaleBindingProblem: () =>
                    Effect.fail(refuse(`The engine's binding ${id} changed`)),
                  NotFoundProblem: () => Effect.fail(gone(id)),
                  // The child may have applied the value, so the runtime ends.
                  "@mori/compose/ChildError": (error) => Effect.die(error),
                }),
              );
            // The change the child reported counts before any reader is planned.
            yield* locked(drain);

            current.changed.add(id);
            if (requestId !== null) {
              current.requests.add(requestId);
            }
            yield* rerun;
          }),
        rehearse: (rehearsal) =>
          rehearse(rehearsal).pipe(
            Effect.scoped,
            Effect.mapError(
              (error) => new Backend.BackendError({ message: error.message }),
            ),
          ),
        solve: (question) =>
          solve(question).pipe(
            Effect.scoped,
            Effect.mapError(
              (error) => new Backend.BackendError({ message: error.message }),
            ),
          ),
        syntax: Syntax.make(
          options.languages,
          new Map(options.engines.map(({ engine }) => [engine.kind, engine.describe])),
        ),
        readValue: (name, revision, accept) =>
          Effect.gen(function* () {
            const captured = kept(name, revision);
            const current = live();
            if (captured !== undefined && captured !== "gone") {
              const held = yield* Effect.result(
                options.spool.read(captured.digest, accept),
              );
              if (Result.isSuccess(held)) {
                return held.success;
              }
              // The engine may still hold a value whose blob the disk lost.
              if (current === null || kept(name, revision) !== "gone") {
                return yield* new Backend.BackendError({
                  message: held.failure.message,
                });
              }
            }
            if (current === null) {
              return null;
            }
            return yield* current.mirror
              .read(name, revision, accept)
              .pipe(
                Effect.mapError(
                  (error) => new Backend.BackendError({ message: error.message }),
                ),
              );
          }),
        // A preparation starts the child runtime of each engine the document needs,
        // after the shutdowns of earlier runtimes ended theirs. Children a runtime never
        // adopts stop with the preparation's scope, as when a stop cancels it.
        //
        // It asks for no decisions and forwards none, since no child can ask for one
        // where the coordinator calls it. The SQL and JavaScript backends prepare
        // nothing, and marimo's `runtime.start` at the vendored revision starts a
        // session without reading `decisions`. Every decision those hosts ask for is a
        // save's, and the coordinator never saves a child.
        prepare: () =>
          Effect.gen(function* () {
            const children: Array<Prepared["children"][number]> = [];
            /** The children this preparation started or found running, or began to start. */
            const begun: Array<{
              readonly projection: Projection.Projection;
              readonly child: Child.Child;
            }> = [];
            let adopted = false;

            yield* Effect.addFinalizer(() =>
              adopted
                ? Effect.void
                : Effect.forEach(
                    begun,
                    ({ projection, child }) => halt(projection, child),
                    { discard: true },
                  ),
            );
            yield* Effect.forEach([...shutdowns], Deferred.await, { discard: true });

            for (const kind of needed()) {
              const projection = projections.get(kind);

              if (projection === undefined) {
                continue;
              }

              // An engine may take long to open and to start, or never do so, and a stop
              // interrupts it meanwhile. The child is listed before its start, so the
              // preparation's scope stops whatever that left running.
              yield* Effect.uninterruptibleMask((restore) =>
                Effect.gen(function* () {
                  const child = yield* restore(projection.execution);
                  let runtime = yield* child.live;

                  begun.push({ projection, child });

                  if (runtime === null) {
                    // A child's runtime declares the bindings of the cells its document
                    // holds when it starts, so it starts with every cell of its engine.
                    const cells = engineCells(kind);

                    if (
                      child.bindings !== undefined &&
                      cells.some(
                        (cell) =>
                          projection.engine.forms.declares(cell.code).length > 0,
                      )
                    ) {
                      yield* restore(projection.write(child, cells));
                    }
                    runtime = yield* restore(child.start);
                  }

                  children.push({ kind, child, runtime });
                }),
              ).pipe(
                Effect.mapError(
                  (error) =>
                    new Backend.BackendError({
                      message: `The ${kind} engine could not start: ${error.message}`,
                    }),
                ),
              );
            }

            return {
              children,
              adopt: () => {
                adopted = true;
              },
            };
          }),
        start: (runtimeId, prepared) =>
          Effect.gen(function* () {
            const forwarded = new Map<string, Forwarded>();
            const declared: Array<Bindings.Declaration> = [];

            for (const { child, runtime: started } of prepared.children) {
              for (const binding of child.bindings ? yield* child.bindings : []) {
                if (binding.runtime_id === started.id && !forwarded.has(binding.id)) {
                  forwarded.set(binding.id, { child, runtime: started.id });
                  const {
                    runtime_id: _runtime,
                    revision: _revision,
                    ...declaration
                  } = binding;

                  declared.push(declaration);
                }
              }
            }
            const current: Runtime = {
              id: runtimeId,
              scope: yield* Scope.fork(scope),
              children: new Map(
                prepared.children.map(({ kind, runtime }) => [kind, runtime.id]),
              ),
              starting: new Map(),
              mirror: Mirror.make({
                projections,
                spool: options.spool,
                results,
                attempt: attemptOf,
                report,
                publishSegment,
              }),
              loaded: new Map(),
              written: new Map(),
              bindings: forwarded,
              changed: new Set(),
              requests: new Set(),
              rerunning: false,
              phase: "live",
            };

            runtime = current;
            prepared.adopt();
            results.begin(runtimeId);
            yield* publishState;
            yield* report(
              Backend.Event.Running({
                runtimeId,
                bindings: declared,
                version:
                  prepared.children.find(({ kind }) => kind === "python")?.runtime
                    .marimo_version ?? null,
              }),
            );

            // A child runtime that ended between the preparation and its adoption is
            // gone as surely as one that ends later.
            for (const { kind, child, runtime: started } of prepared.children) {
              if (child.lost() || (yield* child.live)?.id !== started.id) {
                yield* locked(fault(`The ${kind} engine's runtime ended`));
              }
            }
          }),
        stop: (runtimeId) =>
          Effect.gen(function* () {
            // The fences come first, so a step that holds the lock lets go of the disk.
            // Cancelling the child runs takes the lock that admission takes, so no work the
            // stop found unstarted ever starts. A runtime that faulted before that step has
            // its shutdown already.
            if (live()?.id === runtimeId) {
              fenceAll();
            }
            const stopping = yield* locked(
              Effect.gen(function* () {
                const current = runtime;

                if (current?.id !== runtimeId || current.phase !== "live") {
                  return null;
                }

                current.phase = "stopping";
                // A run may have begun since the first fences, while the lock was held.
                fenceAll();
                yield* revoke(() => true);

                return current;
              }),
            );
            const stopped = report(Backend.Event.Stopped({ runtimeId }));

            if (stopping === null) {
              return yield* stopped;
            }

            yield* shutdown(stopping).pipe(
              Effect.andThen(stopped),
              Effect.forkIn(scope),
            );
          }),
        runCells: ({ runId, document, cellIds }) =>
          Effect.gen(function* () {
            const current = runtime;

            if (current === null || current.phase === "ended") {
              return yield* report(
                Backend.Event.RunDone({
                  runId,
                  outcome: "failed",
                  message: "The runtime ended",
                }),
              );
            }

            const run: RunState = {
              id: runId,
              document,
              requested: cellIds,
              fenced: false,
              fence: Deferred.makeUnsafe<void>(),
              analysis: null,
              executions: new Map(),
              settling: new Map(),
              waiting: new Map(),
              refused: new Map(),
              done: false,
              segments: [],
            };

            runs.set(runId, run);
            yield* orchestrate(run).pipe(
              Effect.scoped,
              Effect.onExit((exit) =>
                Exit.isFailure(exit) ? abandon(run, exit.cause) : Effect.void,
              ),
              Effect.andThen(pruneLive),
              Effect.forkIn(current.scope),
            );
          }),
        cancel: (runId) =>
          Effect.suspend(() => {
            const run = runs.get(runId);

            if (run === undefined) {
              return Effect.void;
            }

            Run.fence(run);

            return locked(revoke((attempt) => attempt.run === run));
          }),
        // Each admitted child run is cancelled by its id, so an interrupt never reaches
        // a run admitted after it.
        interrupt: Effect.suspend(() => {
          fenceAll();

          return locked(revoke(() => true));
        }),
        // The answer goes to the child once, under the lock, so the child's records
        // after it wait until the answer is delivered. A delivery whose outcome is
        // unknown retired the child's engine, and core ends the input's run.
        replyInput: (inputId, value) =>
          Effect.suspend(() => {
            const target = runtime?.mirror.input(inputId);

            if (target === undefined) {
              return Effect.fail(
                new Protocol.Problems.NotFoundProblem({
                  detail: `No input ${inputId}`,
                }),
              );
            }

            return locked(target.child.reply(target.input, value)).pipe(
              Effect.catchTag("@mori/compose/ChildError", (error) =>
                Effect.die(new Error(error.message)),
              ),
            );
          }),
        forget: (runId) =>
          locked(
            Effect.gen(function* () {
              runs.delete(runId);
              yield* results.forget(runId);
              runtime?.mirror.forget(runId);
              // A link keeps publishing the older samples a released result read.
              links.changed();
            }),
          ),
        analyze: (document) =>
          Effect.sync(() => {
            statusDocument = document;
            links.changed();
          }).pipe(
            Effect.andThen(publishState),
            Effect.andThen(analyzer.latest(document)),
            Effect.tap(() =>
              locked(
                Effect.sync(() => {
                  results.keep(document);
                }),
              ),
            ),
            Effect.tap(() => pruneLive),
            Effect.tap(() => rerun),
            Effect.map((result) => {
              graph = result;
              told = "";
              return informed(result);
            }),
            Effect.mapError(
              (error) => new Backend.BackendError({ message: error.message }),
            ),
          ),
        save: options.save,
      };

      return Backend.only(backend, commandsOf(options.engines));
    });
