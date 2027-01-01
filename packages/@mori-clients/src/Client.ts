/** Follows mori event streams and calls notebook operations through the Effect contract.
 * @module
 */
import * as Output from "@mori/protocol/Output";
import * as Relations from "@mori/protocol/Relations";
import { clientEventNames, clientEvents, UnknownProblem } from "@mori/protocol";
import { Commit, StaleBindingProblem } from "@mori/protocol/Bindings";
import { Solve } from "@mori/protocol/Results";
import { Try } from "@mori/protocol/Trials";
import { Configure } from "@mori/protocol/Config";
import * as Contract from "@mori/protocol/Client";
import { Schemas } from "@mori/protocol/Schemas";
import * as Sql from "@mori/protocol/Sql";
import {
  Clock,
  Effect,
  Option,
  Result as EffectResult,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { Sse } from "effect/encoding";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import * as Events from "./Events.ts";
import * as Already from "./internal/already.ts";
import * as Records from "./internal/records.ts";
import { Owned } from "./internal/owned.ts";
import * as Shown from "./internal/shown.ts";
import * as Mutations from "./Mutations.ts";

/** An event name from a newer host or extension, kept intact for forward compatibility. */
export interface UnknownEvent {
  readonly event: "unknown";
  readonly name: string;
  readonly id?: string | undefined;
  readonly data: Schema.Json;
}

export type CatalogStreamEvent =
  | typeof clientEvents.CatalogStreamEvent.Type
  | UnknownEvent;
export type NotebookStreamEvent = Events.NotebookStreamEvent | UnknownEvent;
export type Problem = typeof Schemas.Problem.Type | UnknownProblem;
export type ApiClient = Effect.Success<ReturnType<typeof Contract.make>>;
export type SetConfigurationPayload = Parameters<
  ApiClient["marimo.configuration"]["setConfiguration"]
>[0]["payload"];
export type Result<A, P = Problem> =
  | {
      readonly ok: true;
      readonly data: A;
      readonly status: number;
      /**
       * The `Idempotency-Key` the host took the request under, which the events it caused
       * carry as `request_id`. Null for a read.
       */
      readonly requestId: string | null;
    }
  | { readonly ok: false; readonly problem: P; readonly status: number };

export interface ClientOptions {
  readonly fetch?: typeof fetch | undefined;
  readonly token?: string | undefined;
  /** Prefix for generated `Idempotency-Key` values, enabling O(1) echo attribution. */
  readonly sessionId?: string | undefined;
  /** Times deadlines, retries and reconnects. Defaults to the system clock. */
  readonly clock?: Clock.Clock | undefined;
}
interface Mutation {
  readonly signal?: AbortSignal | undefined;
  /**
   * The `Idempotency-Key` to send the request under. A caller that outlives this client,
   * such as a page that reloads, keeps it with the request to send both again, which the
   * host answers as it did the first time. Edits, runs, saves, configurations and binding
   * commits take one. Defaults to a key of the client's own.
   */
  readonly key?: string | undefined;
  /**
   * Hears which key the request really goes out under, before it leaves. An identical
   * request that got no answer gives its key to this one, and a request that comes again
   * after this client is gone needs that key.
   */
  readonly onKey?: ((key: string) => void) | undefined;
  /**
   * The marimo session a run belongs to, sent as `Marimo-Session-Id`. The reference
   * host reads it to decide whether the run may prompt for input.
   */
  readonly runtimeSession?: string | undefined;
}
interface Follow {
  readonly kinds?: ReadonlyArray<string> | undefined;
  readonly runId?: string | undefined;
  /**
   * Resumes after this event id instead of opening with a snapshot. The host replays
   * what followed it, or sends `reset` and a fresh snapshot when it no longer can.
   */
  readonly cursor?: string | undefined;
  readonly onStatus?:
    | ((status: "connecting" | "connected" | "closed") => void)
    | undefined;
  /** Called before each request for a connection. */
  readonly onRequest?: (() => void) | undefined;
  /** Called with each refusal, after which the stream may connect again or end. */
  readonly onRefused?: ((refusal: StreamRefused) => void) | undefined;
}

/** The key a caller gives a request. */
type Named = Pick<Mutation, "key" | "onKey">;

/** The caller's key, for the first request only: what is left of one is another request. */
const firstOf = ({ key, onKey }: Mutation) => {
  let first: Named = { key, onKey };
  return () => {
    const taken = first;
    first = {};
    return taken;
  };
};

/** The host answered a request with a problem and did not do what it asked for. */
export class RequestRefused extends Schema.TaggedError<RequestRefused>()(
  "@mori/clients/RequestRefused",
  {
    status: Schema.Number,
    problem: Schema.Union([Schemas.Problem, UnknownProblem]),
    /** The problem's detail, or its title without one. */
    message: Schema.String,
  },
) {}

/** A request got no answer, so the host may or may not have done what it asked for. */
export class RequestUnanswered extends Schema.TaggedError<RequestUnanswered>()(
  "@mori/clients/RequestUnanswered",
  { message: Schema.String, cause: Schema.Defect() },
) {}

/**
 * Sends a request as an effect that succeeds with the data of its answer.
 *
 * Interrupting it aborts the `signal` it gives to `send`.
 *
 * @example
 * ```ts
 * const notebook = client.notebook("n1");
 * const { id } = yield* Client.answer((signal) =>
 *   notebook.run({ cells: [{ id: "growth" }], signal }),
 * );
 * ```
 */
export const answer = <A>(
  send: (signal: AbortSignal) => Promise<Result<A>>,
): Effect.Effect<A, RequestRefused | RequestUnanswered> =>
  Effect.tryPromise({
    try: send,
    catch: (cause) =>
      new RequestUnanswered({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  }).pipe(
    Effect.flatMap((reply) =>
      reply.ok
        ? Effect.succeed(reply.data)
        : Effect.fail(
            new RequestRefused({
              status: reply.status,
              problem: reply.problem,
              message: reply.problem.detail ?? reply.problem.title,
            }),
          ),
    ),
  );

const decodeJsonResult = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Json));
const catalog = clientEventNames("catalog");
const notebook = clientEventNames("notebook");

const decodeUnknownData = (raw: string): Schema.Json => {
  const decoded = decodeJsonResult(raw);
  return EffectResult.isSuccess(decoded) ? decoded.success : raw;
};

/** A host refused a stream request or answered it with another media type. */
export class StreamRefused extends Schema.TaggedError<StreamRefused>()(
  "@mori/clients/StreamRefused",
  {
    status: Schema.Number,
    /**
     * The problem type a host gives, such as `urn:marimo:problem:not-found`, or the code
     * a gateway gives, such as `session-required`. Null when the answer names none.
     */
    reason: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

/** What the body of a refusal says about its reason. */
const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.optional(Schema.String),
      code: Schema.optional(Schema.String),
    }),
  ),
);

/**
 * The host sent an event this version knows by name but cannot read, or one that has
 * more than 64 Mi characters.
 *
 * It ends the stream, since reconnecting would bring the same event again and skipping
 * it would leave the records behind it wrong.
 */
export class EventUnreadable extends Schema.TaggedError<EventUnreadable>()(
  "@mori/clients/EventUnreadable",
  {
    /** The event's name, such as `run`, or null for an event that is too large to read. */
    event: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

/** The host removed the notebook and ended its stream. */
export class NotebookRemoved extends Schema.TaggedError<NotebookRemoved>()(
  "@mori/clients/NotebookRemoved",
  { message: Schema.String },
) {}

/** The connection failed or the host closed it, which a reconnect may mend. */
class Dropped extends Schema.TaggedError<Dropped>()("@mori/clients/Dropped", {}) {}

type StreamEnd =
  | StreamRefused
  | EventUnreadable
  | NotebookRemoved
  | Dropped
  | Sse.Retry;

/** Statuses a proxy answers while the host behind it is down, or a host while it starts. */
const outage = new Set([502, 503, 504]);

/**
 * Whether the host is out of reach, however long that takes. A gateway answers 404 with
 * `host-unavailable` once a host's process has stopped, and 401 with `session-required`
 * once it started again itself, until the `fetch` of this client sends a new session.
 */
const unreached = ({ status, reason }: StreamRefused) =>
  outage.has(status) ||
  (status === 404 && reason === "host-unavailable") ||
  (status === 401 && reason === "session-required");

/** Statuses of a host that answers, but fails or is overloaded. */
const failing = new Set([408, 429, 500]);

/** How many times in a row a stream connects again after a {@link failing} status. */
const patience = 3;

/** How long a connection lasts before a new one starts over at the shortest wait. */
const steady = 10_000;

/**
 * How long a host may stay silent before the stream connects again, in milliseconds. A
 * host writes a ping when it has had nothing to say for 15 seconds.
 */
const silence = 45_000;

/**
 * How many characters one event may have. An event carries a whole output, whose image is
 * a third larger there than its file.
 */
const largest = 64 * 1024 * 1024;

/**
 * How long a host may take to begin its answer to a request for a notebook's stream, in
 * milliseconds, when it answered the last one. A host answers at once, so a longer wait
 * means that the request or its answer got lost, as on a phone that changes networks.
 *
 * A busy host can need longer, as marimo does while kernels start on a slow machine, so
 * each request in a row that gets no answer waits twice as long as the one before, up to
 * {@link silence}. A catalog's stream waits that long from the start, because marimo
 * indexes the whole project before it answers.
 */
const promptness = 10_000;

/** Doubles the wait from 250 milliseconds up to 5 seconds, or waits as the host asks. */
const backoff = Schedule.min([
  Schedule.exponential("250 millis"),
  Schedule.spaced("5 seconds"),
]).pipe(
  Schedule.jittered,
  Schedule.setInputType<StreamEnd>(),
  Schedule.modifyDelay(({ duration, input }) =>
    Effect.succeed(Sse.Retry.is(input) ? input.duration : duration),
  ),
);

/** The web response behind `response`, whose body the caller reads. */
const web = (response: HttpClientResponse.HttpClientResponse) =>
  response.status >= 400
    ? // The contract's client reads a refusal to see its problem type, and keeps the text.
      response.text.pipe(
        Effect.orElseSucceed(() => ""),
        Effect.map(
          (text) =>
            new Response(text, { status: response.status, headers: response.headers }),
        ),
      )
    : Option.match(HttpClientResponse.toWeb(response), {
        onSome: Effect.succeed,
        onNone: () =>
          Effect.fail(
            new UnknownProblem({
              type: "urn:mori:client:response-unavailable",
              title: "The response body is unavailable",
              status: response.status,
              extensions: {},
            }),
          ),
      });

/** The request that caused an event, when one did. */
const decodeCause = Schema.decodeUnknownOption(
  Schema.Struct({ request_id: Schema.String }),
);

/** The data of an event whose schema then decodes it. */
const parseData = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));

function follow<A, E>(
  request: (
    cursor: string | undefined,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, E>,
  decode: (input: unknown) => EffectResult.Result<A, Schema.SchemaError>,
  known: ReadonlySet<string>,
  options: Follow,
  clock: Clock.Clock,
  /** Called with each event before the subscriber, and the key of the request behind it. */
  seen: (event: A | UnknownEvent, key: string | undefined) => void,
  /** The notebook the stream is about, whose removal ends it. */
  notebookId?: string,
) {
  const controller = new AbortController();
  let position = Records.from(options.cursor);
  let removed = false;
  let failures = 0;
  /** How many requests in a row got no answer in time. */
  let unanswered = 0;

  const receive = (
    frame: Sse.Event,
    onEvent: (event: A | UnknownEvent) => void,
  ): Effect.Effect<void, EventUnreadable> => {
    const id = frame.id === undefined ? {} : { id: frame.id };
    if (known.has(frame.event)) {
      const parsed = parseData(frame.data);
      const event = EffectResult.flatMap(parsed, (data) =>
        decode({ event: frame.event, data, ...id }),
      );
      if (EffectResult.isFailure(event)) {
        return Effect.fail(
          new EventUnreadable({
            event: frame.event,
            message: `Could not read the host's ${frame.event} event: ${event.failure.message}`,
          }),
        );
      }
      const cause = Option.flatMap(EffectResult.getSuccess(parsed), decodeCause);
      seen(event.success, Option.getOrUndefined(cause)?.request_id);
      onEvent(event.success);
    } else {
      onEvent({
        event: "unknown",
        name: frame.event,
        data: decodeUnknownData(frame.data),
        ...id,
      });
    }
    position = Records.after(position, frame);
    return Effect.void;
  };

  /** Follows one connection. Succeeds once a steady one ends, to connect afresh. */
  const connect = (
    onEvent: (event: A | UnknownEvent) => void,
  ): Effect.Effect<void, StreamEnd> =>
    Effect.gen(function* () {
      options.onRequest?.();
      const response = yield* request(position.cursor).pipe(
        Effect.mapError(() => new Dropped()),
        Effect.timeoutOrElse({
          duration:
            notebookId === undefined
              ? silence
              : Math.min(promptness * 2 ** unanswered, silence),
          orElse: () => {
            unanswered += 1;
            return Effect.fail(new Dropped());
          },
        }),
      );
      unanswered = 0;
      const accepted =
        response.headers["content-type"]?.startsWith("text/event-stream");
      if (response.status !== 200 || accepted !== true) {
        const body =
          response.status === 200
            ? ""
            : yield* response.text.pipe(
                Effect.timeout(silence),
                Effect.orElseSucceed(() => ""),
              );
        const { type, code } = Option.getOrElse(decodeRefusal(body), () => ({
          type: undefined,
          code: undefined,
        }));
        failures = failing.has(response.status) ? failures + 1 : 0;
        const refusal = new StreamRefused({
          status: response.status,
          reason: type ?? code ?? null,
          message:
            response.status === 200
              ? "Expected text/event-stream"
              : "Event stream returned HTTP " + response.status,
        });
        options.onRefused?.(refusal);
        return yield* refusal;
      }
      failures = 0;
      options.onStatus?.("connected");
      const opened = yield* Clock.currentTimeMillis;
      const end = yield* response.stream.pipe(
        Stream.timeout(silence),
        Stream.decodeText(),
        Stream.pipeThroughChannel(Sse.decode({ maxEventSize: largest })),
        Stream.runForEach((frame) =>
          Effect.suspend(() => {
            const received = receive(frame, onEvent);
            if (frame.event === "notebook") {
              removed = false;
            } else if (notebookId !== undefined && frame.event === "notebook.removed") {
              removed = true;
            }
            return received;
          }),
        ),
        Effect.as(new Dropped()),
        Effect.catch((error) =>
          Effect.succeed(
            error._tag === "SseError"
              ? new EventUnreadable({
                  event: null,
                  message: `The host sent an event of more than ${largest} characters`,
                })
              : Schema.is(EventUnreadable)(error) || Sse.Retry.is(error)
                ? error
                : new Dropped(),
          ),
        ),
      );
      if (removed) {
        return yield* new NotebookRemoved({
          message: `The host removed notebook ${notebookId}`,
        });
      }
      if (Schema.is(EventUnreadable)(end)) {
        return yield* end;
      }
      options.onStatus?.("connecting");
      if (
        end._tag === "@mori/clients/Dropped" &&
        (yield* Clock.currentTimeMillis) - opened >= steady
      ) {
        return;
      }
      return yield* Effect.fail(end);
    }).pipe(Effect.scoped);

  return {
    close: () => controller.abort(),
    /**
     * Calls `onEvent` with each event until the stream ends for good, then `onEnd` once.
     *
     * A lost connection, or a host that a proxy cannot reach, is retried without an end.
     * {@link NotebookRemoved} is the end of a removed notebook's stream,
     * {@link EventUnreadable} and {@link StreamRefused} are failures, and closing the
     * stream ends it with no error.
     */
    subscribe(
      onEvent: (event: A | UnknownEvent) => void,
      onEnd: (error?: unknown) => void,
    ) {
      options.onStatus?.("connecting");
      const loop = connect(onEvent).pipe(
        Effect.retry({
          schedule: backoff,
          while: (end) =>
            end._tag === "@mori/clients/StreamRefused"
              ? unreached(end) || (failing.has(end.status) && failures <= patience)
              : end._tag === "@mori/clients/Dropped" || end._tag === "Retry",
        }),
        Effect.repeat(Schedule.spaced("250 millis")),
        Effect.provideService(Clock.Clock, clock),
      );
      void Effect.runPromise(loop, { signal: controller.signal }).then(
        () => onEnd(),
        (error: unknown) => onEnd(controller.signal.aborted ? undefined : error),
      );
    },
  };
}

/** Says what a request does, for the key that an identical one takes after it. */
const as = (kind: keyof typeof Mutations.intents) =>
  Effect.provideService(Mutations.Intents, kind);

type Edited = [typeof Schemas.EditResponse.Type, HttpClientResponse.HttpClientResponse];

/** Sends a change of the document, and what `rest` leaves of it when it is stale. */
const already = <Request, E>(
  request: Request,
  send: (request: Request) => Effect.Effect<Edited, E>,
  rest: (request: Request, stale: Already.Stale) => Already.Rest<Request> | null,
): Effect.Effect<Edited, E> =>
  Effect.catch(send(request), (error) => {
    const left =
      Schema.is(Schemas.Problem)(error) && error._tag === "PreconditionFailedProblem"
        ? rest(request, error)
        : null;
    if (left === null) {
      return Effect.fail(error);
    }
    const { deleted } = left;
    return already(left.request, send, rest).pipe(
      Effect.map(([reply, response]): Edited => [
        deleted === null
          ? reply
          : { ...reply, cells: { ...reply.cells, [deleted]: null } },
        response,
      ]),
    );
  });

// crypto.randomUUID exists only in secure contexts, while mori's render page and
// LAN sessions run over plain HTTP.
const randomSessionId = () =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/**
 * A host connection using the API URL the host advertises.
 *
 * The client owns its requests' `Idempotency-Key`s. A mutation whose outcome is
 * uncertain is sent again with the same key. Its promise rejects, or answers a 5xx, only
 * when the outcome is still unknown after about a minute. The same request sent again
 * through the same client takes that key too while nothing shows that the notebook moved
 * on, as `Mutations` describes.
 */
export class Client {
  /** Session prefix carried by every generated `Idempotency-Key` from this client. */
  readonly sessionId: string;
  readonly #api;
  readonly #fetch;
  readonly #clock;
  readonly #mutations;
  /** What each open stream that carries a whole notebook has shown, by notebook id. */
  readonly #shown = new Map<string, Set<{ readonly read: () => Shown.Shown }>>();
  /** The notebooks that the streams have shown, or that this client deleted. */
  readonly #known = new Set<string>();
  #sequence = 0;

  constructor(url: string | URL, options: ClientOptions = {}) {
    this.sessionId = options.sessionId ?? randomSessionId();
    this.#mutations = Effect.runSync(
      HttpClient.HttpClient.pipe(
        Effect.map(Mutations.make),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
    this.#api = Effect.runSync(
      Contract.make(url, options.token).pipe(
        Effect.provideService(HttpClient.HttpClient, this.#mutations.http),
      ),
    );
    this.#clock = options.clock ?? Effect.runSync(Clock.Clock);
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** Whether `requestId` matches an `Idempotency-Key` generated by this client. */
  isOwnRequest(requestId: string | null | undefined): boolean {
    return typeof requestId === "string" && requestId.startsWith(`${this.sessionId}-`);
  }

  #key() {
    return `${this.sessionId}-${++this.#sequence}`;
  }

  /**
   * Sends a request, and again as a new one when its answer is to an earlier identical
   * request whose work the caller has seen end since.
   *
   * The first answer settles the earlier request, so nothing happens twice. The caller
   * asked after it had been shown the end, so it asked for the work anew.
   */
  #anew<A, E>(
    send: (
      idempotencyKey: string,
    ) => Effect.Effect<[A, HttpClientResponse.HttpClientResponse], E>,
    ended: (reply: A) => boolean,
    named: Named = {},
  ) {
    return Effect.suspend(() => {
      const key = named.key ?? this.#key();
      return send(key).pipe(
        Effect.flatMap((answer) =>
          answer[1].request.headers["idempotency-key"] !== key && ended(answer[0])
            ? send(this.#key())
            : Effect.succeed(answer),
        ),
        Effect.provideService(Mutations.Sent, (sent) => named.onKey?.(sent)),
      );
    });
  }

  /**
   * Sends a request that makes a notebook. A caller who had been shown the notebook of an
   * earlier identical request asks for another one, whether or not the first is still there.
   */
  #make<A extends { readonly id: string }, E>(
    send: (
      idempotencyKey: string,
    ) => Effect.Effect<[A, HttpClientResponse.HttpClientResponse], E>,
  ) {
    return Effect.suspend(() => {
      const known = new Set(this.#known);
      return this.#anew(send, ({ id }) => known.has(id));
    });
  }

  /** What the streams have shown of a notebook until now, for {@link Client.#anew}. */
  #views(id: string) {
    return Array.from(this.#shown.get(id) ?? [], ({ read }) => read());
  }

  #send<A, E>(effect: Effect.Effect<A, E>, runtimeSession?: string) {
    const send: typeof fetch =
      runtimeSession === undefined
        ? this.#fetch
        : (input, init) => {
            const headers = new Headers(init?.headers);
            headers.set("marimo-session-id", runtimeSession);
            return this.#fetch(input, { ...init, headers });
          };
    return effect.pipe(
      Effect.provideService(FetchHttpClient.Fetch, send),
      Effect.provideService(Clock.Clock, this.#clock),
    );
  }

  #reply<A, E, P extends { readonly status: number } = never>(
    effect: Effect.Effect<[A, HttpClientResponse.HttpClientResponse], E>,
    options: Mutation,
    featureProblem?: (error: unknown) => error is P,
  ): Promise<Result<A, Problem | P>> {
    return Effect.runPromise(
      this.#send(effect, options.runtimeSession).pipe(
        Effect.map(([data, response]) => ({
          ok: true as const,
          data,
          status: response.status,
          // A retry can carry the key of an earlier request, so the one sent counts.
          requestId: response.request.headers["idempotency-key"] ?? null,
        })),
        Effect.catch((error) =>
          Schema.is(Schemas.Problem)(error) ||
          Schema.is(UnknownProblem)(error) ||
          featureProblem?.(error)
            ? Effect.succeed({
                ok: false as const,
                problem: error,
                status: error.status,
              })
            : Effect.fail(error),
        ),
      ),
      options.signal ? { signal: options.signal } : undefined,
    );
  }

  events(options: Follow = {}) {
    const query = options.kinds ? { kinds: options.kinds.join(",") } : {};
    return follow(
      (cursor) =>
        this.#send(
          this.#api.Host.events({
            query,
            headers: cursor ? { cursor } : {},
            responseMode: "response-only",
          }),
        ),
      Schema.decodeUnknownResult(clientEvents.CatalogStreamEvent),
      catalog,
      options,
      this.#clock,
      this.#seen,
    );
  }

  /** Notes what an event of any stream says about earlier requests and about notebooks. */
  readonly #seen = (
    event: CatalogStreamEvent | NotebookStreamEvent,
    key: string | undefined,
  ) => {
    if (key !== undefined) {
      this.#mutations.saw(key);
    }
    if (event.event === "notebook") {
      this.#known.add(event.data.notebook.id);
    }
  };

  /** Follows a notebook's stream, and remembers what a whole one shows while it is open. */
  #followNotebook(
    id: string,
    options: Follow,
    request: (
      cursor: string | undefined,
    ) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>,
  ) {
    const maps = new Owned();
    const view = {
      current: Shown.empty(),
      /** What the stream shows now, which later events leave as it is. */
      read: () => {
        maps.releaseAll();

        return view.current;
      },
    };
    const stream = follow(
      request,
      Schema.decodeUnknownResult(Events.NotebookStreamEvent),
      notebook,
      {
        ...options,
        onRequest: () => {
          // A snapshot that broke off starts again, and its records with it.
          if (!view.current.complete) {
            view.current = Shown.empty();
          }
          options.onRequest?.();
        },
      },
      this.#clock,
      (event, key) => {
        this.#seen(event, key);
        view.current = Shown.see(view.current, event, maps);
      },
      id,
    );
    if (
      options.kinds !== undefined ||
      options.runId !== undefined ||
      options.cursor !== undefined
    ) {
      return stream;
    }

    return {
      close: stream.close,
      subscribe: (
        onEvent: (event: NotebookStreamEvent) => void,
        onEnd: (error?: unknown) => void,
      ) => {
        const open = this.#shown.get(id) ?? new Set();
        this.#shown.set(id, open.add(view));
        stream.subscribe(onEvent, (error) => {
          open.delete(view);
          onEnd(error);
        });
      },
    };
  }

  createNotebook(
    payload: typeof Schemas.CreateNotebookRequest.Encoded,
    options: Mutation = {},
  ) {
    return this.#reply(
      this.#make((idempotencyKey) =>
        this.#api.Host.create({
          payload: Schema.decodeUnknownSync(Schemas.CreateNotebookRequest)(payload),
          headers: { idempotencyKey },
          responseMode: "decoded-and-response",
        }),
      ),
      options,
    );
  }

  /** Lists the file types a project imports and the largest file it accepts. */
  fileFormats(projectId: string, options: Mutation = {}) {
    return this.#reply(
      this.#api["mori.files.projects"].formats({
        params: { projectId: Schemas.ProjectId.make(projectId) },
        responseMode: "decoded-and-response",
      }),
      options,
    );
  }

  /** Lists the project data notebooks available for SQL joins. */
  sqlSources(projectId: string, options: Mutation = {}) {
    return this.#reply(
      this.#api["mori.sql.projects"].sources({
        params: { projectId: Schemas.ProjectId.make(projectId) },
        responseMode: "decoded-and-response",
      }),
      options,
    );
  }

  /** Creates a scratch SQL notebook over two admitted data notebooks. */
  sqlJoin(projectId: string, left: string, right: string, options: Mutation = {}) {
    return this.#reply(
      this.#make((idempotencyKey) =>
        this.#api["mori.sql.projects"].join({
          params: { projectId: Schemas.ProjectId.make(projectId) },
          payload: {
            left: Schemas.NotebookId.make(left),
            right: Schemas.NotebookId.make(right),
          },
          headers: { idempotencyKey },
          responseMode: "decoded-and-response",
        }),
      ),
      options,
    );
  }

  /** Sends a supported data file to an import-enabled project. */
  importFile(
    projectId: string,
    filename: string,
    bytes: Uint8Array,
    options: Mutation = {},
  ) {
    return this.#reply(
      this.#make((idempotencyKey) =>
        this.#api["mori.files.projects"].import({
          params: { projectId: Schemas.ProjectId.make(projectId) },
          query: { filename },
          payload: bytes,
          headers: { idempotencyKey },
          responseMode: "decoded-and-response",
        }),
      ),
      options,
    );
  }

  notebook(id: string) {
    const params = { notebookId: Schemas.NotebookId.make(id) };
    const api = this.#api.Notebook;
    const keyed = (idempotencyKey: string) => ({
      params,
      headers: { idempotencyKey },
      responseMode: "decoded-and-response" as const,
    });
    const call = () => keyed(this.#key());
    const anew = <A, E>(
      send: (
        key: string,
      ) => Effect.Effect<[A, HttpClientResponse.HttpClientResponse], E>,
      ended: (shown: Shown.Shown, reply: A) => boolean,
      named?: Named,
    ) =>
      Effect.suspend(() => {
        const views = this.#views(id);
        return this.#anew(
          send,
          (reply) => views.some((shown) => ended(shown, reply)),
          named,
        );
      });
    return {
      id,
      sessionId: this.sessionId,
      isOwnRequest: (requestId: string | null | undefined) =>
        this.isOwnRequest(requestId),
      events: (options: Follow = {}) =>
        this.#followNotebook(id, options, (cursor) =>
          this.#send(
            api.events({
              params,
              query: {
                ...(options.kinds && { kinds: options.kinds.join(",") }),
                ...(options.runId && { runId: Schemas.RunId.make(options.runId) }),
              },
              headers: cursor ? { cursor } : {},
              responseMode: "response-only",
            }),
          ),
        ),
      querySqlCatalog: (payload: typeof Sql.CatalogQuery.Encoded) =>
        this.#send(
          this.#api["mori.sql"].queryCatalog({
            params,
            payload: { ...payload, revision: Sql.Revision.make(payload.revision) },
          }),
        ),
      previewSqlDraft: (code: string, options: Mutation = {}) =>
        this.#reply(
          this.#api["mori.sql"].preview({ ...call(), payload: { code } }),
          options,
        ),
      sqlCatalog: (options: Mutation = {}) =>
        this.#reply(
          this.#api["mori.sql"].catalog({
            params,
            responseMode: "decoded-and-response",
          }),
          options,
        ),
      edit: (
        changes: (typeof Schemas.EditRequest.Encoded)["changes"],
        options: Mutation = {},
      ) => {
        const first = firstOf(options);
        return this.#reply(
          as("change")(
            already(
              changes,
              (rest) => {
                const payload = Schema.decodeUnknownSync(Schemas.EditRequest)({
                  changes: rest,
                });
                return anew(
                  (key) => api.edit({ ...keyed(key), payload }),
                  Shown.replacedEdit(rest.some(({ kind }) => kind === "set_order")),
                  first(),
                );
              },
              Already.rest,
            ),
          ),
          options,
        );
      },
      run: ({ cells, ...options }: typeof Schemas.RunRequest.Encoded & Mutation) =>
        this.#reply(
          as("run")(
            anew(
              (key) =>
                api.run({
                  ...keyed(key),
                  payload: Schema.decodeUnknownSync(Schemas.RunRequest)({ cells }),
                }),
              Shown.knownRun,
              options,
            ),
          ),
          options,
        ),
      start: (options: Mutation & typeof Schemas.StartRuntimeRequest.Encoded = {}) =>
        this.#reply(
          as("start")(
            anew(
              (key) =>
                api
                  .start({
                    ...keyed(key),
                    payload: options.decisions ? { decisions: options.decisions } : {},
                  })
                  .pipe(Effect.map(([result, response]) => [result.body, response])),
              Shown.endedRuntime,
            ),
          ),
          options,
        ),
      delete: (options: Mutation = {}) =>
        this.#reply(
          Effect.tap(api.delete(call()), () => Effect.sync(() => this.#known.add(id))),
          options,
        ),
      open: (options: Mutation = {}) => this.#reply(api.open(call()), options),
      update: (
        payload: typeof Schemas.UpdateNotebookRequest.Encoded,
        options: Mutation = {},
      ) =>
        this.#reply(
          as("rename")(
            api.update({
              ...call(),
              payload: Schema.decodeUnknownSync(Schemas.UpdateNotebookRequest)(payload),
            }),
          ),
          options,
        ),
      stop: (options: Mutation = {}) =>
        this.#reply(as("halt")(api.stop(call())), options),
      restart: (options: Mutation = {}) =>
        this.#reply(as("halt")(api.restart(call())), options),
      cancel: (options: Mutation & { runId: string }) =>
        this.#reply(
          as("cancel")(
            api.cancel({
              ...call(),
              params: { ...params, runId: Schemas.RunId.make(options.runId) },
            }),
          ),
          options,
        ),
      interrupt: (options: Mutation = {}) =>
        this.#reply(as("interrupt")(api.interrupt(call())), options),
      input: (
        inputId: string,
        payload: typeof Schemas.InputReplyRequest.Type,
        options: Mutation = {},
      ) =>
        this.#reply(
          api.reply({
            ...call(),
            params: { ...params, inputId: Schemas.ItemId.make(inputId) },
            payload,
          }),
          options,
        ),
      save: (
        options: Mutation &
          typeof Schemas.SaveRequest.Encoded & { ifMatch?: string } = {},
      ) =>
        this.#reply(
          as("change")(
            anew(
              (key) =>
                api.save({
                  ...keyed(key),
                  headers: {
                    idempotencyKey: key,
                    expectedEtag: options.ifMatch ?? "*",
                  },
                  payload:
                    options.decisions === undefined
                      ? {}
                      : { decisions: options.decisions },
                }),
              Shown.replacedSave,
              options,
            ),
          ),
          options,
        ),
      emit: (payload: typeof Schemas.EmitRequest.Type, options: Mutation = {}) =>
        this.#reply(api.emit({ ...call(), payload }), options),
      execute: ({ code, ...options }: Mutation & { code: string }) =>
        this.#reply(
          as("run")(
            anew(
              (key) => api.execute({ ...keyed(key), payload: { code } }),
              Shown.knownRun,
            ),
          ),
          options,
        ),
      configure: (payload: typeof Configure.Encoded, options: Mutation = {}) => {
        const first = firstOf(options);
        return this.#reply(
          as("change")(
            already(
              payload,
              (rest) => {
                const request = Schema.decodeUnknownSync(Configure)(rest);
                return anew(
                  (key) =>
                    this.#api["mori.notebook"].configure({
                      ...keyed(key),
                      payload: request,
                    }),
                  Shown.replacedConfig,
                  first(),
                );
              },
              Already.configured,
            ),
          ),
          options,
        );
      },
      replaceBreakpoints: (
        cells: Readonly<Record<string, ReadonlyArray<number>>>,
        options: Mutation = {},
      ) =>
        this.#reply(
          as("breakpoints")(
            this.#api["marimo.breakpoints"].replaceBreakpoints({
              ...call(),
              payload: {
                cells: Object.fromEntries(
                  Object.entries(cells).map(([cellId, lines]) => [
                    Schemas.CellId.make(cellId),
                    lines,
                  ]),
                ),
              },
            }),
          ),
          options,
        ),
      setConfiguration: (payload: SetConfigurationPayload, options: Mutation = {}) =>
        this.#reply(
          as("configuration")(
            this.#api["marimo.configuration"].setConfiguration({
              ...call(),
              payload,
            }),
          ),
          options,
        ),
      commitBinding: (
        id: string,
        payload: typeof Commit.Encoded,
        options: Mutation = {},
      ) =>
        this.#reply(
          this.#api["mori.binding"]
            .commit({
              ...(options.key === undefined ? call() : keyed(options.key)),
              params: { ...params, id },
              payload: Schema.decodeUnknownSync(Commit)(payload),
            })
            .pipe(Effect.provideService(Mutations.Sent, (key) => options.onKey?.(key))),
          options,
          Schema.is(StaleBindingProblem),
        ),
      try: (id: string, payload: typeof Try.Encoded, options: Mutation = {}) =>
        this.#reply(
          this.#api["mori.cell"]
            .try({
              ...(options.key === undefined ? call() : keyed(options.key)),
              params: { ...params, id: Schemas.CellId.make(id) },
              payload: Schema.decodeUnknownSync(Try)(payload),
            })
            .pipe(Effect.provideService(Mutations.Sent, (key) => options.onKey?.(key))),
          options,
        ),
      solve: (payload: typeof Solve.Encoded) =>
        this.#send(
          this.#api["mori.result"].solve({
            params,
            payload: Schema.decodeUnknownSync(Solve)(payload),
          }),
        ),
      queryRelation: (execution: string, revision: string, query: Relations.Query) =>
        this.#send(
          this.#api["mori.relation"].query({
            params: { ...params, executionId: Schemas.ExecutionId.make(execution) },
            payload: { revision: Relations.Revision.make(revision), query },
          }),
        ),
      exportRelation: (
        execution: string,
        revision: string,
        format: Relations.ExportFormat,
        selection: Relations.ExportSelection,
      ) =>
        this.#send(
          this.#api["mori.relation"].export({
            params: { ...params, executionId: Schemas.ExecutionId.make(execution) },
            payload: {
              revision: Relations.Revision.make(revision),
              format,
              selection,
            },
            responseMode: "response-only",
          }),
        ).pipe(Effect.flatMap(web)),
      readOutput: (id: string, revision: string) =>
        this.#send(
          this.#api["mori.output"].read({
            params: { ...params, outputId: Schemas.ItemId.make(id) },
            query: { revision: Output.Revision.make(revision) },
          }),
        ),
      readValue: (
        name: string,
        revision: typeof Schemas.Revision.Encoded,
        accept = "*/*",
      ) =>
        this.#send(
          this.#api["mori.value"].read({
            params,
            query: {
              name,
              executionId: Schemas.ExecutionId.make(revision.execution_id),
              update: revision.update,
            },
            headers: { accept },
            responseMode: "response-only",
          }),
        ).pipe(Effect.flatMap(web)),
    };
  }
}
export type NotebookClient = ReturnType<Client["notebook"]>;
