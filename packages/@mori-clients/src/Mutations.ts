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
 * it landed, or when the host accepts a later request that ends or replaces what this
 * one did, as {@link Intents} says.
 *
 * A client that saw neither, as while its stream was down, hears it from the host: a mori
 * host marks the answer to a kept key whose change no longer stands, and the request goes
 * out once more with a key of its own.
 *
 * @module
 */
import { replay } from "@mori/protocol";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Option,
  Schedule,
  Schema,
} from "effect";
import { HttpClient, HttpClientError, HttpClientRequest, UrlParams } from "effect/http";
import type { HttpClientResponse } from "effect/http";
import * as Keys from "./internal/keys.ts";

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

/** How long a host remembers a request, in milliseconds from when its work settled. */
const remembered = 300_000;

/** The waits between tries: about 0.5, 1 and 2 seconds, each within ±20%. */
const backoff = Schedule.exponential("500 millis").pipe(Schedule.jittered);

/**
 * What each kind of request does, which decides what an identical one asks for later.
 *
 * - `work` happens once, whatever else the notebook does: a new notebook, a custom
 *   event, an answer to an input, a value for a binding.
 * - `change` is an edit, a save or a configuration, after which earlier changes and
 *   runs mean something else. `configuration` covers the settings of a marimo host.
 * - `run` is ended by an interrupt, and `start` by a stop or a restart.
 * - `rename` and `breakpoints` replace what the last one of their kind set.
 * - `cancel`, `interrupt` and `halt`, which is a stop or a restart, act on whatever is
 *   there, so each asks anew.
 */
export const intents = {
  work: { subject: null, ends: [], anew: false },
  change: { subject: "document", ends: ["document", "runs"], anew: false },
  configuration: {
    subject: "configuration",
    ends: ["configuration", "runs"],
    anew: false,
  },
  run: { subject: "runs", ends: [], anew: false },
  start: { subject: "runtime", ends: [], anew: false },
  rename: { subject: "name", ends: ["name"], anew: false },
  breakpoints: { subject: "breakpoints", ends: ["breakpoints"], anew: false },
  cancel: { subject: null, ends: [], anew: true },
  interrupt: { subject: null, ends: ["runs"], anew: true },
  halt: { subject: null, ends: ["runs", "runtime"], anew: true },
} as const satisfies Readonly<Record<string, Keys.Intent>>;

/** The kind of the requests an effect sends, one of {@link intents}. */
export const Intents = Context.Reference<keyof typeof intents>(
  "@mori/clients/Mutations/Intents",
  { defaultValue: () => "work" },
);

/**
 * Hears the key each request goes out under, before it leaves.
 *
 * An identical request in doubt gives its key to the next one, which then goes out under
 * a key its caller did not name.
 */
export const Sent = Context.Reference<(key: string) => void>(
  "@mori/clients/Mutations/Sent",
  { defaultValue: () => () => {} },
);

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

/** The host may have forgotten the request, so sending it again could repeat its work. */
class Forgotten {
  readonly _tag = "Forgotten";
}

/** Statuses that a proxy, or a host before it looks up the key, refuses a request with. */
const unheard = new Set([401, 403, 408, 425, 429]);

const decodeCode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String })),
);

/**
 * Whether an answer says nothing about an earlier try of its request.
 *
 * The host's own answers come after it looked for the key, so they settle every try. A
 * gateway answers 404 with `host-unavailable` while the host's process is gone.
 */
const evades = (response: HttpClientResponse.HttpClientResponse) =>
  response.status === 404
    ? Effect.map(
        Effect.orElseSucceed(response.text, () => ""),
        (body) => Option.getOrUndefined(decodeCode(body))?.code === "host-unavailable",
      )
    : Effect.succeed(unheard.has(response.status));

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

const unknown = (request: HttpClientRequest.HttpClientRequest, description: string) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ request, description }),
  });

/** Wraps `http` so its keyed requests follow this module's policy. */
export function make(http: HttpClient.HttpClient): Mutations {
  let keys: Keys.Keys<HttpClientRequest.HttpClientRequest> = { kept: [], sending: [] };

  const mutate = Effect.fnUntraced(function* (
    request: HttpClientRequest.HttpClientRequest,
    key: string,
  ): Effect.fn.Return<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  > {
    const since = yield* Clock.currentTimeMillis;
    const intent = intents[yield* Intents];
    const upload = uploading(request);
    // Room for one more whole upload after a try that failed late.
    const lasts = Duration.sum(giveUpAfter, Duration.times(upload, 2));
    // The last request that takes the key can still use its whole deadline.
    const until = since + remembered - Duration.toMillis(lasts);
    const claimed = Keys.claim(
      keys,
      { request, key, intent, notebook: notebookOf(request), since, until },
      same,
    );
    const { entry } = claimed;
    keys = claimed.keys;
    (yield* Sent)(entry.key);
    /** Whether an earlier try may have reached the host. */
    let doubtful = entry.key !== key;

    const attempt = Effect.gen(function* () {
      if ((yield* Clock.currentTimeMillis) - entry.since >= remembered) {
        return yield* Effect.fail(new Forgotten());
      }
      const response = yield* http
        .execute(HttpClientRequest.setHeader(request, keyHeader, entry.key))
        .pipe(
          // An answer counts once its body is here, since the caller reads its reply there.
          Effect.tap((answer) => answer.arrayBuffer),
          within(Duration.sum(tryFor, upload), request),
        );
      if (mayHaveRun(response.status)) {
        return yield* Effect.fail(new ServerFailed(response));
      }
      if (doubtful && (yield* evades(response))) {
        return yield* unknown(
          request,
          `An answer with status ${response.status} does not say what became of the request.`,
        );
      }
      return response;
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          doubtful = true;
        }),
      ),
    );

    const answer = yield* attempt.pipe(
      Effect.retry({
        schedule: backoff,
        times: 3,
        while: (error) => error._tag !== "Forgotten",
      }),
      within(lasts, request),
      Effect.onExit((exit) =>
        Effect.sync(() => {
          keys = Exit.isSuccess(exit)
            ? Keys.settle(keys, entry, exit.value.status < 300)
            : Keys.doubt(keys, entry);
        }),
      ),
      Effect.catchTags({
        ServerFailed: ({ response }) => Effect.succeed(response),
        Forgotten: () =>
          Effect.fail(unknown(request, "The host may have forgotten the request.")),
      }),
    );

    // The caller asks anew, and the host says that the kept key only brings back an
    // answer whose change is gone. The answer retired that key, so this asks once more.
    return entry.key !== key && answer.headers[replay.header] === replay.superseded
      ? yield* mutate(request, key)
      : answer;
  });

  return {
    http: HttpClient.transform(http, (sent, request) => {
      const key = request.headers[keyHeader];
      return key === undefined ? sent : mutate(request, key);
    }),
    saw: (key) => {
      keys = Keys.saw(keys, key);
    },
  };
}
