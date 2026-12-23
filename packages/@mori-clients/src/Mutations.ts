/**
 * Sends every mutation until the client knows whether the host accepted it.
 *
 * A host does the work of a request once per `Idempotency-Key` and answers a repeat
 * with the original reply. {@link make} wraps an HTTP client so that each request with
 * such a key has a deadline and goes out again with the same key while its outcome is
 * uncertain: no answer arrived, an answer broke off, or it was a 5xx other than 501. A request the
 * client gives up on, or the caller aborts, leaves its key behind. The next request
 * with the same method, address, precondition and body takes that key instead of its
 * own, so a person who tries again never repeats work the host already did. Any other
 * answer is definite and retires the key.
 *
 * @module
 */
import { Clock, Duration, Effect, Exit, Schedule } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest, UrlParams } from "effect/http";
import type { HttpClientResponse } from "effect/http";

const keyHeader = "idempotency-key";

/** How long one try waits for the whole answer before the request goes out again. */
const tryFor = Duration.seconds(20);

/** How long a mutation keeps trying altogether. */
const giveUpAfter = Duration.seconds(60);

/** The slowest upload the deadlines make room for, in bytes per second. */
const slowestUpload = 256 * 1024;

/** How long a request may spend sending its body, on top of the wait for its answer. */
const uploading = ({ body }: HttpClientRequest.HttpClientRequest) =>
  Duration.seconds(body._tag === "Uint8Array" ? body.body.length / slowestUpload : 0);

/**
 * How long an uncertain request keeps its key, in milliseconds from its first try.
 *
 * Hosts keep a receipt for 300 seconds, so the last request that takes the key can
 * still use its whole deadline.
 */
const retryWindow = 240_000;

/** The most requests whose keys are kept. The oldest goes first. */
const retained = 64;

/** The waits between tries: about 0.5, 1 and 2 seconds, each within ±20%. */
const backoff = Schedule.exponential("500 millis").pipe(Schedule.jittered);

/** A request the host may have accepted. */
interface Uncertain {
  readonly request: HttpClientRequest.HttpClientRequest;
  readonly key: string;
  readonly since: number;
}

/**
 * Whether a host that answered `status` may have done the work it was asked for.
 *
 * A 5xx leaves that open, except 501, which says the host does not offer the operation.
 */
export const mayHaveRun = (status: number): boolean => status >= 500 && status !== 501;

/** An answer that leaves the outcome open, kept to settle with when no try gets a better one. */
class ServerFailed {
  readonly _tag = "ServerFailed";
  readonly response: HttpClientResponse.HttpClientResponse;

  constructor(response: HttpClientResponse.HttpClientResponse) {
    this.response = response;
  }
}

const sameBody = (
  { body: a }: HttpClientRequest.HttpClientRequest,
  { body: b }: HttpClientRequest.HttpClientRequest,
) =>
  a._tag === "Uint8Array" && b._tag === "Uint8Array"
    ? a.body.length === b.body.length &&
      a.body.every((byte, index) => byte === b.body[index])
    : a._tag === "Empty" && b._tag === "Empty";

/** Whether two requests ask for the same work, whatever keys they carry. */
const same = (
  a: HttpClientRequest.HttpClientRequest,
  b: HttpClientRequest.HttpClientRequest,
) =>
  a.method === b.method &&
  a.url === b.url &&
  a.headers["if-match"] === b.headers["if-match"] &&
  UrlParams.Equivalence(a.urlParams, b.urlParams) &&
  sameBody(a, b);

const within = (
  duration: Duration.Input,
  request: HttpClientRequest.HttpClientRequest,
) =>
  Effect.timeoutOrElse({
    duration,
    orElse: () =>
      Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            description: "The host did not answer in time.",
          }),
        }),
      ),
  });

/** Wraps `http` so its keyed requests follow this module's policy. Reads pass through. */
export function make(http: HttpClient.HttpClient): HttpClient.HttpClient {
  let uncertain: ReadonlyArray<Uncertain> = [];

  const mutate = Effect.fnUntraced(function* (
    request: HttpClientRequest.HttpClientRequest,
    fresh: string,
  ) {
    const now = yield* Clock.currentTimeMillis;
    uncertain = uncertain.filter((entry) => now - entry.since < retryWindow);
    const entry = uncertain.find((candidate) => same(candidate.request, request)) ?? {
      request,
      key: fresh,
      since: now,
    };
    const upload = uploading(request);

    return yield* http
      .execute(HttpClientRequest.setHeader(request, keyHeader, entry.key))
      .pipe(
        // An answer counts once its body is here, since the caller reads its reply there.
        Effect.tap((response) => response.arrayBuffer),
        within(Duration.sum(tryFor, upload), request),
        Effect.flatMap((response) =>
          mayHaveRun(response.status)
            ? Effect.fail(new ServerFailed(response))
            : Effect.succeed(response),
        ),
        Effect.retry({
          schedule: backoff,
          times: 3,
        }),
        // Room for one more whole upload after a try that failed late.
        within(Duration.sum(giveUpAfter, Duration.times(upload, 2)), request),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            const others = uncertain.filter((other) => other !== entry);
            uncertain = Exit.isSuccess(exit)
              ? others
              : [...others, entry].slice(-retained);
          }),
        ),
        Effect.catchTag("ServerFailed", ({ response }) => Effect.succeed(response)),
      );
  });

  return HttpClient.transform(http, (sent, request) => {
    const key = request.headers[keyHeader];
    return key === undefined ? sent : mutate(request, key);
  });
}
