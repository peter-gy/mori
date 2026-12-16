/**
 * The backend of a composite notebook, which runs its cells on other hosts.
 *
 * Each engine evaluates the composite's cells of its kind in private child notebooks,
 * and the coordinator mirrors what the children report as the composite's own runs,
 * executions, and variables, under public ids it mints. A composite run plans against
 * the document it was accepted in, then runs one engine segment at a time in a scope
 * the run owns, so the notebook lock is free while it works. Between segments a value
 * crosses as immutable bytes: an export cell captures it in the producer's child run,
 * and a bridge cell materializes a fresh copy in the consumer's.
 *
 * The engine hosts run in the composite's process and the coordinator calls them
 * directly, so every call answers with its result or the problem it was refused with.
 * Each child run is an attempt, admitted in one step under the coordinator's lock:
 * the step checks the run's fence, stages the attempt's blobs, and asks the child to
 * admit the run, which answers with the child run or refuses it. Cancelling, interrupting, and stopping take the same lock, set the
 * fences, and cancel each admitted child run by its id, so a fenced run is never
 * admitted and an interrupt never reaches a successor. Before they answer they apply
 * every record the children delivered, so a run whose child started before the
 * cancellation already shows it. An attempt ends when its child run completes, when
 * its child runtime has ended, or when its child notebook was deleted. Its run waits
 * for that before it goes on, runs reach the coordinator one at a time, and a runtime
 * starts no child runtime before the previous one's shutdown ended its attempts, so
 * an engine never holds two attempts.
 *
 * The coordinator follows every child through its host's log, in log order. It ends
 * an attempt when its child run completes, and hands every other record about the
 * child's executions to the composite runtime's {@link Mirror}, which translates it into
 * the composite's own record. A child runtime that ends or is replaced without the
 * coordinator asking ends the composite runtime. A stop ends the composite runtime once
 * every child runtime it started has ended.
 *
 * @module
 */
import * as Backend from "@mori/core/Backend";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import type * as Bindings from "@mori/protocol/Bindings";
import { Features } from "@mori/sql/host";
import { Context, Deferred, Effect, Exit, Result, Scope, Semaphore } from "effect";
import { marked } from "marked";
import * as Bundle from "@mori/protocol/Bundle";
import * as Analysis from "./Analysis.ts";
import * as Child from "./Child.ts";
import * as Registry from "./Engines.ts";
import type * as Engines from "./internal/engines.ts";
import * as Grammar from "./Grammar.ts";
import * as Links from "./Links.ts";
import * as Mirror from "./Mirror.ts";
import * as Syntax from "./Syntax.ts";
import * as Plan from "./Plan.ts";
import * as Projection from "./Projection.ts";
import { failure } from "./Run.ts";
import type { Attempt, Mirrored, RunState, Segment, Staged } from "./Run.ts";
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
  readonly engines: ReadonlyArray<{
    readonly engine: Engines.Engine;
    readonly connection: Engines.Connection;
  }>;
  readonly spool: Spool.Spool;
  /** Whether running a cell runs the cells that read from it, across engines. */
  readonly onCellChange: "autorun" | "lazy";
  readonly save?: Backend.Backend["save"];
}

type Outcome = Protocol.ExecutionOutcome;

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
  /** The child that declared each binding the runtime forwards, with its runtime. */
  readonly bindings: ReadonlyMap<
    string,
    { readonly child: Child.Child; readonly runtime: Protocol.RuntimeId }
  >;
  stopping: boolean;
  ended: boolean;
}

/** Refuses a binding commit the runtime cannot forward to an engine. */
const refuse = (detail: string) =>
  new Protocol.Problems.InvalidRequestProblem({ detail });

const captureKey = (name: string, revision: Protocol.Revision) =>
  `${name}\u0000${revision.execution_id}\u0000${revision.update}`;

const now = () => Protocol.Schemas.Timestamp.make(new Date().toISOString());

const infoOf = (run: RunState, cell: string) => run.analysis?.info.get(cell);

const fence = (run: RunState) => {
  if (!run.fenced) {
    run.fenced = true;
    Deferred.doneUnsafe(run.fence, Exit.void);
  }
};

/** The foreign names a cell reads, with the cells that define them. */
const foreignReads = (run: RunState, cell: string) => {
  const engine = infoOf(run, cell)?.engine;

  return (run.analysis?.cells[cell]?.refs ?? []).filter((name) => {
    const definer = run.analysis?.definers.get(name);

    return definer !== undefined && infoOf(run, definer)?.engine !== engine;
  });
};

/** Waits for `effect`, or for the run's fence, whichever comes first. */
const unlessFenced = <A, E, R>(run: RunState, effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(effect, Effect.as(Deferred.await(run.fence), undefined));

/** Builds the backend of one composite notebook. */
export const make =
  (options: Options): Backend.Make =>
  (ctx) =>
    Effect.gen(function* () {
      const scope = yield* Scope.Scope;
      const lock = yield* Semaphore.make(1);
      const locked = <A, E>(effect: Effect.Effect<A, E>) => lock.withPermits(1)(effect);
      const report = ctx.report;

      const results = new Map<string, Plan.Result>();
      const revisions = new Map<string, Protocol.Revision>();
      const latest = new Map<string, string>();
      /**
       * The execution each cell's latest one replaced, whose value an edited import
       * cell may carry forward, so its origin outlives its run.
       */
      const predecessors = new Map<string, string>();
      const captures = new Map<
        string,
        {
          readonly digest: string;
          readonly exec: string;
          /** How long the export or link read that took the capture lasted. */
          readonly ms: number | null;
        }
      >();
      const mirrored = new Map<string, Mirrored>();
      const relations = new Map<string, Mirror.RelationAddress>();
      const attempts = new Set<Attempt>();
      const runs = new Map<string, RunState>();
      /** Shutdowns under way, which end child runtimes a later runtime must not reuse. */
      const shutdowns = new Set<Deferred.Deferred<void>>();
      let runtime: Runtime | null = null;

      const projections = new Map<string, Projection.Projection>();

      /** Files a capture of `name` at a composite revision, which plans and bridges read. */
      const capture = (
        name: string,
        revision: Protocol.Revision,
        digest: string,
        ms: number | null,
      ) => {
        captures.set(captureKey(name, revision), {
          digest,
          exec: revision.execution_id,
          ms,
        });
      };

      /** Forgets every capture of a blob the spool no longer holds, so its producer runs again. */
      const invalidate = (digest: string) => {
        for (const [key, held] of captures) {
          if (held.digest === digest) {
            captures.delete(key);
          }
        }
      };

      /** The records of the live composite runtime for one engine's child. */
      let statusDocument = ctx.document;
      const engineStates = new Map<string, Protocol.Composite["engines"][string]>();
      let graph: Analysis.Result | undefined;
      /** The records last published, which a link source's followers wake on. */
      let published = { composite: "", links: "" };
      const publishState: Effect.Effect<void> = Effect.suspend(() => {
        const engines = new Set(
          statusDocument.cells
            .values()
            .map((cell) => Grammar.parse(cell.code).kind)
            .filter(
              (kind): kind is string =>
                kind !== null &&
                (options.engines.some(({ engine }) => engine.kind === kind) ||
                  Registry.engines.some((engine) => engine.kind === kind)),
            ),
        );
        const composite: Protocol.Composite = {
          notebook_id: ctx.notebookId,
          document_etag: statusDocument.etag,
          engines: Object.fromEntries(
            [...engines].map((kind) => [
              kind,
              engineStates.get(kind) ?? {
                status: options.engines.some(({ engine }) => engine.kind === kind)
                  ? "idle"
                  : "unavailable",
                version: null,
                message: null,
              },
            ]),
          ),
        };
        const linked: Protocol.Links = {
          notebook_id: ctx.notebookId,
          document_etag: statusDocument.etag,
          host: options.instance,
          links: links.state(statusDocument),
        };
        const next = {
          composite: JSON.stringify(composite),
          links: JSON.stringify(linked),
        };
        const previous = published;

        // Composites that link each other follow each other's records, so publishing
        // an unchanged one would wake the other side to publish its own, and so on.
        published = next;

        return Effect.andThen(
          next.composite === previous.composite
            ? Effect.void
            : report(Backend.Event.Composite({ composite })),
          next.links === previous.links
            ? Effect.void
            : report(Backend.Event.Links({ links: linked })),
        );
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
        runtime: () =>
          runtime && !runtime.stopping && !runtime.ended ? runtime.id : undefined,
        publish: publishState,
        revisions,
        capture,
        referenced: (name, revision) =>
          [...mirrored.values()].some((execution) => {
            const read = execution.reads?.[name];
            return (
              read?.execution_id === revision.execution_id &&
              read.update === revision.update
            );
          }) ||
          [...attempts].some((attempt) => {
            const staged = attempt.bridges.get(name)?.revision;
            return (
              staged?.execution_id === revision.execution_id &&
              staged.update === revision.update
            );
          }),
        discard: (name, revision) => {
          captures.delete(captureKey(name, revision));
        },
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
        notebook: ctx.notebookId,
        depth: options.linkDepth ?? 8,
        autorun: options.onCellChange === "autorun",
      });
      // ---- the public record ---------------------------------------------

      /** Retires a cell's previous public execution, as core does when it plans the next. */
      const retire = (cell: string) => {
        const previous = latest.get(cell);

        if (previous !== undefined) {
          for (const [name, revision] of revisions) {
            if (revision.execution_id === previous) {
              revisions.delete(name);
            }
          }
        }

        results.delete(cell);
      };

      /** Publishes queued executions of `cells` in `run`, caused by `causedById` when given. */
      const planned = (
        run: RunState,
        cells: ReadonlyArray<string>,
        causedById: Protocol.ExecutionId | null = null,
      ) =>
        Effect.gen(function* () {
          const executions = cells.flatMap((cell) => {
            const source = run.document.cells.get(cell);

            if (source === undefined) {
              return [];
            }

            const exec: Mirrored = {
              id: Ids.execution(),
              cell,
              run,
              fingerprint: source.code_fingerprint,
              cause: causedById,
              started: false,
              completed: false,
              output: null,
              consoles: new Map(),
            };

            retire(cell);

            const previous = latest.get(cell);

            if (previous !== undefined) {
              predecessors.set(cell, previous);
            }

            latest.set(cell, exec.id);
            mirrored.set(exec.id, exec);
            run.executions.set(cell, exec);

            return [
              {
                id: exec.id,
                cellId: source.id,
                codeFingerprint: source.code_fingerprint,
                causedById,
              },
            ];
          });

          if (executions.length > 0) {
            yield* report(Backend.Event.Planned({ runId: run.id, executions }));
          }

          return cells.flatMap((cell) => run.executions.get(cell) ?? []);
        });

      /** Starts a public execution once, at `at` when a child reported when it began. */
      const started = (exec: Mirrored, at: Protocol.Timestamp | null = null) =>
        Effect.suspend(() => {
          if (exec.started || exec.completed) {
            return Effect.void;
          }

          exec.started = true;

          return report(
            Backend.Event.Started({ executionId: exec.id, at: at ?? undefined }),
          );
        });

      /** Completes a public execution once, recording why its readers would skip. */
      const completed = (
        exec: Mirrored,
        outcome: Outcome,
        dependsOn: Readonly<Record<string, Protocol.Revision | null>> = {},
        at: Protocol.Timestamp | null = null,
      ) =>
        Effect.suspend(() => {
          if (exec.completed) {
            return Effect.void;
          }

          exec.completed = true;
          exec.reads = dependsOn;

          if (outcome.kind === "succeeded" && runtime !== null) {
            exec.run.causes.delete(exec.cell);
            results.set(exec.cell, {
              execution: exec.id,
              fingerprint: exec.fingerprint,
              succeeded: true,
              dependsOn,
              runtimeId: runtime.id,
            });
          } else if (outcome.kind === "skipped") {
            const first = outcome.related[0]?.cell_id;

            exec.run.causes.set(exec.cell, {
              reason: outcome.reason,
              cause: first === undefined ? exec.cell : first,
            });
          } else if (outcome.kind !== "succeeded") {
            exec.run.failed ||= outcome.kind === "failed";
            exec.run.causes.set(exec.cell, {
              reason:
                outcome.kind === "failed" ? "upstream-failed" : "upstream-stopped",
              cause: exec.cell,
            });
          }

          return report(
            Backend.Event.Completed({
              executionId: exec.id,
              outcome,
              dependsOn,
              at: at ?? undefined,
            }),
          );
        });

      /** Publishes a segment's record as it stands now. */
      const publishSegment = (run: RunState, segment: Segment) =>
        report(
          Backend.Event.Segment({
            segment: {
              id: segment.id,
              run_id: run.id,
              engine: segment.engine,
              execution_ids: [...segment.executions],
              state: segment.state,
              started_at: segment.startedAt,
              completed_at: segment.completedAt,
              inputs: [...segment.inputs.values()],
            },
          }),
        );

      /** Moves a segment to `state`, stamping the time it began or ended. */
      const move = (run: RunState, segment: Segment, state: "running" | "completed") =>
        Effect.suspend(() => {
          if (segment.state === "completed" || segment.state === state) {
            return Effect.void;
          }

          segment.state = state;

          if (state === "running") {
            segment.startedAt = now();
          } else {
            segment.completedAt = now();
          }

          return publishSegment(run, segment);
        });

      // ---- attempts ------------------------------------------------------

      /** Ends an attempt, which lets its run go on and unstages its blobs. */
      const end = (attempt: Attempt) =>
        Effect.suspend(() => {
          if (!attempts.delete(attempt)) {
            return Effect.void;
          }

          Deferred.doneUnsafe(attempt.done, Exit.void);

          return attempt.transfers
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

          return Effect.forEach(
            run.segments,
            (segment) => move(run, segment, "completed"),
            { discard: true },
          ).pipe(
            Effect.andThen(
              report(Backend.Event.RunDone({ runId: run.id, outcome, message })),
            ),
          );
        });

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
              yield* attempt.child.cancel(attempt.childRun);
            }
          }

          yield* drain;
        });

      // ---- the composite runtime -----------------------------------------

      /** Ends the composite runtime because a child it relies on is gone or changed. */
      const fault = (reason: string) =>
        Effect.gen(function* () {
          const current = runtime;

          if (current === null || current.ended || current.stopping) {
            return;
          }

          current.ended = true;

          // The runtime exited on its own, so each unfinished run fails with its reason
          // and an execution it started fails indeterminate, since no engine can say
          // what became of it. Core cancels the queued ones as the run ends. Each run is
          // settled before its fence, which would wake its orchestration to report it
          // cancelled, so the outcome is the same however the fibers interleave.
          for (const run of runs.values()) {
            if (!run.done) {
              for (const exec of run.executions.values()) {
                if (exec.started) {
                  yield* completed(exec, failure("indeterminate", reason));
                }
              }

              yield* finish(run, "failed", reason);
            }

            fence(run);
          }

          yield* report(Backend.Event.Exited({ runtimeId: current.id, reason }));
          yield* shutdown(current).pipe(Effect.forkIn(scope));
        });

      /**
       * Ends every child runtime a composite runtime started and every attempt on them,
       * then closes its scope.
       *
       * A stop answers once the child runtime has ended. A child whose stop is refused
       * is deleted instead, which ends its runs as surely, and the next run opens a
       * fresh one. The shutdown counts as under way from the call, before its effect
       * runs, so a later runtime that waits for shutdowns never misses it.
       */
      const shutdown = (current: Runtime) => {
        const settled = Deferred.makeUnsafe<void>();

        shutdowns.add(settled);

        return Effect.gen(function* () {
          // A child runtime still starting is among the children once its start settles.
          yield* Effect.forEach([...current.starting.values()], Deferred.await, {
            discard: true,
          });
          yield* Effect.forEach(
            [...current.children.keys()],
            (kind) =>
              Effect.gen(function* () {
                const projection = projections.get(kind);
                const child = projection?.running();

                if (projection === undefined || child === undefined) {
                  return;
                }

                const stopped = yield* child.stop.pipe(Effect.result);

                if (Result.isFailure(stopped)) {
                  yield* projection.retire(child);
                }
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

              revisions.clear();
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
          const current = runtime;
          const held = current?.children.get(kind);

          if (
            current === null ||
            held === undefined ||
            current.starting.has(kind) ||
            current.stopping ||
            current.ended
          ) {
            return;
          }

          if (child.id === held && child.state.status === "ended") {
            return yield* fault(`The ${kind} engine's runtime ended`);
          }

          if (child.id !== held && child.state.status !== "ended") {
            return yield* fault(`The ${kind} engine's runtime was replaced`);
          }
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

          if (current === null || current.ended) {
            return;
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
            engine,
            connection,
            observe: (record) => observe(engine.kind, record),
            locked,
          }),
        );
      }

      const analyzer = yield* Analysis.make(projections);

      // ---- orchestration -------------------------------------------------

      const markdown = (run: RunState, exec: Mirrored) =>
        Effect.gen(function* () {
          const body = infoOf(run, exec.cell)?.parsed.body ?? "";
          const html = marked.parse(body, { async: false });

          yield* started(exec);
          yield* report(
            Backend.Event.OutputDisplayed({
              executionId: exec.id,
              // The source rides beside the HTML for clients that draw Markdown.
              media: Bundle.make({
                "text/html": `<div class="markdown">${html}</div>`,
                "text/markdown": body,
              }),
            }),
          );
          yield* completed(exec, { kind: "succeeded" });
        });

      /**
       * Completes cells a step cannot run: disabled, waiting for a manual ancestor,
       * kept from running by an error in the run's analysis, or below a cell that did
       * not succeed.
       */
      const gate = (run: RunState, cells: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const runnable: Array<Mirrored> = [];

          for (const cell of cells) {
            const exec = run.executions.get(cell);
            const source = run.document.cells.get(cell);

            if (exec === undefined || source === undefined || exec.completed) {
              continue;
            }

            if (source.config.disabled) {
              yield* completed(exec, {
                kind: "skipped",
                reason: "disabled",
                message: "This cell is disabled.",
                related: [],
              });
              continue;
            }

            const held = run.waiting.get(cell);

            if (held !== undefined) {
              yield* completed(exec, {
                kind: "skipped",
                reason: "manual",
                message: `Cell ${held} changes something outside the document, so it runs only when you run it. Run it first.`,
                related: [
                  {
                    cell_id: Protocol.Schemas.CellId.make(held),
                    range: null,
                    message: "Runs only when you run it",
                  },
                  { cell_id: source.id, range: null, message: "Reads from it" },
                ],
              });
              continue;
            }

            const blocking = Analysis.blocking(run.analysis?.cells[cell]);

            if (blocking !== undefined) {
              yield* completed(exec, {
                kind: "failed",
                error: { ...blocking, name: null, traceback: null },
              });
              continue;
            }

            const parents = run.analysis?.cells[cell]?.parents ?? [];
            const disabled = parents.find(
              (parent) => run.document.cells.get(parent)?.config.disabled === true,
            );
            const upstream = parents.flatMap((parent) => run.causes.get(parent) ?? []);
            const cause =
              disabled === undefined
                ? upstream[0]
                : { reason: "disabled", cause: disabled };

            if (cause !== undefined) {
              yield* completed(exec, {
                kind: "skipped",
                reason: cause.reason,
                message:
                  cause.reason === "disabled"
                    ? "A cell this one reads from is disabled."
                    : cause.reason === "manual"
                      ? "A cell this one reads from waits for a cell that runs only when you run it."
                      : "A cell this one reads from did not complete.",
                related: [
                  {
                    cell_id: Protocol.Schemas.CellId.make(cause.cause),
                    range: null,
                    message: "Did not complete",
                  },
                  { cell_id: source.id, range: null, message: "Reads from it" },
                ],
              });
              continue;
            }

            runnable.push(exec);
          }

          return runnable;
        });

      /** Starts a child runtime for `kind` in the composite runtime, unless one is live. */
      const ensureRuntime = Effect.fnUntraced(function* (kind: string) {
        const current = runtime;
        const projection = projections.get(kind);
        const ended = new Child.ChildError({ message: "The runtime ended" });

        if (
          current === null ||
          current.ended ||
          current.stopping ||
          projection === undefined
        ) {
          return yield* ended;
        }

        // The child runtimes of an earlier composite runtime end before this one starts
        // any, so it never adopts one of them.
        yield* Effect.forEach([...shutdowns], Deferred.await, { discard: true });

        const child = yield* projection.execution;
        const live = yield* child.live;
        const held = current.children.get(kind);

        if (held !== undefined && live?.id === held) {
          return child;
        }

        // Checking the runtime and registering the start are one synchronous step, so a
        // shutdown either waits for this start or the start sees the runtime stopping
        // and never begins.
        const settled = yield* Effect.sync(() => {
          if (current.ended || current.stopping) {
            return null;
          }

          const registered = Deferred.makeUnsafe<void>();

          current.starting.set(kind, registered);

          return registered;
        });

        if (settled === null) {
          return yield* ended;
        }

        // A start runs to its end, so a shutdown that waits for it finds the runtime it
        // started among the children it stops.
        engineStates.set(kind, { status: "starting", version: null, message: null });
        yield* publishState;
        yield* child.start.pipe(
          Effect.tap((begun) =>
            Effect.sync(() => {
              current.children.set(kind, begun.id);
              engineStates.set(kind, {
                status: "ready",
                version: begun.marimo_version,
                message: null,
              });
            }).pipe(Effect.andThen(publishState)),
          ),
          Effect.tapError((error) =>
            Effect.sync(() =>
              engineStates.set(kind, {
                status: "unavailable",
                version: null,
                message: error.message,
              }),
            ).pipe(Effect.andThen(publishState)),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              current.starting.delete(kind);
              Deferred.doneUnsafe(settled, Exit.void);
            }),
          ),
          Effect.uninterruptible,
        );

        if (current.ended || current.stopping) {
          return yield* ended;
        }

        return child;
      });

      /** Runs one engine segment of a composite run as one child run. */
      const segment = Effect.fnUntraced(function* (
        run: RunState,
        step: Plan.Step,
        record: Segment,
      ) {
        const kind = step.engine;
        const projection = projections.get(kind);

        if (projection === undefined) {
          return;
        }

        const accepts = projection.engine.forms.accepts;
        const staged = new Map<string, Staged>();

        const runnable = yield* locked(
          Effect.gen(function* () {
            const ready: Array<Mirrored> = [];

            // Cells come in plan order, so a cell that fails here makes its readers
            // later in the step skip.
            for (const cell of step.cells) {
              const [exec] = yield* gate(run, [cell]);

              if (exec === undefined) {
                continue;
              }

              const missing = foreignReads(run, cell).find((name) => {
                const revision = revisions.get(name);
                const held =
                  revision === undefined
                    ? undefined
                    : captures.get(captureKey(name, revision));

                if (revision !== undefined && held !== undefined) {
                  staged.set(name, { revision, digest: held.digest });
                }

                return held === undefined;
              });

              if (missing === undefined) {
                ready.push(exec);
              } else {
                yield* completed(
                  exec,
                  failure(
                    "transfer",
                    run.transfers.get(missing) ??
                      `No capture of ${missing} reached ${kind}`,
                  ),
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
                run.fenced ? Effect.void : completed(exec, failure("engine", message)),
              { discard: true },
            ),
          );

        const opened = yield* ensureRuntime(kind).pipe(Effect.result);

        if (Result.isFailure(opened)) {
          return yield* failAll(opened.failure.message);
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
        const exported = [
          ...new Set(
            runnable.flatMap((exec) =>
              (analysis?.cells[exec.cell]?.defs ?? []).filter((name) =>
                [...run.document.cells.keys()].some(
                  (other) =>
                    infoOf(run, other)?.engine !== kind &&
                    (analysis?.cells[other]?.refs ?? []).includes(name) &&
                    analysis?.definers.get(name) === exec.cell,
                ),
              ),
            ),
          ),
        ];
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

        if (run.fenced) {
          return;
        }

        const before = yield* child.document;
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
          ...exported.map((name) => ({
            id: projection.export(name),
            code: forms.export(name),
            name: "_",
            config,
          })),
        ];

        const written = yield* projection.write(child, entries).pipe(Effect.result);

        if (Result.isFailure(written)) {
          return yield* failAll(written.failure.message);
        }

        const etags = written.success.etags;
        const request = [
          ...bridged.flatMap((name) => (loads(name) ? [projection.bridge(name)] : [])),
          ...cells.flatMap((cell) =>
            requested.has(cell.id) ? [projection.cell(cell.id)] : [],
          ),
          ...exported.map(projection.export),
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

              if (run.fenced || current === null || current.ended) {
                return { _tag: "Fenced" } as const;
              }

              // The shared spool serves only segments that move values, so a segment
              // that stages nothing and exports nothing never waits for another's.
              const transfers = staged.size > 0 || exported.length > 0;

              // A child out of the process writes its exports' files itself, so their
              // room in the spool's budget is reserved before it runs them.
              if (transfers) {
                yield* options.spool.stage(
                  child.id,
                  [...staged.values()].map((held) => held.digest),
                  exported.length,
                );
              }

              const answer = yield* child.run(request).pipe(Effect.result);

              if (Result.isFailure(answer)) {
                if (transfers) {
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
                transfers,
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
                    capture_ms:
                      captures.get(captureKey(name, held.revision))?.ms ?? null,
                    materialize_ms: null,
                  });
                }
              }

              yield* publishSegment(run, record);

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
        yield* Deferred.await(admitted.attempt.done);

        // The child's runtime may report its end after the attempt's, so an abandoned
        // attempt faults the runtime here, with the reason the report would give.
        if (admitted.attempt.abandoned) {
          yield* locked(
            Effect.suspend(() =>
              run.fenced ? Effect.void : fault(`The ${kind} engine's runtime ended`),
            ),
          );
        }

        yield* locked(
          Effect.forEach(
            runnable.filter((exec) => !exec.completed),
            (exec) =>
              run.fenced
                ? Effect.void
                : completed(
                    exec,
                    failure(
                      "indeterminate",
                      `The ${kind} engine did not run this cell`,
                    ),
                  ),
            { discard: true },
          ),
        );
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
              state: {
                results,
                revisions,
                runtimeId: current?.id ?? "",
                captured: (name, revision) => captures.has(captureKey(name, revision)),
                loaded: (engine, name, revision) => {
                  const held = current?.loaded.get(engine)?.get(name)?.revision;

                  return (
                    held?.execution_id === revision.execution_id &&
                    held.update === revision.update
                  );
                },
              },
            });

            run.waiting = made.waiting;
            yield* planned(run, made.cells);

            run.segments = made.steps.map((step): Segment => ({
              id: Ids.make("seg"),
              engine: step.engine,
              executions: step.cells.flatMap(
                (cell) => run.executions.get(cell)?.id ?? [],
              ),
              state: "queued",
              startedAt: null,
              completedAt: null,
              inputs: new Map(),
            }));

            for (const record of run.segments) {
              yield* publishSegment(run, record);
            }

            return made;
          }),
        );

        for (const [index, step] of plan.steps.entries()) {
          const record = run.segments[index];

          if (run.fenced || record === undefined) {
            break;
          }

          yield* move(run, record, "running");

          if (step.engine === "md") {
            for (const exec of yield* locked(gate(run, step.cells))) {
              // The fence and a Markdown cell's start share the lock, so a cancelled run
              // starts nothing.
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
              yield* started(exec);
              const result = yield* Effect.result(
                unlessFenced(
                  run,
                  links.run(
                    cell,
                    generation,
                    exec.id,
                    () =>
                      (exec.completed || !run.fenced) &&
                      latest.get(exec.cell) === exec.id,
                  ),
                ),
              );
              yield* completed(
                exec,
                run.fenced
                  ? { kind: "cancelled" }
                  : Result.isFailure(result)
                    ? failure(result.failure.kind, result.failure.message)
                    : { kind: "succeeded" },
              );
            }
          } else if (step.engine === "blocked") {
            yield* locked(gate(run, step.cells));
          } else {
            yield* segment(run, step, record);
          }

          yield* move(run, record, "completed");
        }

        yield* finish(
          run,
          run.fenced ? "cancelled" : run.failed ? "failed" : "succeeded",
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
      const backend: Backend.Backend<Prepared> = {
        queryRelation: (executionId, revision, query) =>
          Effect.suspend(() => {
            const held = relations.get(executionId);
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
        exportRelation: (executionId, revision, selection, destination) =>
          Effect.suspend(() => {
            const held = relations.get(executionId);
            if (!held || held.descriptor.revision !== revision || held.child.lost()) {
              return Effect.succeed(false);
            }
            if (!held.child.exportRelation) {
              return Effect.fail<
                Backend.BackendError | Protocol.Problems.UnsupportedOperationProblem
              >(
                new Protocol.Problems.UnsupportedOperationProblem({
                  detail: "The engine that holds this table cannot export it",
                }),
              );
            }
            return held.child
              .exportRelation(held.execution, revision, selection, destination)
              .pipe(
                Effect.mapError(
                  (error) => new Backend.BackendError({ message: error.message }),
                ),
              );
          }),
        services: Context.make(Features.SqlEngine, {
          selection: (_document, executionId, revision, selection) =>
            Effect.suspend(() => {
              const held = relations.get(executionId);
              if (
                !held ||
                held.descriptor.revision !== revision ||
                !held.child.sqlSelectionQuery ||
                held.child.lost()
              ) {
                return Effect.succeed(null);
              }
              return held.child
                .sqlSelectionQuery(held.execution, revision, selection)
                .pipe(
                  // The query runs in the SQL engine, so a new cell names it.
                  Effect.map((query) =>
                    query?.kind === "sql"
                      ? { ...query, code: `%%sql\n${query.code}` }
                      : query,
                  ),
                  Effect.mapError(
                    (error) => new Backend.BackendError({ message: error.message }),
                  ),
                );
            }),
        }),
        commitBinding: (id, value) =>
          Effect.gen(function* () {
            const current = runtime;
            const target = current?.bindings.get(id);
            if (
              !current ||
              current.ended ||
              current.stopping ||
              !target?.child.bindings ||
              !target.child.commitBinding
            ) {
              return yield* refuse(`No engine of this runtime offers ${id}`);
            }
            const held = (yield* target.child.bindings).find(
              (binding) => binding.id === id && binding.runtime_id === target.runtime,
            );

            if (held === undefined) {
              return yield* refuse(`The engine's runtime no longer offers ${id}`);
            }
            yield* target.child
              .commitBinding(id, {
                runtime_id: target.runtime,
                revision: held.revision,
                value,
              })
              .pipe(
                Effect.catchTags({
                  InvalidRequestProblem: (problem) => Effect.fail(problem),
                  StaleBindingProblem: () =>
                    Effect.fail(refuse(`The engine's binding ${id} changed`)),
                  NotFoundProblem: () =>
                    Effect.fail(refuse(`The engine's runtime no longer offers ${id}`)),
                  // The child may have applied the value, so the runtime ends.
                  ChildError: (error) => Effect.die(error),
                }),
              );

            if (options.onCellChange !== "autorun" || ctx.schedule === undefined) {
              return;
            }
            const document = ctx.currentDocument?.() ?? statusDocument;
            const analysis = yield* Effect.option(analyzer.latest(document));

            if (analysis._tag === "None") {
              return;
            }
            const readers = [...document.cells.values()].flatMap((cell) =>
              analysis.value.cells[cell.id]?.refs.includes(id) ? [cell.id] : [],
            );

            yield* ctx.schedule(current.id, document.etag, readers);
          }),
        syntax: Syntax.make(
          new Map(options.engines.map(({ engine }) => [engine.kind, engine.describe])),
        ),
        readValue: (name, revision, accept) =>
          Effect.gen(function* () {
            const captured = captures.get(captureKey(name, revision));
            if (captured) {
              return yield* options.spool
                .read(captured.digest, accept)
                .pipe(
                  Effect.mapError(
                    (error) => new Backend.BackendError({ message: error.message }),
                  ),
                );
            }
            if (!runtime || runtime.ended || runtime.stopping) {
              return null;
            }
            return yield* runtime.mirror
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
            const kinds = new Set<string>();
            let adopted = false;

            yield* Effect.addFinalizer(() =>
              adopted
                ? Effect.void
                : Effect.forEach(children, ({ child }) => Effect.ignore(child.stop), {
                    discard: true,
                  }).pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        // An engine that failed to start keeps its message.
                        for (const kind of kinds) {
                          if (engineStates.get(kind)?.status === "starting") {
                            engineStates.delete(kind);
                          }
                        }
                      }),
                    ),
                    Effect.andThen(publishState),
                  ),
            );
            yield* Effect.forEach([...shutdowns], Deferred.await, { discard: true });

            for (const kind of needed()) {
              const projection = projections.get(kind);

              if (projection === undefined) {
                continue;
              }

              kinds.add(kind);
              engineStates.set(kind, {
                status: "starting",
                version: null,
                message: null,
              });
              yield* publishState;

              // A child's start and its place among the children are one step, so an
              // interrupted preparation stops every child runtime it started.
              yield* Effect.gen(function* () {
                const child = yield* projection.execution;
                let runtime = yield* child.live;

                if (runtime === null) {
                  // A child's runtime declares the bindings of the cells its document
                  // holds when it starts, so it starts with every cell of its engine.
                  const cells = engineCells(kind);

                  if (
                    child.bindings !== undefined &&
                    cells.some((cell) => projection.engine.forms.declares(cell.code))
                  ) {
                    yield* projection.write(child, cells);
                  }
                  runtime = yield* child.start;
                }

                children.push({ kind, child, runtime });
              }).pipe(
                Effect.tapError((error) =>
                  Effect.sync(() =>
                    engineStates.set(kind, {
                      status: "unavailable",
                      version: null,
                      message: error.message,
                    }),
                  ).pipe(Effect.andThen(publishState)),
                ),
                Effect.mapError(
                  (error) =>
                    new Backend.BackendError({
                      message: `The ${kind} engine could not start: ${error.message}`,
                    }),
                ),
                Effect.uninterruptible,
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
            const forwarded = new Map<
              string,
              { readonly child: Child.Child; readonly runtime: Protocol.RuntimeId }
            >();
            const declared: Array<Pick<Bindings.Binding, "id" | "value" | "control">> =
              [];

            for (const { child, runtime: started } of prepared.children) {
              for (const binding of child.bindings ? yield* child.bindings : []) {
                if (binding.runtime_id === started.id && !forwarded.has(binding.id)) {
                  forwarded.set(binding.id, { child, runtime: started.id });
                  declared.push({
                    id: binding.id,
                    value: binding.value,
                    control: binding.control,
                  });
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
                runtimeId,
                projections,
                spool: options.spool,
                relations,
                revisions,
                bindings: new Set(forwarded.keys()),
                attempt: attemptOf,
                capture,
                invalidate,
                report,
                planned,
                started,
                completed,
                publishSegment,
              }),
              loaded: new Map(),
              bindings: forwarded,
              stopping: false,
              ended: false,
            };

            runtime = current;
            prepared.adopt();
            revisions.clear();
            engineStates.clear();

            for (const { kind, runtime: started } of prepared.children) {
              engineStates.set(kind, {
                status: "ready",
                version: started.marimo_version,
                message: null,
              });
            }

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
              if ((yield* child.live)?.id !== started.id) {
                yield* fault(`The ${kind} engine's runtime ended`);
              }
            }
          }),
        stop: (runtimeId) =>
          Effect.gen(function* () {
            const current = runtime;

            if (current === null || current.id !== runtimeId || current.ended) {
              return yield* report(Backend.Event.Stopped({ runtimeId }));
            }

            // Stopping fences the runs and cancels their child runs in the step that
            // admission takes, so no work the stop found unstarted ever starts.
            yield* locked(
              Effect.gen(function* () {
                current.stopping = true;

                for (const run of runs.values()) {
                  fence(run);
                }

                yield* revoke(() => true);
              }),
            );
            yield* Effect.gen(function* () {
              yield* shutdown(current);
              current.ended = true;
              links.reset();
              for (const [kind, engine] of engineStates) {
                engineStates.set(kind, { ...engine, status: "ended" });
              }
              yield* publishState;
              yield* report(Backend.Event.Stopped({ runtimeId }));
            }).pipe(Effect.forkIn(scope));
          }),
        runCells: ({ runId, document, cellIds }) =>
          Effect.gen(function* () {
            const current = runtime;

            if (current === null || current.ended) {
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
              causes: new Map(),
              waiting: new Map(),
              transfers: new Map(),
              failed: false,
              done: false,
              segments: [],
            };

            runs.set(runId, run);
            yield* orchestrate(run).pipe(Effect.scoped, Effect.forkIn(current.scope));
          }),
        cancel: (runId) =>
          locked(
            Effect.gen(function* () {
              const run = runs.get(runId);

              if (run === undefined || run.fenced) {
                return;
              }

              fence(run);
              yield* revoke((attempt) => attempt.run === run);
            }),
          ),
        // Each admitted child run is cancelled by its id, so an interrupt never reaches
        // a run admitted after it.
        interrupt: locked(
          Effect.gen(function* () {
            for (const run of runs.values()) {
              fence(run);
            }

            yield* revoke(() => true);
          }),
        ),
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
              Effect.catchTag("ChildError", (error) =>
                Effect.die(new Error(error.message)),
              ),
            );
          }),
        forget: (runId) =>
          locked(
            Effect.gen(function* () {
              runs.delete(runId);

              for (const [id, relation] of relations) {
                if (relation.run === runId) {
                  relations.delete(id);
                }
              }

              for (const [id, exec] of mirrored) {
                if (exec.run.id !== runId) {
                  continue;
                }

                mirrored.delete(id);
                yield* options.spool.release(`revision:${id}`);

                for (const [key, held] of captures) {
                  if (held.exec === id) {
                    captures.delete(key);
                  }
                }
              }

              // An origin stays while a binding still holds a revision it names, or
              // while its execution is the one a cell's latest replaced.
              const replaced = new Set(predecessors.values());

              runtime?.mirror.forget(
                runId,
                (origin) =>
                  mirrored.has(origin) ||
                  replaced.has(origin) ||
                  [...revisions.values()].some(
                    (revision) => revision.execution_id === origin,
                  ),
              );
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
                  for (const cell of latest.keys()) {
                    if (!document.cells.has(cell)) {
                      retire(cell);
                      latest.delete(cell);
                      predecessors.delete(cell);
                    }
                  }
                }),
              ),
            ),
            Effect.map((result) => {
              graph = result;
              return result.cells;
            }),
            Effect.mapError(
              (error) => new Backend.BackendError({ message: error.message }),
            ),
          ),
        save: options.save,
      };

      return backend;
    });
