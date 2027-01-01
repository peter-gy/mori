/** Validation at the boundary between a backend's declared controls and clients.
 * @module
 */
import * as Bindings from "../../protocol/extensions/bindings.js";
import { Problems } from "../Protocol.js";
import { Effect, Schema } from "effect";
/** Structural equality of JSON values, including object keys in either order. */
export const sameValue = Schema.toEquivalence(Schema.Json);
const validBinding = Schema.is(Bindings.Binding);
/** Validates all declarations before publishing the first one. */
export function initial(runtimeId, declarations) {
    const bindings = new Map();
    for (const declaration of declarations) {
        const binding = { ...declaration, runtime_id: runtimeId, revision: 0 };
        if (!validBinding(binding)) {
            return "Invalid runtime binding declaration";
        }
        if (bindings.has(binding.id)) {
            return `Runtime binding ${binding.id} is declared twice`;
        }
        bindings.set(binding.id, structuredClone(binding));
    }
    return bindings;
}
/** Captures the binding version whose value the backend may now change. */
export function prepare(runtimeId, current, id, commit) {
    if (runtimeId !== commit.runtime_id ||
        (current && current.revision !== commit.revision)) {
        return Effect.fail(new Bindings.StaleBindingProblem({ binding: current ?? null }));
    }
    if (!current) {
        return Effect.fail(new Problems.NotFoundProblem({ detail: `No runtime binding ${id}` }));
    }
    if (!Bindings.accepts(current.control, commit.value)) {
        return Effect.fail(new Problems.InvalidRequestProblem({
            detail: `Value is outside the declared domain of ${id}`,
        }));
    }
    return Effect.succeed(current);
}
