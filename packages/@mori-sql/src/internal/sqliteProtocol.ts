/** The calls a SQLite worker process answers, as they cross the IPC channel. @module */
import type * as Relations from "@mori/protocol/Relations";
import type { CatalogRelation, Result } from "../Render.ts";
import type { EncodedAttachment } from "./attachment.ts";
import type { Definition } from "./driver.ts";
import type { Destination } from "./sqliteRelations.ts";
import type { Settled } from "./transaction.ts";

/** The database a worker opens, with the session state a fresh worker can restore. */
export interface Database {
  readonly path: string;
  readonly readWrite: boolean;
  /** Whether nothing reads the database after a crash of the machine. */
  readonly disposable: boolean;
  /** Milliseconds to wait for a lock another process holds. */
  readonly timeout: number;
  readonly attachments: ReadonlyArray<EncodedAttachment>;
  readonly views: ReadonlyArray<View>;
}

interface View {
  readonly name: string;
  readonly sql: string;
}

/**
 * A number that another connection's commit changes and the session's own commits leave
 * alone, by which the session tells whose commit changed the file.
 */
export type DataVersion = number;

/** What a session holds after a call changed it. */
export interface Session {
  /** What the call did to the database, and whether it left a transaction open. */
  readonly settled: Omit<Settled, "control">;
  /** Every temporary table and view, committed or not, unless they are as last told. */
  readonly temporary?: ReadonlyArray<string> | undefined;
  /** The committed views a fresh worker can restore, unless they are as last told. */
  readonly views?: ReadonlyArray<View> | undefined;
}

export interface Calls {
  open: { request: Database; reply: DataVersion };
  /** Reads the {@link DataVersion} of a session outside a transaction. */
  "data-version": { request: null; reply: DataVersion };
  read: { request: { name: string }; reply: { chunks: Array<string>; at: string } };
  "selection-sources": {
    request: { names: ReadonlyArray<string> };
    reply: ReadonlyArray<Definition>;
  };
  "stable-functions": {
    request: { names: ReadonlyArray<string> };
    reply: ReadonlyArray<string>;
  };
  "temporary-catalog": { request: null; reply: ReadonlyArray<CatalogRelation> };
  "catalog-query": {
    request: { relation: CatalogRelation; query: Relations.Query };
    reply: Relations.Result;
  };
  execute: {
    request: {
      sql: string;
      /** Whether the statement only reads, so the session stays as it was. */
      reads: boolean;
      destination?: Destination | undefined;
    };
    reply: Result;
  };
  query: {
    request: { path: string; relation: Relations.Descriptor; query: Relations.Query };
    reply: Relations.Result;
  };
  export: {
    request: {
      path: string;
      relation: Relations.Descriptor;
      selection: Relations.ExportSelection;
      destination: string;
    };
    reply: null;
  };
  bind: { request: View; reply: null };
  discard: { request: { name: string }; reply: null };
  hash: { request: { names: ReadonlyArray<string> }; reply: Record<string, string> };
}

export type Op = keyof Calls;

/** One call, or word that nobody waits for the call `abandon` names any more. */
export type Message<K extends Op = Op> =
  | { readonly id: number; readonly op: K; readonly request: Calls[K]["request"] }
  | { readonly abandon: number };

/** The answer to the call with the same id. */
export type Answer<K extends Op = Op> = {
  readonly id: number;
  /** Present when the call may have changed the session, whether or not it failed. */
  readonly session?: Session | undefined;
} & ({ readonly error: string } | { readonly reply: Calls[K]["reply"] });
