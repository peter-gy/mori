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
import { Problems } from "./Protocol.ts";

/** One mutation request. */
export interface Request {
  /** The operation id, such as `notebook.edit`. */
  readonly operation: string;
  /** The notebook the route names, or null for catalog operations. */
  readonly notebookId: string | null;
  /** The request's `Idempotency-Key`. */
  readonly key: string;
  /** Everything else that identifies the request, such as its path parameters and body. */
  readonly payload: unknown;
}

/**
 * Called when a retry is answered with work that later work undid.
 *
 * The reply says that the request landed, which stays true. A caller that asks for the
 * change anew, and only took an old key because its first answer was lost, learns here
 * that this reply made no change. Defaults to telling nobody.
 */
export const Superseded = Context.Reference<() => void>(
  "@mori/core/Idempotency/Superseded",
  { defaultValue: () => () => undefined },
);

/** How an accepted mutation keeps answering retries. */
export interface Hooks<A> {
  /**
   * Completes when the receipt may start its retention window.
   *
   * Lifecycle operations settle when their runtime is ready or has ended, and runs
   * settle when they complete. Without it, the receipt settles with the reply.
   */
  readonly settled?: ((reply: A) => Effect.Effect<void>) | undefined;
  /** Answers a retry, as a retried run answers with the run as it is now. */
  readonly current?: ((reply: A) => Effect.Effect<A>) | undefined;
  /**
   * Whether what the work changed is still as it left it, which a retry reports through
   * {@link Superseded}. Without it, the work counts as standing.
   */
  readonly stands?: ((reply: A) => Effect.Effect<boolean>) | undefined;
}

/** Why {@link check} refuses an operation. */
export type Refusal = Problems.UnsupportedOperationProblem | Problems.ForbiddenProblem;

/** The failures {@link Interface.execute} adds to the work's own. */
export type Rejection =
  | Refusal
  | Problems.InvalidRequestProblem
  | Problems.ConflictProblem;

/** Runs each mutation once per key. */
interface Interface {
  readonly execute: <A, E>(
    request: Request,
    work: Effect.Effect<A, E>,
    hooks?: Hooks<A>,
  ) => Effect.Effect<A, E | Rejection>;
}

/** What a host offers and what each notebook permits. */
export interface Options {
  /** The host's operations. */
  readonly operations: () => ReadonlyArray<string>;
  /** The notebook's operations, or undefined for a notebook the host does not have. */
  readonly permits: (notebookId: string) => ReadonlyArray<string> | undefined;
  /** How long a settled receipt answers retries. Defaults to 300 seconds. */
  readonly window?: Duration.Input | undefined;
}

interface Receipt {
  readonly fingerprint: string;
  readonly reply: Deferred.Deferred<unknown, unknown>;
  readonly current: ((reply: never) => Effect.Effect<unknown>) | undefined;
  readonly stands: ((reply: never) => Effect.Effect<boolean>) | undefined;
  expiresAt: number | null;
}

/** Interrupting and cancelling belong to hosts that run code at all. */
const capabilities = (operation: string): ReadonlyArray<string> =>
  operation === "runtime.interrupt" || operation === "runtime.cancel"
    ? ["runtime.run", "runtime.execute"]
    : [operation];

/** Serializes JSON with sorted keys, so equal payloads share a fingerprint. */
function canonical(value: unknown): string {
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
const fingerprint = (request: Omit<Request, "key">): string =>
  NodeCrypto.createHash("sha256")
    .update(canonical([request.operation, request.notebookId, request.payload]))
    .digest("hex");

/**
 * Checks a request's capabilities and key in protocol order without running it.
 *
 * Transports that decode the key after routing can call this first, so an
 * unsupported operation answers `501` before a malformed request answers `400`.
 */
export const check = Effect.fnUntraced(function* (
  options: Pick<Options, "operations" | "permits">,
  request: Pick<Request, "operation" | "notebookId">,
) {
  const needed = capabilities(request.operation);

  if (!needed.some((operation) => options.operations().includes(operation))) {
    return yield* new Problems.UnsupportedOperationProblem({
      detail: `This host does not offer ${request.operation}`,
    });
  }

  const permitted =
    request.notebookId === null ? undefined : options.permits(request.notebookId);

  if (permitted && !needed.some((operation) => permitted.includes(operation))) {
    return yield* new Problems.ForbiddenProblem({
      detail: `This document does not allow ${request.operation}`,
    });
  }
});

/** Makes the receipt store. Settling work runs in the current scope. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const scope = yield* Scope.Scope;
  const clock = yield* Clock.Clock;
  const window = Duration.toMillis(options.window ?? "300 seconds");
  const receipts = new Map<string, Receipt>();
  // Retention measures elapsed time, so wall-clock jumps neither expire nor extend it.
  const elapsed = () => Number(clock.monotonicTimeNanosUnsafe() / 1_000_000n);

  const sweep = () => {
    const now = elapsed();

    for (const [key, receipt] of receipts) {
      if (receipt.expiresAt !== null && now >= receipt.expiresAt) {
        receipts.delete(key);
      }
    }
  };

  const settle = (receipt: Receipt) => {
    receipt.expiresAt = elapsed() + window;
  };

  /**
   * Runs accepted work and settles its receipt.
   *
   * The worker lives in the store's scope, so it completes the shared reply, evicts
   * the key on failure, and starts the retention window whether or not the caller
   * that claimed the key is still waiting.
   */
  const worker = <A, E>(
    key: string,
    receipt: Receipt,
    reply: Deferred.Deferred<A, E>,
    work: Effect.Effect<A, E>,
    hooks: Hooks<A>,
  ) =>
    Effect.gen(function* () {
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
      } else {
        settle(receipt);
      }
    });

  const execute = <A, E>(
    request: Request,
    work: Effect.Effect<A, E>,
    hooks: Hooks<A> = {},
  ): Effect.Effect<A, E | Rejection> =>
    Effect.gen(function* () {
      yield* check(options, request);

      if (request.key === "") {
        return yield* new Problems.InvalidRequestProblem({
          detail: "Idempotency-Key is required",
        });
      }

      const print = fingerprint(request);

      // Claiming the key and forking its worker happen without interruption, so a
      // caller that disconnects in between can never strand a claimed key.
      const claimed = yield* Effect.uninterruptible(
        Effect.gen(function* () {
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
            const shared: Deferred.Deferred<A, E> = remembered.reply;

            // @ts-expect-error The same fingerprint guarantees the same reply type.
            const current: ((reply: A) => Effect.Effect<A>) | undefined =
              remembered.current;

            // SAFETY: as above.
            // @ts-expect-error The map erases the reply type.
            const stands: ((reply: A) => Effect.Effect<boolean>) | undefined =
              remembered.stands;

            return { reply: shared, current, stands };
          }

          const reply = Deferred.makeUnsafe<A, E>();

          const receipt: Receipt = {
            fingerprint: print,
            // @ts-expect-error The map erases the reply and error types.
            reply,
            current: hooks.current,
            stands: hooks.stands,
            expiresAt: null,
          };

          receipts.set(request.key, receipt);
          const running = yield* Effect.forkIn(
            worker(request.key, receipt, reply, work, hooks),
            scope,
          );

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
        }),
      );

      const reply = yield* Deferred.await(claimed.reply);

      if (claimed.stands !== undefined && !(yield* claimed.stands(reply))) {
        (yield* Superseded)();
      }

      return claimed.current ? yield* claimed.current(reply) : reply;
    });

  const receiptStore: Interface = { execute };

  return receiptStore;
});
