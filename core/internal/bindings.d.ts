/** Validation at the boundary between a backend's declared controls and clients.
 * @module
 */
import * as Bindings from "../../protocol/extensions/bindings.js";
import { Problems } from "../Protocol.js";
import { Effect, Schema } from "effect";
import type * as Protocol from "../Protocol.js";
/** Structural equality of JSON values, including object keys in either order. */
export declare const sameValue: import("effect/Equivalence").Equivalence<Schema.Json>;
/** Validates all declarations before publishing the first one. */
export declare function initial(runtimeId: Protocol.RuntimeId, declarations: ReadonlyArray<Bindings.Declaration>): Map<string, Bindings.Binding> | string;
/** Captures the binding version whose value the backend may now change. */
export declare function prepare(runtimeId: Protocol.RuntimeId, current: Bindings.Binding | undefined, id: string, commit: Bindings.Commit): Effect.Effect<never, Problems.InvalidRequestProblem, never> | Effect.Effect<never, Bindings.StaleBindingProblem, never> | Effect.Effect<never, Problems.NotFoundProblem, never> | Effect.Effect<{
    readonly value: Schema.Json;
    readonly revision: number;
    readonly id: string;
    readonly runtime_id: string & import("effect/Brand").Brand<"RuntimeId">;
    readonly control: {
        readonly kind: "number";
        readonly min: number;
        readonly max: number;
        readonly step: number;
        readonly continuous?: true;
    } | {
        readonly kind: "boolean";
    } | {
        readonly kind: "text";
    } | {
        readonly kind: "json";
    };
    readonly label?: string;
}, never, never>;
