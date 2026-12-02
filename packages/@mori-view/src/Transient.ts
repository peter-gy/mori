/**
 * Sends a read again when it fails in a way the next try can fix.
 *
 * While a host restarts, the gateway in front of it can answer one request with no
 * response, with 502, 503 or 504, or with a 500 of its own when it can't check the
 * host's process in time. {@link retry} sends the read again on those answers, four
 * tries over about five seconds with jittered exponential backoff, and settles with
 * the last answer. A 4xx answer, or a 500 problem from the host itself, settles at
 * once.
 *
 * The queries in this package wrap their reads with it, so every view gets the same
 * policy. Wrap only reads that change nothing on the host, such as a catalog read.
 * The request is sent again as it is, so an edit, a save or a run must never use it.
 *
 * @module
 */
import type { Result } from "@mori/clients/Client";
import { Effect, Schedule } from "effect";
import { HttpClientError } from "effect/http";

/**
 * How one try failed: it answered a status inside its result, kept to settle with, or
 * the request rejected with `cause`.
 */
type Failure<A, P> =
  | { readonly _tag: "Answered"; readonly result: Result<A, P> }
  | { readonly _tag: "Rejected"; readonly cause: unknown };

const statuses = new Set([502, 503, 504]);

const problemType = "application/problem+json";

/**
 * Whether a failed request may succeed when sent again: it got no response, the
 * gateway or a host answered 502, 503 or 504, or the gateway answered 500 itself.
 *
 * A host answers its own failures as `application/problem+json`, so a 500 in any
 * other type is the gateway's.
 */
function isTransient(failure: Failure<unknown, unknown>): boolean {
  if (failure._tag === "Answered") {
    return true;
  }
  const { cause } = failure;
  if (!HttpClientError.isHttpClientError(cause)) {
    return false;
  }
  const response = cause.response;
  if (response === undefined) {
    return cause.reason._tag === "TransportError";
  }
  if (statuses.has(response.status)) {
    return true;
  }
  return (
    response.status === 500 &&
    !(response.headers["content-type"] ?? "").toLowerCase().startsWith(problemType)
  );
}

/** The waits between tries: about 0.6, 1.2 and 2.4 seconds, each within ±20%. */
const schedule = Schedule.exponential("600 millis", 2).pipe(Schedule.jittered);

/**
 * Sends an idempotent read until it answers something other than a transient
 * failure, at most four times. Settles with the last try's result, or fails with
 * what its request rejected with.
 */
export const retry = <A, P extends { readonly status: number }>(
  request: (signal: AbortSignal) => Promise<Result<A, P>>,
): Effect.Effect<Result<A, P>, unknown> =>
  Effect.tryPromise({
    try: request,
    catch: (cause): Failure<A, P> => ({ _tag: "Rejected", cause }),
  }).pipe(
    Effect.flatMap((result) =>
      !result.ok && statuses.has(result.status)
        ? Effect.fail<Failure<A, P>>({ _tag: "Answered", result })
        : Effect.succeed(result),
    ),
    Effect.retry({ schedule, times: 3, while: isTransient }),
    Effect.catch((error) =>
      error._tag === "Answered"
        ? Effect.succeed(error.result)
        : Effect.fail(error.cause),
    ),
  );
