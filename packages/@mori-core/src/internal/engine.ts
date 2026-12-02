/**
 * The one way a notebook reaches its backend.
 *
 * The engine owns the backend a notebook makes, and nothing else holds it. Every call
 * is suspended, so a backend that throws while it builds an effect, dies, or fails
 * reaches the notebook as a {@link Fault}, which the notebook handles the same way
 * whatever happened. The engine counts the calls in flight, refuses calls once it
 * retired, and its {@link Engine.retire} waits for the calls in flight, so a notebook's
 * teardown releases the backend's resources only after its last call returned.
 *
 * @module
 */
import type * as Relations from "@mori/protocol/Relations";
import type * as Sql from "@mori/protocol/Sql";
import type { ReadResult } from "../Value.ts";
import { Cause, Data, Deferred, Effect, Exit, Option, Predicate } from "effect";
import type * as Scope from "effect/Scope";
import * as Backend from "../Backend.ts";
import type * as Document from "../Document.ts";
import type * as Protocol from "../Protocol.ts";

/** A backend call that threw, died, or failed, or that came after the engine retired. */
export class Fault extends Data.TaggedError("Fault")<{
  readonly operation: string;
  readonly message: string;
}> {}

/** A backend's commands, each answering what went wrong as a {@link Fault}. */
export interface Engine {
  readonly queryRelation?:
    | ((
        executionId: Protocol.ExecutionId,
        revision: string,
        query: Relations.Query,
      ) => Effect.Effect<Relations.Result | null, Fault>)
    | undefined;
  readonly exportRelation?:
    | ((
        executionId: Protocol.ExecutionId,
        revision: string,
        selection: Relations.ExportSelection,
        destination: string,
      ) => Effect.Effect<boolean, Fault>)
    | undefined;
  readonly sqlSelectionQuery?:
    | ((
        document: Document.State,
        executionId: Protocol.ExecutionId,
        revision: string,
        selection: Relations.ExportSelection,
      ) => Effect.Effect<Sql.SelectionQuery | null, Fault>)
    | undefined;
  readonly querySqlCatalog?:
    | ((
        request: Sql.CatalogQuery,
      ) => Effect.Effect<
        Relations.Result,
        | Fault
        | Protocol.Problems.NotFoundProblem
        | Protocol.Problems.InvalidRequestProblem
        | Relations.StaleRelationProblem
      >)
    | undefined;
  readonly previewSqlDraft?:
    | ((
        code: string,
      ) => Effect.Effect<
        Protocol.Media,
        | Fault
        | Protocol.Problems.InvalidRequestProblem
        | Protocol.Problems.ConflictProblem
      >)
    | undefined;
  readonly sqlCatalog?:
    | ((document: Document.State) => Effect.Effect<Sql.Catalog, Fault>)
    | undefined;
  readonly commitBinding?:
    | ((
        id: string,
        value: Protocol.Json,
      ) => Effect.Effect<void, Fault | Protocol.Problems.InvalidRequestProblem>)
    | undefined;
  readonly readValue?:
    | ((
        name: string,
        revision: Protocol.Revision,
        accept?: string,
      ) => Effect.Effect<ReadResult | null, Fault>)
    | undefined;
  /** Prepares a runtime. A request for decisions passes through as it is. */
  readonly prepare: (
    decisions: Readonly<Record<string, string>> | undefined,
  ) => Effect.Effect<
    Prepared,
    Fault | Protocol.Problems.DecisionRequiredProblem,
    Scope.Scope
  >;
  readonly start: (
    runtimeId: Protocol.RuntimeId,
    prepared: Prepared,
  ) => Effect.Effect<void, Fault>;
  readonly stop: (runtimeId: Protocol.RuntimeId) => Effect.Effect<void, Fault>;
  readonly runCells: (run: Backend.CellRun) => Effect.Effect<void, Fault>;
  readonly execute: ((run: Backend.CodeRun) => Effect.Effect<void, Fault>) | undefined;
  readonly interrupt: Effect.Effect<void, Fault>;
  readonly cancel: (runId: Protocol.RunId) => Effect.Effect<void, Fault>;
  /** Delivers an answer. A refusal passes through as it is. */
  readonly replyInput: (
    inputId: Protocol.ItemId,
    value: string,
  ) => Effect.Effect<
    void,
    Fault | Protocol.Problems.ConflictProblem | Protocol.Problems.NotFoundProblem
  >;
  readonly forget: (runId: Protocol.RunId) => Effect.Effect<void, Fault>;
  readonly syntax: Backend.Backend["syntax"];
  readonly analyze:
    | ((
        document: Document.State,
      ) => Effect.Effect<Readonly<Record<string, Protocol.CellAnalysis>>, Fault>)
    | undefined;
  /** Saves a revision. A store's request for a decision passes through as it is. */
  readonly save:
    | ((
        document: Document.State,
        decisions: Readonly<Record<string, string>>,
      ) => Effect.Effect<
        Backend.Saved | void,
        Fault | Protocol.Problems.DecisionRequiredProblem
      >)
    | undefined;
  /** Refuses every later call and waits until the calls in flight have returned. */
  readonly retire: Effect.Effect<void>;
}

/**
 * What a backend's preparation handed over, which the engine passes back to the same
 * backend's `start` without looking inside.
 */
export interface Prepared {
  readonly value: unknown;
}

/** What went wrong in `cause`, in words a record can carry. */
const describe = (cause: Cause.Cause<unknown>): string => {
  const failure = Cause.squash(cause);

  return failure instanceof Error ? failure.message : String(failure);
};

/**
 * Makes a notebook's backend with `make` and answers its engine.
 *
 * A `make` that throws or dies fails with a `BackendError` naming what went wrong,
 * as one that fails does.
 */
export const make = (
  make: Backend.Make,
  context: Backend.Context,
): Effect.Effect<Engine, Backend.BackendError, Scope.Scope> =>
  Effect.gen(function* () {
    const backend = yield* Effect.suspend(() => make(context)).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.fail(
              Option.getOrElse(
                Cause.findErrorOption(cause),
                () => new Backend.BackendError({ message: describe(cause) }),
              ),
            ),
      ),
    );
    let retired = false;
    let active = 0;
    let idle: Deferred.Deferred<void> | null = null;

    /**
     * Runs one backend call. `kept` lets an expected error through as it is, and every
     * other failure, a defect, or an exception becomes a `Fault`. An interruption stays
     * an interruption.
     */
    const call = <A, E, K = never, R = never>(
      operation: string,
      invoke: () => Effect.Effect<A, E, R>,
      kept: (error: E) => error is E & K = (error): error is E & K => false,
    ): Effect.Effect<A, Fault | K, R> =>
      Effect.suspend(() => {
        if (retired) {
          return Effect.fail(
            new Fault({ operation, message: "The notebook's engine was released" }),
          );
        }
        active += 1;

        return Effect.suspend(invoke).pipe(
          Effect.catchCause((cause): Effect.Effect<never, Fault | K, R> => {
            if (Cause.hasInterruptsOnly(cause)) {
              return Effect.interrupt;
            }
            const error = Cause.findErrorOption(cause);

            return Option.isSome(error) && kept(error.value)
              ? Effect.fail(error.value)
              : Effect.fail(new Fault({ operation, message: describe(cause) }));
          }),
          Effect.ensuring(
            Effect.sync(() => {
              active -= 1;

              if (active === 0 && idle !== null) {
                Deferred.doneUnsafe(idle, Exit.void);
                idle = null;
              }
            }),
          ),
        );
      });

    const queryRelation = backend.queryRelation;
    const exportRelation = backend.exportRelation;
    const sqlCatalog = backend.sqlCatalog;
    const previewSqlDraft = backend.previewSqlDraft;
    const querySqlCatalog = backend.querySqlCatalog;
    const sqlSelectionQuery = backend.sqlSelectionQuery;
    const commitBinding = backend.commitBinding;
    const readValue = backend.readValue;
    const execute = backend.execute;
    const analyze = backend.analyze;
    const save = backend.save;

    return {
      syntax: backend.syntax,
      queryRelation:
        queryRelation &&
        ((executionId, revision, query) =>
          call("queryRelation", () => queryRelation(executionId, revision, query))),
      exportRelation:
        exportRelation &&
        ((executionId, revision, selection, destination) =>
          call("exportRelation", () =>
            exportRelation(executionId, revision, selection, destination),
          )),
      sqlSelectionQuery:
        sqlSelectionQuery &&
        ((document, executionId, revision, selection) =>
          call("sqlSelectionQuery", () =>
            sqlSelectionQuery(document, executionId, revision, selection),
          )),
      querySqlCatalog:
        querySqlCatalog &&
        ((request) =>
          call(
            "querySqlCatalog",
            () => querySqlCatalog(request),
            (error) => error._tag !== "BackendError",
          )),
      previewSqlDraft:
        previewSqlDraft &&
        ((code) =>
          call(
            "previewSqlDraft",
            () => previewSqlDraft(code),
            (
              error,
            ): error is
              | Protocol.Problems.InvalidRequestProblem
              | Protocol.Problems.ConflictProblem =>
              Predicate.isTagged(error, "InvalidRequestProblem") ||
              Predicate.isTagged(error, "ConflictProblem"),
          )),
      sqlCatalog:
        sqlCatalog && ((document) => call("sqlCatalog", () => sqlCatalog(document))),
      commitBinding:
        commitBinding &&
        ((id, value) =>
          call(
            "commitBinding",
            () => commitBinding(id, value),
            (error): error is Protocol.Problems.InvalidRequestProblem =>
              Predicate.isTagged(error, "InvalidRequestProblem"),
          )),
      readValue:
        readValue &&
        ((name, revision, accept) =>
          call("readValue", () => readValue(name, revision, accept))),
      prepare: (decisions) =>
        call(
          "prepare",
          () =>
            Effect.map(backend.prepare(decisions), (value): Prepared => ({ value })),
          (error): error is Protocol.Problems.DecisionRequiredProblem =>
            Predicate.isTagged(error, "DecisionRequiredProblem"),
        ),
      start: (runtimeId, prepared) =>
        call("start", () => backend.start(runtimeId, prepared.value)),
      stop: (runtimeId) => call("stop", () => backend.stop(runtimeId)),
      runCells: (run) => call("runCells", () => backend.runCells(run)),
      execute:
        execute === undefined
          ? undefined
          : (run) => call("execute", () => execute(run)),
      interrupt: call("interrupt", () => backend.interrupt),
      cancel: (runId) => call("cancel", () => backend.cancel(runId)),
      replyInput: (inputId, value) =>
        call(
          "replyInput",
          () => backend.replyInput(inputId, value),
          (
            error,
          ): error is
            | Protocol.Problems.ConflictProblem
            | Protocol.Problems.NotFoundProblem =>
            Predicate.isTagged(error, "ConflictProblem") ||
            Predicate.isTagged(error, "NotFoundProblem"),
        ),
      forget: (runId) => call("forget", () => backend.forget(runId)),
      analyze:
        analyze === undefined
          ? undefined
          : (document) => call("analyze", () => analyze(document)),
      save:
        save === undefined
          ? undefined
          : (document, decisions) =>
              call(
                "save",
                () => save(document, decisions),
                (error): error is Protocol.Problems.DecisionRequiredProblem =>
                  Predicate.isTagged(error, "DecisionRequiredProblem"),
              ),
      retire: Effect.suspend(() => {
        retired = true;

        if (active === 0) {
          return Effect.void;
        }
        idle ??= Deferred.makeUnsafe<void>();

        return Deferred.await(idle);
      }),
    } satisfies Engine;
  });
