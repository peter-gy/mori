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
  readonly attachments: ReadonlyArray<EncodedAttachment>;
  readonly views: ReadonlyArray<View>;
  /** The committed contents of an in-memory database, in base64. */
  readonly image?: string | undefined;
}

interface View {
  readonly name: string;
  readonly sql: string;
}

/** What a session holds after a call changed it. */
export interface Session {
  /** What the call did to the database, and whether it left a transaction open. */
  readonly settled: Omit<Settled, "control">;
  /** Every temporary table and view, committed or not. */
  readonly temporary: ReadonlyArray<string>;
  /**
   * The committed state a fresh worker can restore, absent inside a transaction. It
   * carries an image when the call could have changed an in-memory database.
   */
  readonly committed?: Pick<Database, "views" | "image"> | undefined;
}

export interface Calls {
  open: { request: Database; reply: null };
  read: { request: { name: string }; reply: { chunks: Array<string>; at: string } };
  "selection-sources": { request: null; reply: ReadonlyArray<Definition> };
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
