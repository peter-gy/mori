/** Follows mori event streams and calls notebook operations through the Effect contract.
 * @module
 */
import type * as Relations from "@mori/protocol/Relations";
import { clientEvents, clientObjectDefinitions, UnknownProblem } from "@mori/protocol";
import { Commit, StaleBindingProblem } from "@mori/protocol/Bindings";
import type { Configure } from "@mori/protocol/Config";
import * as Contract from "@mori/protocol/Client";
import { Schemas } from "@mori/protocol/Schemas";
import type * as Sql from "@mori/protocol/Sql";
import { Effect, Option, Result as EffectResult, Schema, Stream } from "effect";
import { Sse } from "effect/encoding";
import { FetchHttpClient, HttpClientResponse } from "effect/http";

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
export type NotebookStreamEvent =
  | typeof clientEvents.NotebookStreamEvent.Type
  | UnknownEvent;
export type Problem = typeof Schemas.Problem.Type | UnknownProblem;
export type ApiClient = Effect.Success<ReturnType<typeof Contract.make>>;
export type SetConfigurationPayload = Parameters<
  ApiClient["marimo.configuration"]["setConfiguration"]
>[0]["payload"];
export type Result<A, P = Problem> =
  | { readonly ok: true; readonly data: A; readonly status: number }
  | { readonly ok: false; readonly problem: P; readonly status: number };

export interface ClientOptions {
  readonly fetch?: typeof fetch | undefined;
  readonly token?: string | undefined;
  /** Prefix for generated `Idempotency-Key` values, enabling O(1) echo attribution. */
  readonly sessionId?: string | undefined;
}
interface Mutation {
  readonly signal?: AbortSignal | undefined;
  readonly idempotencyKey?: string | undefined;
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
}

const kinds = (stream: "catalog" | "notebook") =>
  new Set([
    "ready",
    "reset",
    ...(stream === "notebook" ? ["custom"] : []),
    ...clientObjectDefinitions
      .filter((obj) => obj.streams.some((s) => s === stream))
      .flatMap((obj) =>
        obj.removable ? [obj.kind, obj.kind + ".removed"] : [obj.kind],
      ),
  ]);
const decodeJsonResult = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Json));
const catalog = kinds("catalog");
const notebook = kinds("notebook");

const decodeUnknownData = (raw: string): Schema.Json => {
  const decoded = decodeJsonResult(raw);
  return EffectResult.isSuccess(decoded) ? decoded.success : raw;
};

/**
 * Whether an error is a definitive 4xx protocol rejection that retired its request key.
 *
 * Transport and 5xx failures return false so callers may safely retry with the same
 * `Idempotency-Key` within the host's retry window.
 */
export function isDefinitiveRejection(error: unknown): error is Problem {
  return (
    (Schema.is(Schemas.Problem)(error) || Schema.is(UnknownProblem)(error)) &&
    error.status >= 400 &&
    error.status < 500
  );
}

/** A host refused a stream request or answered it with another media type. */
export class StreamRefused extends Schema.TaggedError<StreamRefused>()(
  "StreamRefused",
  {
    status: Schema.Number,
    message: Schema.String,
  },
) {}

function follow<A, E>(
  request: (
    cursor: string | undefined,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, E>,
  decode: (input: unknown) => EffectResult.Result<A, Schema.SchemaError>,
  known: ReadonlySet<string>,
  options: Follow,
) {
  const controller = new AbortController();
  let cursor = options.cursor;
  let snapshot = options.cursor === undefined;
  return {
    close: () => controller.abort(),
    subscribe(
      onEvent: (event: A | UnknownEvent) => void,
      onEnd: (error?: unknown) => void,
    ) {
      const loop = Effect.gen(function* () {
        let refusals = 0;
        while (!controller.signal.aborted) {
          options.onStatus?.("connecting");
          const attempt = yield* Effect.result(
            Effect.scoped(
              Effect.gen(function* () {
                const response = yield* request(cursor);
                if (response.status !== 200) {
                  return yield* new StreamRefused({
                    status: response.status,
                    message: "Event stream returned HTTP " + response.status,
                  });
                }
                if (
                  !response.headers["content-type"]?.startsWith("text/event-stream")
                ) {
                  return yield* new StreamRefused({
                    status: response.status,
                    message: "Expected text/event-stream",
                  });
                }
                refusals = 0;
                options.onStatus?.("connected");
                yield* response.stream.pipe(
                  Stream.timeout("45 seconds"),
                  Stream.decodeText(),
                  Stream.pipeThroughChannel(Sse.decode()),
                  Stream.runForEach((frame) =>
                    Effect.gen(function* () {
                      if (known.has(frame.event)) {
                        const data = decodeJsonResult(frame.data);
                        if (EffectResult.isFailure(data)) {
                          return yield* new StreamRefused({
                            status: 502,
                            message: `Invalid JSON in ${frame.event} event: ${data.failure.message}`,
                          });
                        }
                        const event = decode(
                          frame.id === undefined
                            ? { event: frame.event, data: data.success }
                            : { event: frame.event, data: data.success, id: frame.id },
                        );
                        if (EffectResult.isFailure(event)) {
                          return yield* new StreamRefused({
                            status: 502,
                            message: `Invalid ${frame.event} event: ${event.failure.message}`,
                          });
                        }
                        onEvent(event.success);
                      } else {
                        const unknown: UnknownEvent =
                          frame.id === undefined
                            ? {
                                event: "unknown",
                                name: frame.event,
                                data: decodeUnknownData(frame.data),
                              }
                            : {
                                event: "unknown",
                                name: frame.event,
                                id: frame.id,
                                data: decodeUnknownData(frame.data),
                              };
                        onEvent(unknown);
                      }
                      if (frame.event === "reset") {
                        cursor = undefined;
                        snapshot = true;
                      }
                      if (frame.event === "ready") {
                        snapshot = false;
                      }
                      if (!snapshot && frame.id !== undefined) {
                        cursor = frame.id;
                      }
                    }),
                  ),
                );
              }),
            ),
          );
          if (attempt._tag === "Failure" && Schema.is(StreamRefused)(attempt.failure)) {
            const { status } = attempt.failure;
            if (![408, 429, 500, 502, 503, 504].includes(status) || refusals >= 3) {
              return yield* attempt.failure;
            }
            yield* Effect.sleep(250 * 2 ** refusals++);
            continue;
          }
          options.onStatus?.("connecting");
          yield* Effect.sleep(
            attempt._tag === "Failure" && Sse.Retry.is(attempt.failure)
              ? attempt.failure.duration
              : "250 millis",
          );
        }
      });
      void Effect.runPromise(loop, { signal: controller.signal }).then(
        () => onEnd(),
        (error: unknown) => onEnd(controller.signal.aborted ? undefined : error),
      );
    },
  };
}

// crypto.randomUUID exists only in secure contexts, while mori's render page and
// LAN sessions run over plain HTTP.
const randomSessionId = () =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** A host connection using the API URL the host advertises. */
export class Client {
  /** Session prefix carried by every generated `Idempotency-Key` from this client. */
  readonly sessionId: string;
  readonly #api;
  readonly #fetch;
  #sequence = 0;

  constructor(url: string | URL, options: ClientOptions = {}) {
    this.sessionId = options.sessionId ?? randomSessionId();
    this.#api = Effect.runSync(
      Contract.make(url, options.token).pipe(Effect.provide(FetchHttpClient.layer)),
    );
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** Generates a fresh session-prefixed `Idempotency-Key`. */
  nextIdempotencyKey(): string {
    return `${this.sessionId}-${++this.#sequence}`;
  }

  /** Whether `requestId` matches an `Idempotency-Key` generated by this client. */
  isOwnRequest(requestId: string | null | undefined): boolean {
    return typeof requestId === "string" && requestId.startsWith(`${this.sessionId}-`);
  }

  #headers(options: Mutation) {
    return {
      idempotencyKey: options.idempotencyKey ?? this.nextIdempotencyKey(),
    };
  }

  #send<A, E>(effect: Effect.Effect<A, E>) {
    return effect.pipe(Effect.provideService(FetchHttpClient.Fetch, this.#fetch));
  }

  #reply<A, E, P extends { readonly status: number } = never>(
    effect: Effect.Effect<[A, HttpClientResponse.HttpClientResponse], E>,
    options: Mutation,
    featureProblem?: (error: unknown) => error is P,
  ): Promise<Result<A, Problem | P>> {
    return Effect.runPromise(
      this.#send(effect).pipe(
        Effect.map(([data, response]) => ({
          ok: true as const,
          data,
          status: response.status,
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
      nextIdempotencyKey: () => this.nextIdempotencyKey(),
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
          Schema.decodeUnknownResult(clientEvents.NotebookStreamEvent),
          notebook,
          options,
        ),
      querySqlCatalog: (payload: Sql.CatalogQuery) =>
        this.#send(this.#api["mori.sql"].queryCatalog({ params, payload })),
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
          api.edit({
            ...call(options),
            payload: Schema.decodeUnknownSync(Schemas.EditRequest)({ changes }),
          }),
          options,
        ),
      run: ({ cells, ...options }: typeof Schemas.RunRequest.Encoded & Mutation) =>
        this.#reply(
          api.run({
            ...call(options),
            payload: Schema.decodeUnknownSync(Schemas.RunRequest)({ cells }),
          }),
          options,
        ),
      start: (options: Mutation & typeof Schemas.StartRuntimeRequest.Encoded = {}) =>
        this.#reply(
          api
            .start({
              ...call(options),
              payload: options.decisions ? { decisions: options.decisions } : {},
            })
            .pipe(Effect.map(([result, response]) => [result.body, response])),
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
          api.update({
            ...call(options),
            payload: Schema.decodeUnknownSync(Schemas.UpdateNotebookRequest)(payload),
          }),
          options,
        ),
      stop: (options: Mutation = {}) => this.#reply(api.stop(call(options)), options),
      restart: (options: Mutation = {}) =>
        this.#reply(api.restart(call(options)), options),
      cancel: (options: Mutation & { runId: string }) =>
        this.#reply(
          api.cancel({
            ...call(options),
            params: { ...params, runId: Schemas.RunId.make(options.runId) },
          }),
          options,
        ),
      interrupt: (options: Mutation = {}) =>
        this.#reply(api.interrupt(call(options)), options),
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
          api.save({
            ...call(options),
            headers: {
              ...this.#headers(options),
              expectedEtag: options.ifMatch ?? "*",
            },
            payload:
              options.decisions === undefined ? {} : { decisions: options.decisions },
          }),
          options,
        ),
      emit: (payload: typeof Schemas.EmitRequest.Type, options: Mutation = {}) =>
        this.#reply(api.emit({ ...call(options), payload }), options),
      execute: ({ code, ...options }: Mutation & { code: string }) =>
        this.#reply(api.execute({ ...call(options), payload: { code } }), options),
      configure: (payload: typeof Configure.Type, options: Mutation = {}) =>
        this.#reply(api.configure({ ...call(options), payload }), options),
      replaceBreakpoints: (
        cells: Readonly<Record<string, ReadonlyArray<number>>>,
        options: Mutation = {},
      ) =>
        this.#reply(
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
          options,
        ),
      setConfiguration: (payload: SetConfigurationPayload, options: Mutation = {}) =>
        this.#reply(
          this.#api["marimo.configuration"].setConfiguration({
            ...call(options),
            payload,
          }),
          options,
        ),
      commitBinding: (
        id: string,
        payload: typeof Commit.Encoded,
        options: Mutation = {},
      ) =>
        this.#reply(
          api.commitBinding({
            ...call(options),
            params: { ...params, id },
            payload: Schema.decodeUnknownSync(Commit)(payload),
          }),
          options,
          Schema.is(StaleBindingProblem),
        ),
      queryRelation: (execution: string, revision: string, query: Relations.Query) =>
        this.#send(
          api.queryRelation({
            params: { ...params, executionId: Schemas.ExecutionId.make(execution) },
            payload: { revision, query },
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
            payload: { revision, selection },
          }),
        ),
      exportRelation: (
        execution: string,
        revision: string,
        selection: Relations.ExportSelection,
      ) =>
        this.#send(
          api.exportRelation({
            params: { ...params, executionId: Schemas.ExecutionId.make(execution) },
            payload: { revision, format: "parquet", selection },
            responseMode: "response-only",
          }),
        ).pipe(
          Effect.flatMap((response) =>
            Option.match(HttpClientResponse.toWeb(response), {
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
            }),
          ),
        ),
      readOutput: (id: string, revision: string) =>
        this.#send(
          api.readOutput({
            params: { ...params, outputId: Schemas.ItemId.make(id) },
            query: { revision: Schemas.ItemId.make(revision) },
          }),
        ),
      readValue: (
        name: string,
        revision: typeof Schemas.Revision.Encoded,
        accept = "*/*",
      ) =>
        this.#send(
          api.readValue({
            params,
            query: {
              name,
              executionId: Schemas.ExecutionId.make(revision.execution_id),
              update: revision.update,
            },
            headers: { accept },
            responseMode: "response-only",
          }),
        ).pipe(
          Effect.flatMap((response) =>
            Option.match(HttpClientResponse.toWeb(response), {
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
            }),
          ),
        ),
    };
  }
}
export type NotebookClient = ReturnType<Client["notebook"]>;
