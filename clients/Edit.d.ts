import type { Change as ProtocolChange } from "../protocol/Schemas.js";
import { Effect, Result, Schema } from "effect";
import * as Client from "./Client.js";
import * as Session from "./Session.js";
/**
 * The etags a caller observed of one notebook. An edit only replaces what its read
 * names.
 */
export declare const Read: Schema.Struct<{
    /** Each cell's etag by cell id. */
    readonly cells: Schema.$Record<Schema.String, Schema.String>;
    /** The document's order etag, or null before the order was read. */
    readonly order: Schema.NullOr<Schema.String>;
    /** The document's app config etag, or null before it was read. */
    readonly appConfig: Schema.NullOr<Schema.String>;
}>;
export type Read = typeof Read.Type;
/** A cell a change creates. A missing id gets a fresh one. */
export declare const NewCell: Schema.Struct<{
    readonly id: Schema.optionalKey<Schema.String>;
    readonly code: Schema.String;
    readonly name: Schema.optionalKey<Schema.String>;
    readonly config: Schema.optionalKey<Schema.Struct<{
        readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
        readonly disabled: Schema.optionalKey<Schema.Boolean>;
        readonly hide_code: Schema.optionalKey<Schema.Boolean>;
        readonly expand_output: Schema.optionalKey<Schema.Boolean>;
    }>>;
}>;
export type NewCell = typeof NewCell.Type;
/**
 * One intended change to a document, naming every cell by its exact id.
 *
 * A `replace_cell` keeps the code, name, and settings it leaves out, and its `config`
 * merges field by field over the current settings. A `create_cell` with `after` or
 * `before` is placed there by a `set_order` against the read order, and one without
 * either is appended. `set_parameter` rewrites one literal in the cell that declares
 * it.
 */
export declare const Change: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"create_cell">;
    readonly cell: Schema.Struct<{
        readonly id: Schema.optionalKey<Schema.String>;
        readonly code: Schema.String;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly config: Schema.optionalKey<Schema.Struct<{
            readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
            readonly disabled: Schema.optionalKey<Schema.Boolean>;
            readonly hide_code: Schema.optionalKey<Schema.Boolean>;
            readonly expand_output: Schema.optionalKey<Schema.Boolean>;
        }>>;
    }>;
    readonly after: Schema.optionalKey<Schema.String>;
    readonly before: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"replace_cell">;
    readonly cell: Schema.Struct<{
        readonly id: Schema.String;
        readonly code: Schema.optionalKey<Schema.String>;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly config: Schema.optionalKey<Schema.Struct<{
            readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
            readonly disabled: Schema.optionalKey<Schema.Boolean>;
            readonly hide_code: Schema.optionalKey<Schema.Boolean>;
            readonly expand_output: Schema.optionalKey<Schema.Boolean>;
        }>>;
    }>;
    readonly base_etag: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"set_parameter">;
    readonly name: Schema.String;
    readonly value: Schema.Union<readonly [Schema.Finite, Schema.Boolean, Schema.String]>;
    readonly cell: Schema.String;
    readonly base_etag: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"delete_cell">;
    readonly id: Schema.String;
    readonly base_etag: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"set_order">;
    readonly order: Schema.$Array<Schema.String>;
    readonly base_etag: Schema.optionalKey<Schema.String>;
}>]>;
export type Change = typeof Change.Type;
/** A planned edit request, as `notebook.edit` takes it. */
export interface Request {
    readonly changes: ReadonlyArray<ProtocolChange>;
}
/** Why {@link plan} refused a change before any request reached the host. */
export declare const Reason: Schema.Literals<readonly ["unknown-cell", "unread", "withheld-code", "unknown-parameter", "parameter-mismatch", "conflicting-changes"]>;
export type Reason = typeof Reason.Type;
declare const InvalidEditError_base: Schema.Class<InvalidEditError, Schema.TaggedStruct<"@mori/clients/InvalidEditError", {
    readonly reason: Schema.Literals<readonly ["unknown-cell", "unread", "withheld-code", "unknown-parameter", "parameter-mismatch", "conflicting-changes"]>;
    /** The cell id or parameter name the reason concerns, or null for the order. */
    readonly subject: Schema.NullOr<Schema.String>;
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/** A change could not be planned against the state and read the caller holds. */
export declare class InvalidEditError extends InvalidEditError_base {
}
/** The state a plan reads: cells, the document order, and syntax. */
export type Observed = Pick<Session.NotebookState, "cells" | "document" | "syntax">;
/** Every etag `state` holds, as a caller that saw all of it reads it. */
export declare function read(state: Pick<Session.NotebookState, "cells" | "document">): Read;
/** A fresh cell id, for a cell a client creates and may select before the host answers. */
export declare const cellId: () => string;
/**
 * Plans `changes` against `state` with the preconditions `read` names.
 *
 * Every change names cells by their exact ids, so a change to a cell `state` no longer
 * holds fails with reason `unknown-cell` rather than reaching another cell. A
 * `set_order` passes its ids through as given, so the host answers an order that a
 * peer changed with `412`. So does a replacement that leaves something out while `state`
 * holds another revision of the cell than the one the caller read. A change's own `base_etag` wins over `read`, and a cell or
 * order that neither names fails with reason `unread`. A cell with withheld source can
 * be deleted or moved, and replaced only with new code. Without an id, a created cell
 * gets one from {@link cellId}, so a caller that retries a request resends the planned
 * request rather than planning again. A caller that chose the id can plan it again: the
 * host's client takes a cell that is there already, with the same content, as created.
 */
export declare function plan(state: Observed, observed: Read, changes: ReadonlyArray<Change>): Result.Result<Request, InvalidEditError>;
/**
 * Makes `changes` to the document that `session` shows, and answers once it shows the
 * result.
 *
 * It is {@link plan} with everything that `state` holds as read, so the host refuses the
 * whole edit when somebody else changed a cell it replaces. `state` defaults to what the
 * session shows now. Pass the state a decision was made from when that was earlier.
 *
 * The host may take as long as it likes to answer. Interrupt it to stop waiting, as
 * `Effect.timeout` does, and the edit may still be made.
 */
export declare const apply: (session: Session.NotebookSession, changes: readonly ({
    readonly kind: "create_cell";
    readonly cell: {
        readonly code: string;
        readonly name?: string;
        readonly id?: string;
        readonly config?: {
            readonly column?: number | null;
            readonly disabled?: boolean;
            readonly hide_code?: boolean;
            readonly expand_output?: boolean;
        };
    };
    readonly after?: string;
    readonly before?: string;
} | {
    readonly kind: "replace_cell";
    readonly cell: {
        readonly id: string;
        readonly name?: string;
        readonly code?: string;
        readonly config?: {
            readonly column?: number | null;
            readonly disabled?: boolean;
            readonly hide_code?: boolean;
            readonly expand_output?: boolean;
        };
    };
    readonly base_etag?: string;
} | {
    readonly value: string | number | boolean;
    readonly name: string;
    readonly kind: "set_parameter";
    readonly cell: string;
    readonly base_etag?: string;
} | {
    readonly id: string;
    readonly kind: "delete_cell";
    readonly base_etag?: string;
} | {
    readonly kind: "set_order";
    readonly order: readonly string[];
    readonly base_etag?: string;
})[], state?: Session.NotebookState | undefined) => Effect.Effect<{
    readonly document: {
        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
        readonly order: readonly (string & import("effect/Brand").Brand<"CellId">)[];
        readonly app_config: {
            readonly [x: string]: Schema.Json;
        };
        readonly etag: string & import("effect/Brand").Brand<"Etag">;
        readonly saved_etag: (string & import("effect/Brand").Brand<"Etag">) | null;
        readonly order_etag: string & import("effect/Brand").Brand<"Etag">;
        readonly app_config_etag: string & import("effect/Brand").Brand<"Etag">;
        readonly version: number;
    };
    readonly cells: {
        readonly [x: string]: {
            readonly etag: string & import("effect/Brand").Brand<"Etag">;
            readonly code_fingerprint: string & import("effect/Brand").Brand<"CodeFingerprint">;
            readonly version: number;
        } | null;
    };
}, Client.RequestRefused | Client.RequestUnanswered | Session.SessionFailed | InvalidEditError, never>;
export {};
