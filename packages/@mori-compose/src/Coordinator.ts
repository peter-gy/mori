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
 * The coordinator follows every child through its host's log, in log order, and
 * translates child records through maps that belong to one child and one composite
 * runtime, since child ids are unique only within their child. A child runtime that
 * ends or is replaced without the coordinator asking ends the composite runtime. A stop
 * ends the composite runtime once every child runtime it started has ended.
 *
 * @module
 */
import * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import { Deferred, Effect, Exit, Result, Scope, Semaphore } from "effect";
import { marked } from "marked";
import * as Analysis from "./Analysis.ts";
import * as Child from "./Child.ts";
import type * as Engines from "./Engines.ts";
import * as Links from "./Links.ts";
import * as Sources from "./Sources.ts";
import * as Grammar from "./Grammar.ts";
import * as Plan from "./Plan.ts";
import * as Projection from "./Projection.ts";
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

type Related = Protocol.CellAnalysis["diagnostics"][number]["related"];

/** A public execution the coordinator reports, and what it already published for it. */
interface Mirrored {
  readonly id: Protocol.ExecutionId;
  readonly cell: string;
  readonly run: RunState;
  readonly fingerprint: string;
  /** The public execution whose code was running when it was scheduled, once known. */
  cause: Protocol.ExecutionId | null;
  started: boolean;
  completed: boolean;
  reads?: Readonly<Record<string, Protocol.Revision | null>>;
  output: string | null;
  /** What each public console item last showed. */
  readonly consoles: Map<string, string>;
}

/** A blob staged for a bridge: its digest and the composite revision it holds. */
interface Staged {
  readonly revision: Protocol.Revision;
  readonly digest: string;
}

/** A child execution of an export cell, and the capture it produced. */
interface Export {
  readonly kind: "export";
  readonly attempt: Attempt;
  readonly name: string;
  media: Protocol.Media | null;
  /** The child revision the export read, once it succeeded. */
  read: { readonly revision: Protocol.Revision | null } | null;
  /** Whether its receipt went to the spool, which takes each receipt once. */
  adopted: boolean;
  /** How long the export took in the child, once it completed. */
  ms: number | null;
}

/** What one child execution stands for. */
type Private =
  | {
      readonly kind: "cell";
      readonly attempt: Attempt;
      readonly exec: Mirrored;
      /** The public item id of each child console item. */
      readonly consoles: Map<string, Protocol.ItemId>;
    }
  | {
      readonly kind: "bridge";
      readonly attempt: Attempt;
      readonly staged: Staged | null;
    }
  | Export;

/**
 * The child records the coordinator translates for one child in one composite
 * runtime.
 *
 * Child ids are unique only within their child, so each child has its own maps. An
 * entry leaves when the child retires its record, when core forgets the public run,
 * or with the composite runtime.
 */
interface Mirror {
  /** What each child execution stands for, by child execution id. */
  readonly executions: Map<string, Private>;
  /**
   * The public execution each child cell execution stands for, kept after the child
   * retires the execution, since a value carried forward keeps its revision.
   */
  readonly origins: Map<string, Protocol.ExecutionId>;
  /** The public binding each child variable item stands for, by child item id. */
  readonly variables: Map<
    string,
    { readonly name: string; readonly exec: Mirrored; readonly execution: string }
  >;
  /** The public input each child input stands for, by child input id. */
  readonly inputs: Map<string, Protocol.ItemId>;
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

/** A mirror with nothing in it, for a child of a new composite runtime. */
const emptyMirror = (): Mirror => ({
  executions: new Map(),
  origins: new Map(),
  variables: new Map(),
  inputs: new Map(),
});

type Transfer = Protocol.Segment["inputs"][number];

/** One step of a run's plan, as its `mori.segment` record publishes it. */
interface Segment {
  readonly id: string;
  readonly engine: string;
  readonly executions: Array<Protocol.ExecutionId>;
  state: Protocol.Segment["state"];
  startedAt: Protocol.Timestamp | null;
  completedAt: Protocol.Timestamp | null;
  /** What each private bridge cell of the segment's child run loads. */
  readonly inputs: Map<string, Transfer>;
}

/** One child run a composite run admitted, until it ends. */
interface Attempt {
  readonly kind: string;
  readonly child: Child.Child;
  readonly mirror: Mirror;
  readonly run: RunState;
  readonly segment: Segment;
  /** The child run, as the child answered the admission. */
  readonly childRun: string;
  /** The planned public execution of each private cell, until a child execution takes it. */
  readonly planned: Map<string, Mirrored>;
  /** Every public execution of the segment, planned or admitted. */
  readonly executions: Set<Mirrored>;
  /** The blob each private bridge cell materializes. */
  readonly bridges: ReadonlyMap<string, Staged>;
  /** Why each private bridge cell that failed could not materialize its value. */
  readonly failures: Map<string, string>;
  /**
   * Whether the attempt staged blobs or runs export cells, which is when it needs the
   * shared spool and the spool settles it at its end.
   */
  readonly transfers: boolean;
  /** Done once the attempt has ended. */
  readonly done: Deferred.Deferred<void>;
  /**
   * Whether the child cancelled a cell of the attempt that the composite never asked
   * to cancel. A private notebook's work is cancelled by no one else, so its runtime
   * is ending.
   */
  abandoned: boolean;
}

/** A composite run while the coordinator works on it. */
interface RunState {
  readonly id: Protocol.RunId;
  readonly document: Document.State;
  /** The cells the run was accepted for. */
  readonly requested: ReadonlyArray<string>;
  fenced: boolean;
  readonly fence: Deferred.Deferred<void>;
  analysis: Analysis.Result | null;
  /** The latest public execution of each cell in this run. */
  readonly executions: Map<string, Mirrored>;
  /** Why a cell did not succeed in this run, so its readers skip. */
  readonly causes: Map<string, { readonly reason: string; readonly cause: string }>;
  /** Why a name has no capture in this run. */
  readonly transfers: Map<string, string>;
  /** Whether an execution of the run failed. */
  failed: boolean;
  /** Whether the run's end was reported. */
  done: boolean;
  attempt: Attempt | null;
  /** The run's plan steps, published once the plan is made. */
  segments: ReadonlyArray<Segment>;
}

/** The composite runtime: the child runtimes it started and the records it mirrors. */
interface Runtime {
  readonly id: Protocol.RuntimeId;
  readonly scope: Scope.Closeable;
  /** The child runtime it started on each engine. */
  readonly children: Map<string, string>;
  /** The engines whose child runtime it is starting, each done once that start settles. */
  readonly starting: Map<string, Deferred.Deferred<void>>;
  readonly mirrors: ReadonlyMap<string, Mirror>;
  stopping: boolean;
  ended: boolean;
}

const captureKey = (name: string, revision: Protocol.Revision) =>
  `${name}\u0000${revision.execution_id}\u0000${revision.update}`;

const now = () => Protocol.Schemas.Timestamp.make(new Date().toISOString());

/** The milliseconds between two child timestamps, or null when either is missing. */
const span = (from: string | null, to: string | null) =>
  from === null || to === null ? null : Math.max(0, Date.parse(to) - Date.parse(from));

const failure = (
  kind: string,
  message: string,
  related: Related = [],
  source = "mori",
): Outcome => ({
  kind: "failed",
  error: {
    kind,
    message,
    source,
    severity: "error",
    range: null,
    name: null,
    traceback: null,
    related,
  },
});

/** The composite revision a child revision stands for, or null when none does. */
function revisionOf(
  mirror: Mirror,
  revision: Protocol.Revision | null,
): Protocol.Revision | null {
  if (revision === null) {
    return null;
  }

  const owner = mirror.executions.get(revision.execution_id);
  const origin = mirror.origins.get(revision.execution_id);

  return owner?.kind === "bridge"
    ? (owner.staged?.revision ?? null)
    : owner?.kind === "cell"
      ? { execution_id: owner.exec.id, update: revision.update }
      : origin !== undefined
        ? { execution_id: origin, update: revision.update }
        : null;
}

/** A child execution's `depends_on`, in composite revisions. */
function dependsOf(
  mirror: Mirror,
  dependsOn: Readonly<Record<string, Protocol.Revision | null>>,
) {
  return Object.fromEntries(
    Object.entries(dependsOn).map(([name, revision]) => [
      name,
      revisionOf(mirror, revision),
    ]),
  );
}

/** Forgets a child execution the child retired, with its translations. */
function retired(mirror: Mirror, id: string) {
  mirror.executions.delete(id);

  for (const [item, bound] of mirror.variables) {
    if (bound.execution === id) {
      mirror.variables.delete(item);
    }
  }
}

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
      const attempts = new Set<Attempt>();
      const runs = new Map<string, RunState>();
      /** Shutdowns under way, which end child runtimes a later runtime must not reuse. */
      const shutdowns = new Set<Deferred.Deferred<void>>();
      let runtime: Runtime | null = null;
      /** Where each public input goes: the child and the child input it mirrors. */
      const inputs = new Map<
        string,
        { readonly child: Child.Child; readonly input: string }
      >();

      const projections = new Map<string, Projection.Projection>();

      /** The composite runtime variable reports describe. */
      const runtimeOf = () => Protocol.Schemas.RuntimeId.make(runtime?.id ?? "");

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
            .filter((kind) => kind === "python" || kind === "js" || kind === "sql"),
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
        capture: (name, rev, digest, ms) =>
          captures.set(captureKey(name, rev), {
            digest,
            exec: rev.execution_id,
            ms,
          }),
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
      const mirrorOf = (kind: string) =>
        runtime === null || runtime.ended ? undefined : runtime.mirrors.get(kind);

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

      // ---- translation ---------------------------------------------------

      const infoOf = (run: RunState, cell: string) => run.analysis?.info.get(cell);

      /** The public cell a private cell stands for, with a bridge standing for its definer. */
      const publicCell = (run: RunState, kind: string, privateId: string) => {
        const owner = projections.get(kind)?.owner(privateId);

        return owner?.kind === "cell"
          ? owner.id
          : owner?.kind === "bridge"
            ? run.analysis?.definers.get(owner.name)
            : undefined;
      };

      const related = (run: RunState, kind: string, entries: Related) =>
        entries.flatMap((entry) => {
          const id = publicCell(run, kind, entry.cell_id);
          const parsed = id === undefined ? undefined : infoOf(run, id)?.parsed;

          return id === undefined || parsed === undefined
            ? []
            : [
                {
                  ...entry,
                  cell_id: Protocol.Schemas.CellId.make(id),
                  range: Grammar.shift(entry.range, parsed),
                },
              ];
        });

      /**
       * The public outcome of a child cell execution.
       *
       * An engine skips the readers of a bridge that failed, and the composite reports
       * the failed transfer on each of them instead, with the engine's own message.
       */
      const outcomeOf = (
        exec: Mirrored,
        attempt: Attempt,
        outcome: Outcome,
      ): Outcome => {
        const run = exec.run;
        const kind = attempt.kind;
        const parsed = infoOf(run, exec.cell)?.parsed;

        switch (outcome.kind) {
          case "failed":
            return {
              kind: "failed",
              error: {
                ...outcome.error,
                range:
                  parsed === undefined
                    ? outcome.error.range
                    : Grammar.shift(outcome.error.range, parsed),
                related: related(run, kind, outcome.error.related),
              },
            };
          case "skipped": {
            const cause = outcome.related[0]?.cell_id;
            const transfer =
              cause === undefined ? undefined : attempt.failures.get(cause);

            if (cause !== undefined && transfer !== undefined) {
              const definer = publicCell(run, kind, cause);
              const owner = projections.get(kind)?.owner(cause);

              return failure(
                "transfer",
                transfer,
                definer === undefined || owner?.kind !== "bridge"
                  ? []
                  : [
                      {
                        cell_id: Protocol.Schemas.CellId.make(definer),
                        range: null,
                        message: `Defines ${owner.name}`,
                      },
                    ],
              );
            }

            return { ...outcome, related: related(run, kind, outcome.related) };
          }
          default:
            return outcome;
        }
      };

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

      const fence = (run: RunState) => {
        if (!run.fenced) {
          run.fenced = true;
          Deferred.doneUnsafe(run.fence, Exit.void);
        }
      };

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

      // ---- mirroring -----------------------------------------------------

      /** Maps a child execution of an attempt to its public execution, admitting extras. */
      const claim = (
        attempt: Attempt,
        execution: Protocol.Execution,
        privateId: string,
        cell: string,
      ) =>
        Effect.gen(function* () {
          const reserved = attempt.planned.get(privateId);

          if (reserved !== undefined) {
            attempt.planned.delete(privateId);

            return reserved;
          }

          // The child evaluated a cell the plan left out, or one cell twice, so the
          // evaluation gets a public execution of its own in the same run.
          const [admitted] = yield* planned(
            attempt.run,
            [cell],
            causeOf(attempt.mirror, attempt.run, execution),
          );

          if (admitted !== undefined) {
            attempt.executions.add(admitted);
            attempt.segment.executions.push(admitted.id);
            yield* publishSegment(attempt.run, attempt.segment);
          }

          return admitted;
        });

      /**
       * The public execution a child execution's cause stands for, when it is a cell's
       * execution in the same composite run, the only kind of cause the protocol names.
       */
      const causeOf = (
        mirror: Mirror,
        run: RunState,
        execution: Protocol.Execution,
      ) => {
        const caused =
          execution.caused_by_id === null
            ? undefined
            : mirror.executions.get(execution.caused_by_id);

        return caused?.kind === "cell" && caused.exec.run === run
          ? caused.exec.id
          : null;
      };

      /** What a child execution stands for, mapping it on first sight. */
      const entryOf = (kind: string, mirror: Mirror, execution: Protocol.Execution) =>
        Effect.gen(function* () {
          const known = mirror.executions.get(execution.id);

          if (known !== undefined) {
            return known;
          }

          const attempt =
            execution.run_id === null ? undefined : attemptOf(kind, execution.run_id);
          const privateId = execution.cell_id;
          const owner =
            privateId === null ? undefined : projections.get(kind)?.owner(privateId);

          if (attempt === undefined || privateId === null || owner === undefined) {
            return undefined;
          }

          let entry: Private;

          if (owner.kind === "cell") {
            const exec = yield* claim(attempt, execution, privateId, owner.id);

            if (exec === undefined) {
              return undefined;
            }

            entry = { kind: "cell", attempt, exec, consoles: new Map() };
            mirror.origins.set(execution.id, exec.id);
          } else if (owner.kind === "bridge") {
            entry = {
              kind: "bridge",
              attempt,
              staged: attempt.bridges.get(privateId) ?? null,
            };
          } else {
            entry = {
              kind: "export",
              attempt,
              name: owner.name,
              media: null,
              read: null,
              adopted: false,
              ms: null,
            };
          }

          mirror.executions.set(execution.id, entry);

          return entry;
        });

      /** Forgets every capture of a blob the spool no longer holds, so its producer runs again. */
      const invalidate = (digest: string) => {
        for (const [key, held] of captures) {
          if (held.digest === digest) {
            captures.delete(key);
          }
        }
      };

      /**
       * Files the capture of an export once it succeeded and showed its receipt, in
       * whichever order the two arrive.
       */
      const capture = (mirror: Mirror, entry: Export) =>
        Effect.gen(function* () {
          if (entry.read === null || entry.media === null || entry.adopted) {
            return;
          }

          entry.adopted = true;

          const run = entry.attempt.run;
          const revision = revisionOf(mirror, entry.read.revision);

          if (revision === null) {
            run.transfers.set(
              entry.name,
              `The export of ${entry.name} read no revision`,
            );

            return;
          }

          const adopted = yield* options.spool
            .adopt(
              entry.attempt.child.id,
              entry.name,
              entry.media,
              `revision:${revision.execution_id}`,
            )
            .pipe(Effect.result);

          if (Result.isFailure(adopted)) {
            run.transfers.set(entry.name, adopted.failure.message);

            return;
          }

          captures.set(captureKey(entry.name, revision), {
            digest: adopted.success.digest,
            exec: revision.execution_id,
            ms: entry.ms,
          });
          run.transfers.delete(entry.name);
        });

      /** Publishes what a child execution's record says. */
      const progress = (kind: string, mirror: Mirror, execution: Protocol.Execution) =>
        Effect.gen(function* () {
          const entry = yield* entryOf(kind, mirror, execution);
          const state = execution.state;

          if (entry === undefined) {
            return;
          }

          if (entry.kind === "cell") {
            const exec = entry.exec;
            const cause = causeOf(mirror, exec.run, execution);

            // A child can name the cause on any frame, so the first one that does sets it,
            // before the execution completes and its cause can no longer change.
            if (exec.cause === null && cause !== null && !exec.completed) {
              exec.cause = cause;
              yield* report(
                Backend.Event.Caused({ executionId: exec.id, causedById: cause }),
              );
            }

            // A child republishes a completed execution whose own code updated a value
            // it read, with the entry advanced to the update, so the public execution's
            // entry advances with it and its result stays current.
            if (exec.completed) {
              if (state.status !== "completed") {
                return;
              }

              for (const [name, read] of Object.entries(
                dependsOf(mirror, state.depends_on),
              )) {
                const current = revisions.get(name);
                const held = exec.reads?.[name];

                if (
                  read === null ||
                  current === undefined ||
                  read.execution_id !== current.execution_id ||
                  read.update !== current.update ||
                  held === undefined ||
                  held === null ||
                  held.update === read.update
                ) {
                  continue;
                }

                exec.reads = { ...exec.reads, [name]: read };
                yield* report(
                  Backend.Event.Advanced({
                    runtimeId: runtimeOf(),
                    executionId: exec.id,
                    name,
                  }),
                );
              }

              return;
            }

            // The child's own times go through, so an execution published late, as
            // after a held answer, keeps the duration the child measured.
            if (state.status === "running") {
              yield* started(exec, state.started_at);
            } else if (state.status === "completed") {
              if (state.started_at !== null) {
                yield* started(exec, state.started_at);
              }

              // The child cancelled work the composite never asked it to cancel, so its
              // runtime is ending, and the fault that follows settles the execution.
              if (state.outcome.kind === "cancelled" && !exec.run.fenced) {
                entry.attempt.abandoned = true;

                return;
              }

              yield* completed(
                exec,
                outcomeOf(exec, entry.attempt, state.outcome),
                dependsOf(mirror, state.depends_on),
                state.completed_at,
              );
            }

            return;
          }

          if (state.status !== "completed") {
            return;
          }

          if (entry.kind === "bridge") {
            const bridge = execution.cell_id;
            const input =
              bridge === null ? undefined : entry.attempt.segment.inputs.get(bridge);

            if (
              bridge !== null &&
              input !== undefined &&
              state.outcome.kind === "succeeded"
            ) {
              entry.attempt.segment.inputs.set(bridge, {
                ...input,
                materialize_ms: span(state.started_at, state.completed_at),
              });
              yield* publishSegment(entry.attempt.run, entry.attempt.segment);
            }

            if (state.outcome.kind === "failed" && execution.cell_id !== null) {
              entry.attempt.failures.set(
                execution.cell_id,
                state.outcome.error.message,
              );

              // A blob that is missing or damaged left the spool, so its revision has
              // no capture and the next reader's plan runs the producer again.
              if (
                entry.staged !== null &&
                options.spool.blob(entry.staged.digest) === undefined
              ) {
                invalidate(entry.staged.digest);
              }
            }

            return;
          }

          if (state.outcome.kind !== "succeeded") {
            entry.attempt.run.transfers.set(
              entry.name,
              state.outcome.kind === "failed"
                ? state.outcome.error.message
                : `The export of ${entry.name} was ${state.outcome.kind}`,
            );

            return;
          }

          entry.read = { revision: state.depends_on[entry.name] ?? null };
          entry.ms = span(state.started_at, state.completed_at);
          yield* capture(mirror, entry);
        });

      /** Mirrors an output, console entry, or variable of a child execution. */
      const item = (
        mirror: Mirror,
        record: Extract<
          Child.Record,
          { _tag: "Output" | "Console" | "Input" | "Variable" }
        >,
      ) =>
        Effect.gen(function* () {
          switch (record._tag) {
            case "Output": {
              const entry = mirror.executions.get(record.output.execution_id);

              if (entry?.kind === "export") {
                entry.media = record.output.media;

                return yield* capture(mirror, entry);
              }

              if (entry?.kind !== "cell") {
                return;
              }

              const shown = JSON.stringify(record.output.media);

              if (entry.exec.output !== shown) {
                entry.exec.output = shown;
                yield* report(
                  Backend.Event.OutputDisplayed({
                    executionId: entry.exec.id,
                    media: record.output.media,
                  }),
                );
              }

              return;
            }
            case "Console": {
              const entry = mirror.executions.get(record.console.execution_id);

              if (entry?.kind !== "cell") {
                return;
              }

              const id = entry.consoles.get(record.console.id) ?? Ids.item();
              const shown = JSON.stringify(record.console.content);

              entry.consoles.set(record.console.id, id);

              if (entry.exec.consoles.get(id) !== shown) {
                entry.exec.consoles.set(id, shown);
                yield* report(
                  Backend.Event.ConsoleAppended({
                    executionId: entry.exec.id,
                    content: record.console.content,
                    id,
                  }),
                );
              }

              return;
            }
            case "Input": {
              const input = record.input;
              const entry = mirror.executions.get(input.execution_id);

              // Core cancels a public input when its execution completes, and answers
              // one when its reply reaches the child, so only a new prompt goes out.
              if (
                entry?.kind !== "cell" ||
                input.status !== "pending" ||
                mirror.inputs.has(input.id)
              ) {
                return;
              }

              const id = Ids.item();

              mirror.inputs.set(input.id, id);
              inputs.set(id, { child: entry.attempt.child, input: input.id });

              return yield* report(
                Backend.Event.InputRequested({
                  executionId: entry.exec.id,
                  prompt: input.prompt,
                  password: input.password,
                  id,
                }),
              );
            }
            case "Variable": {
              const variable = record.variable;
              const entry = mirror.executions.get(variable.execution_id);

              if (entry?.kind !== "cell") {
                return;
              }

              mirror.variables.set(variable.id, {
                name: variable.name,
                exec: entry.exec,
                execution: variable.execution_id,
              });

              return yield* advance(mirror, entry.exec, variable);
            }
          }
        });

      /** The public execution that binds each name in the composite runtime. */
      const binders = new Map<string, Protocol.ExecutionId>();

      /**
       * Brings a public binding to the execution and revision a child record names: a
       * record of another execution binds the name anew, at the revision it carried
       * forward when it kept an earlier execution's value, and each later update of the
       * binding advances it to the child's revision, one public update at a time.
       */
      const advance = (mirror: Mirror, exec: Mirrored, variable: Protocol.Variable) =>
        Effect.gen(function* () {
          const details = {
            name: variable.name,
            type: variable.type,
            preview: variable.preview,
          };
          const carried =
            variable.revision.execution_id === variable.execution_id
              ? undefined
              : (revisionOf(mirror, variable.revision) ?? undefined);

          if (binders.get(variable.name) !== exec.id) {
            const revision = carried ?? { execution_id: exec.id, update: 0 };

            binders.set(variable.name, exec.id);
            revisions.set(variable.name, revision);

            return yield* report(
              Backend.Event.VariableBound({
                executionId: exec.id,
                ...details,
                revision: carried,
              }),
            );
          }

          const current = revisions.get(variable.name);

          if (current !== undefined && current.update < variable.revision.update) {
            for (
              let update = current.update + 1;
              update <= variable.revision.update;
              update++
            ) {
              revisions.set(variable.name, { ...current, update });
              yield* report(
                Backend.Event.VariableUpdated({ runtimeId: runtimeOf(), ...details }),
              );
            }

            return;
          }

          // A later frame of the same binding describes its value better, as marimo's
          // preview of a value it formatted after binding it does.
          yield* report(
            Backend.Event.VariableBound({
              executionId: exec.id,
              ...details,
              revision: current,
            }),
          );
        });

      /** Unbinds the public name a child variable item held, when it still holds it. */
      const unbind = (mirror: Mirror, id: string) =>
        Effect.gen(function* () {
          const bound = mirror.variables.get(id);

          mirror.variables.delete(id);

          if (
            bound !== undefined &&
            revisions.get(bound.name)?.execution_id === bound.exec.id
          ) {
            revisions.delete(bound.name);
            binders.delete(bound.name);
            yield* report(
              Backend.Event.VariableUnbound({
                runtimeId: runtimeOf(),
                name: bound.name,
              }),
            );
          }
        });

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

      /** Mirrors one record of an execution child's log, in log order. */
      const mirror = (kind: string, record: Child.Record) =>
        Effect.gen(function* () {
          if (record._tag === "Invalid") {
            return yield* fault(
              `The ${kind} engine broke the protocol: ${record.message}`,
            );
          }

          // The coordinator's account of the child is gone, as when it dropped records
          // the coordinator never saw or its engine's process was retired, so a runtime
          // that holds the child faults, and the next run opens a fresh one.
          if (record._tag === "Lost") {
            const current = runtime;

            return current !== null &&
              (current.children.has(kind) || current.starting.has(kind))
              ? yield* fault(`The ${kind} engine lost its records: ${record.message}`)
              : undefined;
          }

          if (record._tag === "Runtime") {
            return yield* correlate(kind, record.runtime);
          }

          const records = mirrorOf(kind);

          if (records === undefined) {
            return;
          }

          switch (record._tag) {
            case "Run": {
              const attempt = attemptOf(kind, record.run.id);

              // A child publishes a run's completion after its executions and items.
              if (attempt !== undefined && record.run.state.status === "completed") {
                yield* end(attempt);
              }

              return;
            }
            case "Execution":
              return yield* progress(kind, records, record.execution);
            case "ExecutionRemoved":
              return retired(records, record.id);
            case "Output":
            case "Console":
            case "Input":
            case "Variable":
              return yield* item(records, record);
            case "Idle":
              return;
            case "VariableRemoved":
              return yield* unbind(records, record.id);
          }
        });

      for (const { engine, connection } of options.engines) {
        projections.set(
          engine.kind,
          yield* Projection.make({
            engine,
            connection,
            observe: (record) => mirror(engine.kind, record),
            locked,
          }),
        );
      }

      const analyzer = yield* Analysis.make(projections);

      // ---- orchestration -------------------------------------------------

      /** Waits for `effect`, or for the run's fence, whichever comes first. */
      const unlessFenced = <A, E, R>(run: RunState, effect: Effect.Effect<A, E, R>) =>
        Effect.raceFirst(effect, Effect.as(Deferred.await(run.fence), undefined));

      const markdown = (run: RunState, exec: Mirrored) =>
        Effect.gen(function* () {
          const body = infoOf(run, exec.cell)?.parsed.body ?? "";
          const html = marked.parse(body, { async: false });

          yield* started(exec);
          yield* report(
            Backend.Event.OutputDisplayed({
              executionId: exec.id,
              media: {
                mimetype: "text/html",
                data: `<div class="markdown">${html}</div>`,
              },
            }),
          );
          yield* completed(exec, { kind: "succeeded" });
        });

      /**
       * Completes cells a step cannot run: disabled, kept from running by an error in
       * the run's analysis, or below a cell that did not succeed.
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

      /** The foreign names a cell reads, with the cells that define them. */
      const foreignReads = (run: RunState, cell: string) => {
        const engine = infoOf(run, cell)?.engine;

        return (run.analysis?.cells[cell]?.refs ?? []).filter((name) => {
          const definer = run.analysis?.definers.get(name);

          return definer !== undefined && infoOf(run, definer)?.engine !== engine;
        });
      };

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
          ...bridged.flatMap((name) =>
            needed.has(name) ? [projection.bridge(name)] : [],
          ),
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
              const records = mirrorOf(kind);

              if (run.fenced || records === undefined) {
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
                mirror: records,
                run,
                segment: record,
                childRun: answer.success.id,
                planned: new Map(
                  runnable.map((exec) => [projection.cell(exec.cell), exec]),
                ),
                executions: new Set(runnable),
                bridges: new Map(
                  [...staged].map(([name, held]) => [projection.bridge(name), held]),
                ),
                failures: new Map(),
                transfers,
                done: Deferred.makeUnsafe<void>(),
                abandoned: false,
              };

              attempts.add(attempt);
              run.attempt = attempt;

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
              },
            });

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

      const backend: Backend.Backend<Prepared> = {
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
            for (const [kind, mirror] of runtime.mirrors) {
              const item = [...mirror.variables.values()].find(
                (binding) =>
                  binding.name === name && binding.exec.id === revision.execution_id,
              );
              const projection = projections.get(kind);
              if (item && projection) {
                const sample = Effect.flatMap(projection.execution, (child) =>
                  child.readValue
                    ? child.readValue(
                        name,
                        {
                          execution_id: Protocol.Schemas.ExecutionId.make(
                            item.execution,
                          ),
                          update: revision.update,
                        },
                        accept,
                      )
                    : kind === "python"
                      ? Effect.fail(
                          new Child.ChildError({
                            message: `Python binding ${name} has no held export. Read it in a JavaScript or SQL cell and run the producer to capture its revision.`,
                          }),
                        )
                      : Effect.succeed(null),
                );
                return yield* sample.pipe(
                  Effect.mapError(
                    (error) => new Backend.BackendError({ message: error.message }),
                  ),
                );
              }
            }
            return null;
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
                const runtime = (yield* child.live) ?? (yield* child.start);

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
            const current: Runtime = {
              id: runtimeId,
              scope: yield* Scope.fork(scope),
              children: new Map(
                prepared.children.map(({ kind, runtime }) => [kind, runtime.id]),
              ),
              starting: new Map(),
              mirrors: new Map(
                options.engines.map(({ engine }) => [engine.kind, emptyMirror()]),
              ),
              stopping: false,
              ended: false,
            };

            runtime = current;
            prepared.adopt();
            revisions.clear();
            binders.clear();
            inputs.clear();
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
              transfers: new Map(),
              failed: false,
              done: false,
              attempt: null,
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
            const target = inputs.get(inputId);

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

              for (const records of runtime?.mirrors.values() ?? []) {
                for (const [id, entry] of records.executions) {
                  if (entry.attempt.run.id === runId) {
                    retired(records, id);
                  }
                }

                // An origin stays while a binding still holds a revision it names, or
                // while its execution is the one a cell's latest replaced.
                const replaced = new Set(predecessors.values());

                for (const [id, origin] of records.origins) {
                  if (
                    !mirrored.has(origin) &&
                    !replaced.has(origin) &&
                    ![...revisions.values()].some(
                      (revision) => revision.execution_id === origin,
                    )
                  ) {
                    records.origins.delete(id);
                  }
                }
              }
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
