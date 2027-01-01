/**
 * Retry receipts for mutations, keyed by `Idempotency-Key`.
 *
 * {@link Interface.execute} checks a request the way the protocol orders its answers:
 * `501` when the host does not offer the operation, `403` when the notebook does not
 * permit it, `400` for an empty key, and `409` when the key was used for a different
 * request. It then runs the work once per key and answers retries with the original
 * reply. Failures never reserve a key, and a request the closing store interrupts, or that
 * arrives once it closed, answers interrupted. A receipt starts its retention window once its
 * work has settled, which for a run is when the run completes.
 *
 * @example
 * ```ts
 * const reply = yield* receipts.execute(
 *   { operation: "notebook.edit", notebookId, key, payload: body },
 *   notebook.edit(body.changes, key),
 * );
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import { Clock, Context, Deferred, Duration, Effect, Exit, Scope } from "effect";
import { Problems } from "./Protocol.js";
/**
 * Called when a retry is answered with work that later work undid.
 *
 * The reply says that the request landed, which stays true. A caller that asks for the
 * change anew, and only took an old key because its first answer was lost, learns here
 * that this reply made no change. Defaults to telling nobody.
 */
export const Superseded = Context.Reference("@mori/core/Idempotency/Superseded", { defaultValue: () => () => undefined });
/** Interrupting and cancelling belong to hosts that run code at all. */
const capabilities = (operation) => operation === "runtime.interrupt" || operation === "runtime.cancel"
    ? ["runtime.run", "runtime.execute"]
    : [operation];
/** Serializes JSON with sorted keys, so equal payloads share a fingerprint. */
function canonical(value) {
    if (Array.isArray(value)) {
        return `[${value.map(canonical).join(",")}]`;
    }
    if (value !== null && typeof value === "object") {
        return `{${Object.entries(value)
            .filter(([, child]) => child !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
            .join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}
/** The fingerprint of a request: SHA-256 over its operation, notebook, and payload. */
const fingerprint = (request) => NodeCrypto.createHash("sha256")
    .update(canonical([request.operation, request.notebookId, request.payload]))
    .digest("hex");
/**
 * Checks a request's capabilities and key in protocol order without running it.
 *
 * Transports that decode the key after routing can call this first, so an
 * unsupported operation answers `501` before a malformed request answers `400`.
 */
export const check = Effect.fnUntraced(function* (options, request) {
    const needed = capabilities(request.operation);
    if (!needed.some((operation) => options.operations().includes(operation))) {
        return yield* new Problems.UnsupportedOperationProblem({
            detail: `This host does not offer ${request.operation}`,
        });
    }
    const permitted = request.notebookId === null ? undefined : options.permits(request.notebookId);
    if (permitted && !needed.some((operation) => permitted.includes(operation))) {
        return yield* new Problems.ForbiddenProblem({
            detail: `This document does not allow ${request.operation}`,
        });
    }
});
/** Makes the receipt store. Settling work runs in the current scope. */
export const make = Effect.fnUntraced(function* (options) {
    const scope = yield* Scope.Scope;
    const clock = yield* Clock.Clock;
    const window = Duration.toMillis(options.window ?? "300 seconds");
    const receipts = new Map();
    // Retention measures elapsed time, so wall-clock jumps neither expire nor extend it.
    const elapsed = () => Number(clock.monotonicTimeNanosUnsafe() / 1000000n);
    const sweep = () => {
        const now = elapsed();
        for (const [key, receipt] of receipts) {
            if (receipt.expiresAt !== null && now >= receipt.expiresAt) {
                receipts.delete(key);
            }
        }
    };
    const settle = (receipt) => {
        receipt.expiresAt = elapsed() + window;
    };
    /**
     * Runs accepted work and settles its receipt.
     *
     * The worker lives in the store's scope, so it completes the shared reply, evicts
     * the key on failure, and starts the retention window whether or not the caller
     * that claimed the key is still waiting.
     */
    const worker = (key, receipt, reply, work, hooks) => Effect.gen(function* () {
        const exit = yield* Effect.exit(work);
        if (Exit.isFailure(exit)) {
            if (receipts.get(key) === receipt) {
                receipts.delete(key);
            }
            Deferred.doneUnsafe(reply, exit);
            return;
        }
        Deferred.doneUnsafe(reply, exit);
        if (hooks.settled) {
            yield* hooks
                .settled(exit.value)
                .pipe(Effect.ensuring(Effect.sync(() => settle(receipt))));
        }
        else {
            settle(receipt);
        }
    });
    const execute = (request, work, hooks = {}) => Effect.gen(function* () {
        yield* check(options, request);
        if (request.key === "") {
            return yield* new Problems.InvalidRequestProblem({
                detail: "Idempotency-Key is required",
            });
        }
        const print = fingerprint(request);
        // Claiming the key and forking its worker happen without interruption, so a
        // caller that disconnects in between can never strand a claimed key.
        const claimed = yield* Effect.uninterruptible(Effect.gen(function* () {
            sweep();
            const remembered = receipts.get(request.key);
            if (remembered !== undefined) {
                if (remembered.fingerprint !== print) {
                    return yield* new Problems.ConflictProblem({
                        detail: `Idempotency-Key ${request.key} was used for another request`,
                    });
                }
                // SAFETY: a receipt is stored under its fingerprint, which covers the
                // operation, so every request that reaches it shares the reply and error types.
                // @ts-expect-error The map erases the reply and error types.
                const shared = remembered.reply;
                // @ts-expect-error The same fingerprint guarantees the same reply type.
                const current = remembered.current;
                // SAFETY: as above.
                // @ts-expect-error The map erases the reply type.
                const stands = remembered.stands;
                return { reply: shared, current, stands };
            }
            const reply = Deferred.makeUnsafe();
            const receipt = {
                fingerprint: print,
                // @ts-expect-error The map erases the reply and error types.
                reply,
                current: hooks.current,
                stands: hooks.stands,
                expiresAt: null,
            };
            receipts.set(request.key, receipt);
            const running = yield* Effect.forkIn(worker(request.key, receipt, reply, work, hooks), scope);
            // A store that closes interrupts its workers, one that never took its first
            // step among them, and the callers waiting on them still get an answer.
            running.addObserver((exit) => {
                if (Exit.isSuccess(exit)) {
                    return;
                }
                if (receipts.get(request.key) === receipt) {
                    receipts.delete(request.key);
                }
                Deferred.doneUnsafe(reply, Exit.interrupt());
            });
            return { reply, current: undefined, stands: undefined };
        }));
        const reply = yield* Deferred.await(claimed.reply);
        if (claimed.stands !== undefined && !(yield* claimed.stands(reply))) {
            (yield* Superseded)();
        }
        return claimed.current ? yield* claimed.current(reply) : reply;
    });
    const receiptStore = { execute };
    return receiptStore;
});
