/** Follows mori event streams and calls notebook operations through the Effect contract.
 * @module
 */
import * as Output from "@mori/protocol/Output";
import * as Relations from "@mori/protocol/Relations";
import { clientEventNames, clientEvents, UnknownProblem } from "@mori/protocol";
import { Commit, StaleBindingProblem } from "@mori/protocol/Bindings";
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
import * as Records from "./internal/records.ts";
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
 * The host sent an event this version knows by name but cannot read.
 *
 * It ends the stream, since reconnecting would bring the same event again and skipping
 * it would leave the records behind it wrong.
 */
export class EventUnreadable extends Schema.TaggedError<EventUnreadable>()(
  "@mori/clients/EventUnreadable",
  {
    /** The event's name, such as `run`. */
    event: Schema.String,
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
 * `host-unavailable` once a host's process has stopped.
 */
const unreached = ({ status, reason }: StreamRefused) =>
  outage.has(status) || (status === 404 && reason === "host-unavailable");

/** Statuses of a host that answers, but fails or is overloaded. */
const failing = new Set([408, 429, 500]);

/** How many times in a row a stream connects again after a {@link failing} status. */
const patience = 3;

/** How long a connection lasts before a new one starts over at the shortest wait. */
const steady = 10_000;

/**
 * How long a host may stay silent before the stream connects again, from the request on.
 * A host writes a ping when it has had nothing to say for 15 seconds.
 */
const silence = "45 seconds";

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
  Schema.fromJsonString(Schema.Struct({ request_id: Schema.String })),
);

function follow<A, E>(
  request: (
    cursor: string | undefined,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, E>,
  decode: (input: unknown) => EffectResult.Result<A, Schema.SchemaError>,
  known: ReadonlySet<string>,
  options: Follow,
  clock: Clock.Clock,
  /** Called with the key of the request that caused an event. */
  saw: (key: string) => void,
  /** The notebook the stream is about, whose removal ends it. */
  notebookId?: string,
) {
  const controller = new AbortController();
  let position = Records.from(options.cursor);
  let removed = false;
  let failures = 0;

  const receive = (
    frame: Sse.Event,
    onEvent: (event: A | UnknownEvent) => void,
  ): Effect.Effect<void, EventUnreadable> => {
    const id = frame.id === undefined ? {} : { id: frame.id };
    if (known.has(frame.event)) {
      const event = EffectResult.flatMap(decodeJsonResult(frame.data), (data) =>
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
      const caused = decodeCause(frame.data);
      if (Option.isSome(caused)) {
        saw(caused.value.request_id);
      }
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
          duration: silence,
          orElse: () => Effect.fail(new Dropped()),
        }),
      );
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
        Stream.pipeThroughChannel(Sse.decode()),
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
            Schema.is(EventUnreadable)(error) || Sse.Retry.is(error)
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

  #headers(_options: Mutation) {
    return { idempotencyKey: `${this.sessionId}-${++this.#sequence}` };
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
      this.#mutations.saw,
    );
  }

  createNotebook(
    payload: typeof Schemas.CreateNotebookRequest.Encoded,
    options: Mutation = {},
  ) {
    return this.#reply(
      this.#api.Host.create({
        payload: Schema.decodeUnknownSync(Schemas.CreateNotebookRequest)(payload),
        headers: this.#headers(options),
        responseMode: "decoded-and-response",
      }),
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
      this.#api["mori.sql.projects"].join({
        params: { projectId: Schemas.ProjectId.make(projectId) },
        payload: {
          left: Schemas.NotebookId.make(left),
          right: Schemas.NotebookId.make(right),
        },
        headers: this.#headers(options),
        responseMode: "decoded-and-response",
      }),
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
      this.#api["mori.files.projects"].import({
        params: { projectId: Schemas.ProjectId.make(projectId) },
        query: { filename },
        payload: bytes,
        headers: this.#headers(options),
        responseMode: "decoded-and-response",
      }),
      options,
    );
  }

  notebook(id: string) {
    const params = { notebookId: Schemas.NotebookId.make(id) };
    const api = this.#api.Notebook;
    const call = (options: Mutation) => ({
      params,
      headers: this.#headers(options),
      responseMode: "decoded-and-response" as const,
    });
    return {
      id,
      sessionId: this.sessionId,
      isOwnRequest: (requestId: string | null | undefined) =>
        this.isOwnRequest(requestId),
      events: (options: Follow = {}) =>
        follow(
          (cursor) =>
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
          Schema.decodeUnknownResult(Events.NotebookStreamEvent),
          notebook,
          options,
          this.#clock,
          this.#mutations.saw,
          id,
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
          this.#api["mori.sql"].preview({ ...call(options), payload: { code } }),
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
      ) =>
        this.#reply(
          as("change")(
            api.edit({
              ...call(options),
              payload: Schema.decodeUnknownSync(Schemas.EditRequest)({ changes }),
            }),
          ),
          options,
        ),
      run: ({ cells, ...options }: typeof Schemas.RunRequest.Encoded & Mutation) =>
        this.#reply(
          as("run")(
            api.run({
              ...call(options),
              payload: Schema.decodeUnknownSync(Schemas.RunRequest)({ cells }),
            }),
          ),
          options,
        ),
      start: (options: Mutation & typeof Schemas.StartRuntimeRequest.Encoded = {}) =>
        this.#reply(
          as("start")(
            api.start({
              ...call(options),
              payload: options.decisions ? { decisions: options.decisions } : {},
            }),
          ).pipe(Effect.map(([result, response]) => [result.body, response])),
          options,
        ),
      delete: (options: Mutation = {}) =>
        this.#reply(api.delete(call(options)), options),
      open: (options: Mutation = {}) => this.#reply(api.open(call(options)), options),
      update: (
        payload: typeof Schemas.UpdateNotebookRequest.Encoded,
        options: Mutation = {},
      ) =>
        this.#reply(
          as("rename")(
            api.update({
              ...call(options),
              payload: Schema.decodeUnknownSync(Schemas.UpdateNotebookRequest)(payload),
            }),
          ),
          options,
        ),
      stop: (options: Mutation = {}) =>
        this.#reply(as("halt")(api.stop(call(options))), options),
      restart: (options: Mutation = {}) =>
        this.#reply(as("halt")(api.restart(call(options))), options),
      cancel: (options: Mutation & { runId: string }) =>
        this.#reply(
          as("cancel")(
            api.cancel({
              ...call(options),
              params: { ...params, runId: Schemas.RunId.make(options.runId) },
            }),
          ),
          options,
        ),
      interrupt: (options: Mutation = {}) =>
        this.#reply(as("interrupt")(api.interrupt(call(options))), options),
      input: (
        inputId: string,
        payload: typeof Schemas.InputReplyRequest.Type,
        options: Mutation = {},
      ) =>
        this.#reply(
          api.reply({
            ...call(options),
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
            api.save({
              ...call(options),
              headers: {
                ...this.#headers(options),
                expectedEtag: options.ifMatch ?? "*",
              },
              payload:
                options.decisions === undefined ? {} : { decisions: options.decisions },
            }),
          ),
          options,
        ),
      emit: (payload: typeof Schemas.EmitRequest.Type, options: Mutation = {}) =>
        this.#reply(api.emit({ ...call(options), payload }), options),
      execute: ({ code, ...options }: Mutation & { code: string }) =>
        this.#reply(
          as("run")(api.execute({ ...call(options), payload: { code } })),
          options,
        ),
      configure: (payload: typeof Configure.Encoded, options: Mutation = {}) =>
        this.#reply(
          as("change")(
            this.#api["mori.notebook"].configure({
              ...call(options),
              payload: Schema.decodeUnknownSync(Configure)(payload),
            }),
          ),
          options,
        ),
      replaceBreakpoints: (
        cells: Readonly<Record<string, ReadonlyArray<number>>>,
        options: Mutation = {},
      ) =>
        this.#reply(
          as("breakpoints")(
            this.#api["marimo.breakpoints"].replaceBreakpoints({
              ...call(options),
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
              ...call(options),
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
          this.#api["mori.binding"].commit({
            ...call(options),
            params: { ...params, id },
            payload: Schema.decodeUnknownSync(Commit)(payload),
          }),
          options,
          Schema.is(StaleBindingProblem),
        ),
      queryRelation: (execution: string, revision: string, query: Relations.Query) =>
        this.#send(
          this.#api["mori.relation"].query({
            params: { ...params, executionId: Schemas.ExecutionId.make(execution) },
            payload: { revision: Relations.Revision.make(revision), query },
          }),
        ),
      sqlSelectionQuery: (
        execution: string,
        revision: string,
        selection: Relations.ExportSelection,
      ) =>
        this.#send(
          this.#api["mori.sql"].selection({
            params: { ...params, executionId: Schemas.ExecutionId.make(execution) },
            payload: { revision: Relations.Revision.make(revision), selection },
          }),
        ),
      exportRelation: (
        execution: string,
        revision: string,
        selection: Relations.ExportSelection,
      ) =>
        this.#send(
          this.#api["mori.relation"].export({
            params: { ...params, executionId: Schemas.ExecutionId.make(execution) },
            payload: {
              revision: Relations.Revision.make(revision),
              format: "parquet",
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
