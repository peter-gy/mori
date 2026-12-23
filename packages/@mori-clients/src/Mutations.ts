/**
 * Sends every mutation until the client knows whether the host accepted it.
 *
 * A host does the work of a request once per `Idempotency-Key` and answers a repeat
 * with the original reply. {@link make} wraps an HTTP client so that each request with
 * such a key has a deadline and goes out again with the same key while its outcome is
 * uncertain: no answer arrived, an answer broke off, or it was a 5xx other than 501. Any
 * other answer is definite and retires the key.
 *
 * A request the client gives up on, or the caller aborts, can leave its key to the next
 * request with the same method, address, precondition and body. {@link Repeats} says when
 * such a request asks for the same work, so a person who tries an edit again never
 * repeats it, and one who interrupts another run interrupts it.
 *
 * @module
 */
import { Clock, Context, Duration, Effect, Exit, Schedule } from "effect";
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

/**
 * What an identical request asks for once the outcome of the first is uncertain.
 *
 * - `same`: the work the first one asked for, as when someone sends an edit again.
 * - `unseen`: that work until the notebook's stream shows a record of it, and more of it
 *   afterwards, as when someone runs a cell again after watching its run.
 * - `new`: more work, as an interrupt acts on whatever runs now.
 */
export type Repeat = "same" | "unseen" | "new";

/** The {@link Repeat} of the requests an effect sends. */
export const Repeats = Context.Reference<Repeat>("@mori/clients/Mutations/Repeats", {
  defaultValue: () => "same",
});

/** A request the host may have accepted. */
interface Uncertain {
  readonly request: HttpClientRequest.HttpClientRequest;
  readonly key: string;
  readonly since: number;
  readonly repeat: Repeat;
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

/** An HTTP client that follows this module's policy. */
export interface Mutations {
  /** Sends requests with a key until their outcome is known. Reads pass through. */
  readonly http: HttpClient.HttpClient;
  /** Notes that a stream showed a record of the request that carried `key`. */
  readonly saw: (key: string) => void;
}

/** Wraps `http` so its keyed requests follow this module's policy. */
export function make(http: HttpClient.HttpClient): Mutations {
  let uncertain: ReadonlyArray<Uncertain> = [];
  /** The requests still being sent, whose keys may outlive them. */
  const sending = new Set<Uncertain>();

  const mutate = Effect.fnUntraced(function* (
    request: HttpClientRequest.HttpClientRequest,
    fresh: string,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const repeat = yield* Repeats;
    uncertain = uncertain.filter((entry) => now - entry.since < retryWindow);
    const entry = uncertain.find((candidate) => same(candidate.request, request)) ?? {
      request,
      key: fresh,
      since: now,
      repeat,
    };
    const upload = uploading(request);
    if (repeat !== "new") {
      sending.add(entry);
    }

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
            const kept = sending.delete(entry) && !Exit.isSuccess(exit);
            uncertain = kept ? [...others, entry].slice(-retained) : others;
          }),
        ),
        Effect.catchTag("ServerFailed", ({ response }) => Effect.succeed(response)),
      );
  });

  return {
    http: HttpClient.transform(http, (sent, request) => {
      const key = request.headers[keyHeader];
      return key === undefined ? sent : mutate(request, key);
    }),
    saw: (key) => {
      const shown = (entry: Uncertain) =>
        entry.repeat === "unseen" && entry.key === key;
      uncertain = uncertain.filter((entry) => !shown(entry));
      for (const entry of sending) {
        if (shown(entry)) {
          sending.delete(entry);
        }
      }
    },
  };
}
