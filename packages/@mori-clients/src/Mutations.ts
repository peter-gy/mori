/**
 * Sends every mutation until the client knows whether the host accepted it.
 *
 * A host does the work of a request once per `Idempotency-Key` and answers a repeat
 * with the original reply. {@link make} wraps an HTTP client so that each request with
 * such a key has a deadline and goes out again with the same key while its outcome is
 * uncertain: no answer arrived, an answer broke off, or it was a 5xx other than 501. Any
 * other answer is definite and retires the key.
 *
 * A request the client gives up on, or the caller aborts, leaves its key to the next
 * request with the same method, address, precondition and body, so trying again never
 * repeats work. That holds only while nothing shows that the notebook moved on. An etag
 * names content, so once a change was made and taken back, the request that makes it
 * again is the first one to the byte, and its old key would bring an old answer and no
 * change. The key retires when a stream shows a record of the request, which says that
 * it landed, or when the host accepts a later change of the same notebook. A client that
 * saw neither, as while its stream was down, hears it from the host: a mori host marks the
 * answer to a kept key whose change no longer stands, and the request goes out once more
 * with a key of its own.
 *
 * @module
 */
import { replay } from "@mori/protocol";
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
 * What a request does, which decides what an identical one asks for after it.
 *
 * - `work`: something the host does once, such as a run or a new notebook.
 * - `change`: work that moves the notebook on: an edit, a save or a configuration. Once
 *   the host accepts one, requests of that notebook from before it leave no key behind.
 * - `act`: something done to whatever runs now, such as an interrupt. Each asks anew.
 */
export type Intent = "work" | "change" | "act";

/** The {@link Intent} of the requests an effect sends. */
export const Intents = Context.Reference<Intent>("@mori/clients/Mutations/Intents", {
  defaultValue: () => "work",
});

/** A request the host may have accepted. */
interface Uncertain {
  readonly request: HttpClientRequest.HttpClientRequest;
  readonly key: string;
  readonly since: number;
}

/** The notebook a request's address names, or null for a request of the whole host. */
const notebookOf = ({ url }: HttpClientRequest.HttpClientRequest) =>
  /\/notebooks\/([^/]+)/.exec(url)?.[1] ?? null;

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

  /** Lets the keys of the requests `moved` accepts go, now or once they settle. */
  const retire = (moved: (entry: Uncertain) => boolean) => {
    uncertain = uncertain.filter((entry) => !moved(entry));
    for (const entry of sending) {
      if (moved(entry)) {
        sending.delete(entry);
      }
    }
  };

  const mutate = Effect.fnUntraced(function* (
    request: HttpClientRequest.HttpClientRequest,
    fresh: string,
  ): Effect.fn.Return<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  > {
    const now = yield* Clock.currentTimeMillis;
    const intent = yield* Intents;
    uncertain = uncertain.filter((entry) => now - entry.since < retryWindow);
    const kept = uncertain.find((candidate) => same(candidate.request, request));
    const entry = kept ?? { request, key: fresh, since: now };
    const upload = uploading(request);
    if (intent !== "act") {
      sending.add(entry);
    }

    const answer = yield* http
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
            const open = sending.delete(entry) && !Exit.isSuccess(exit);
            const others = uncertain.filter((other) => other !== entry);
            uncertain = open ? [...others, entry].slice(-retained) : others;
            if (
              intent === "change" &&
              Exit.isSuccess(exit) &&
              exit.value.status < 300
            ) {
              const notebook = notebookOf(request);
              retire((other) => notebookOf(other.request) === notebook);
            }
          }),
        ),
        Effect.catchTag("ServerFailed", ({ response }) => Effect.succeed(response)),
      );

    // The caller asks anew, and the host says that the kept key only brings back an
    // answer whose change is gone. The answer retired that key, so this asks once more.
    return kept !== undefined && answer.headers[replay.header] === replay.superseded
      ? yield* mutate(request, fresh)
      : answer;
  });

  return {
    http: HttpClient.transform(http, (sent, request) => {
      const key = request.headers[keyHeader];
      return key === undefined ? sent : mutate(request, key);
    }),
    saw: (key) => retire((entry) => entry.key === key),
  };
}
