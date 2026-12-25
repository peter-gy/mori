/** The one interface through which a SQL notebook reaches its database engine. @module */
import * as Backend from "@mori/core/Backend";
import type * as Protocol from "@mori/core/Protocol";
import type { Capture } from "@mori/core/Value";
import type * as Relations from "@mori/protocol/Relations";
import { Effect } from "effect";
import type { Option, Scope } from "effect";
import type * as Render from "../Render.ts";
import type * as Cell from "../SqlCell.ts";
import type { Settled } from "./transaction.ts";

export const backendError = (cause: unknown) =>
  new Backend.BackendError({
    message: cause instanceof Error ? cause.message : String(cause),
  });

export const attempt = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: backendError });

/**
 * Runs native work and waits for it to settle, also when the caller is interrupted.
 *
 * The signal aborts on interruption. A caller that holds a connection, a file, or a
 * permit around this effect therefore releases it only once the engine let go of it.
 */
export const settled = <A>(work: (signal: AbortSignal) => Promise<A>) =>
  Effect.callback<A, Backend.BackendError>((resume, signal) => {
    const running = work(signal).then(
      (value) => resume(Effect.succeed(value)),
      (error: unknown) => resume(Effect.fail(backendError(error))),
    );
    return Effect.promise(() => running);
  });

/** Runs a session call while nothing else uses the session, or answers none. */
export type Borrow = <A, E>(
  call: Effect.Effect<A, E>,
) => Effect.Effect<Option.Option<A>, E>;

/** A relation of the session's catalog, with the statement that defines it. */
export interface Definition {
  readonly reference: ReadonlyArray<string>;
  readonly sql: string;
  readonly kind: "table" | "view";
}

/** A statement the engine rejects, with where it stopped reading. */
export interface Issue {
  readonly message: string;
  readonly offset?: number;
  readonly kind: string;
}

/** What the session did, told in the step it did it, before the call that asked settles. */
export type SessionEvent =
  | ({ readonly kind: "settled" } & Settled)
  | {
      /**
       * The engine lost the session. The next call finds a new one without the
       * `temporary` relations, the session's settings, and the open transaction.
       */
      readonly kind: "lost";
      readonly temporary: ReadonlyArray<string>;
      /** The statement it was running, when the database may hold its effect. */
      readonly unsettled: Pick<Settled, "control" | "wrote"> | null;
    };

type Reply<A> = Effect.Effect<A, Backend.BackendError>;

/**
 * One notebook's database: an execution session that runs its cells, and independent
 * connections for analysis, persistent catalog reads, and retained results.
 *
 * Every effect settles before it returns, so an interrupted call leaves no native work
 * behind. Interrupting a call never costs the session its state. `interrupt` may, and
 * then the driver tells {@link Driver.watchSession}. A read that a caller leaves keeps an
 * open transaction as it is. The caller runs one session call at
 * a time: `inspectTemporary`, `selectionSources`, `stableFunctions`, `readTable`,
 * `execute`, `bind`, `materialize`, `discard`, and `queryCatalog` of a
 * temporary relation.
 */
export interface Driver {
  readonly catalog: Render.Catalog;
  /** Reads the persistent relations, which stays available while a cell runs. */
  readonly inspect: Reply<{
    relations: ReadonlyArray<Render.CatalogRelation>;
    schemas: ReadonlyArray<string>;
  }>;
  /** Reads the session's temporary relations. */
  readonly inspectTemporary: Reply<ReadonlyArray<Render.CatalogRelation>>;
  /** Reads the definitions of the relations with one of `names`, in any schema. */
  readonly selectionSources: (
    names: ReadonlyArray<string>,
  ) => Reply<ReadonlyArray<Definition>>;
  /**
   * Answers which of the named functions the engine guarantees return the same
   * result for the same arguments. Lowercase names in, lowercase names out.
   */
  readonly stableFunctions: (
    names: ReadonlyArray<string>,
  ) => Reply<ReadonlyArray<string>>;
  /** Reads every row of a session relation as one Arrow stream. */
  readonly readTable: (name: string) => Reply<Capture>;
  /**
   * Executes one statement, and retains its rows when a revision is supplied. A
   * statement that fails or is interrupted retains nothing.
   */
  readonly execute: (sql: string, revision?: string) => Reply<Render.Result>;
  readonly queryCatalog: (
    relation: Render.CatalogRelation,
    query: Relations.Query,
  ) => Reply<Relations.Result>;
  readonly queryRelation: (
    relation: Relations.Descriptor,
    query: Relations.Query,
  ) => Reply<Relations.Result>;
  readonly exportRelation: (
    relation: Relations.Descriptor,
    selection: Relations.ExportSelection,
    destination: string,
  ) => Reply<void>;
  readonly releaseRelation: (revision: string) => Reply<void>;
  /** Creates or replaces a session view over the supplied query. */
  readonly bind: (name: string, sql: string) => Reply<void>;
  /** Binds the rows of a staged relation, which the engine may store. */
  readonly materialize: (name: string, sql: string) => Reply<void>;
  /** Drops a session binding while preserving physical catalog relations. */
  readonly discard: (name: string) => Reply<void>;
  /** Stops the statement the session is running, whoever asked for it. */
  readonly interrupt: Effect.Effect<void>;
  /** Replaces the session with an empty one. */
  readonly reset: Reply<void>;
  /**
   * Tells `listener` about every statement that may have changed the database or the
   * transaction, also a read that aborted it, one that failed or whose caller went away, and about a session the
   * engine lost. A `reset` is not a loss.
   */
  readonly watchSession: (
    listener: (event: SessionEvent) => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly validate: (sql: string) => Reply<Issue | undefined>;
  readonly copy: (target: string) => Reply<void>;
  /** Evaluates a draft, reading each `{name}` it holds from `parameters`. */
  readonly previewSqlDraft?: (
    code: string,
    parameters: ReadonlyMap<string, Cell.Literal>,
  ) => Effect.Effect<
    Protocol.Media,
    Protocol.Problems.InvalidRequestProblem | Protocol.Problems.ConflictProblem
  >;
  /**
   * The reads of others inside an open transaction, for an engine that cannot stop one
   * without losing the transaction.
   */
  readonly guests?: {
    /** Answers why a read of a temporary relation has to wait for the end. */
    readonly refuses: (
      relation: Render.CatalogRelation,
      query: Relations.Query,
    ) => string | undefined;
    /** Whether such a read holds the session now. */
    readonly reading: () => boolean;
  };
  /** Finds what other programs commit, for an engine that admits them. */
  readonly external?: {
    /** Captures a change-detection baseline when a table is first evaluated. */
    readonly observe: (table: string) => Reply<void>;
    /**
     * Answers the tables that other programs may have changed since the previous check.
     * The session tells its own commits from theirs, so the check borrows it for a
     * moment. When `borrow` answers nothing, a check that has to know leaves the commits
     * to the next one.
     */
    readonly changes: (
      borrow: Borrow,
    ) => Reply<ReadonlyArray<{ readonly table: string; readonly certain: boolean }>>;
  };
}
