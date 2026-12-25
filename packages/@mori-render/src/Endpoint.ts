/**
 * The render endpoint a gateway serves at `POST /api/hosts/<id>/render`.
 *
 * The body names a notebook and a {@link Api.Request}, and the reply carries the
 * render's {@link Api.Metadata} and its bytes in base64. For each request, the endpoint
 * finds the notebook in the host's catalog, opens its stream, and renders the snapshot
 * the stream starts with, so a picture shows what the host held after the request
 * arrived, with every edit and run the host confirmed before. A stream kept from an
 * earlier render could still be behind. A host that does not answer fails the render. A
 * request whose caller leaves stops waiting, and its render stops with the last request
 * that wants it.
 *
 * @example
 * ```sh
 * curl -s "$GATEWAY/api/hosts/compose/render" \
 *   -H "Authorization: Bearer $SESSION" -H "Origin: $GATEWAY" \
 *   -d '{"notebook": "coffee.mori", "show": {"kind": "cell", "cell": "chart"}}' | jq -r .data | base64 -d > chart.png
 * ```
 *
 * @module
 */
import { StreamRefused } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";
import type * as Canvas from "@mori/protocol/Canvas";
import * as Clients from "@mori/view/Clients";
import * as Gateway from "@mori/view/Gateway";
import * as Snapshot from "@mori/view/Snapshot";
import { Cause, Duration, Effect, Exit, Option, Schema } from "effect";
import * as Api from "./Api.ts";
import * as Render from "./Render.ts";
import { RenderProblem } from "./Render.ts";

/** How long the host may take to show its catalog, and then the notebook. */
const patience = Duration.seconds(5);

/** The host a request renders on. */
export interface Host {
  readonly id: string;
  readonly url: string;
  /** Sends a request to the host's API with the credentials the gateway holds for it. */
  readonly fetch: typeof globalThis.fetch;
  /**
   * Reads the canvas file of the notebook with this id, for a host that keeps no canvas
   * in its notebooks. Answers null for a notebook with no such file to read, and rejects
   * with the reason when the file is there and does not read.
   */
  readonly layout: (
    notebook: string,
    signal: AbortSignal,
  ) => Promise<Canvas.Canvas | null>;
}

/** Who the render's notebook stream says is attached, from the caller's request. */
export type Attachment = Session.Attachment;

/** An HTTP answer: a status and a JSON body. */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Answers one render request. Aborting `signal` gives the request up, which stops the
 * render unless another request waits for the same picture.
 */
export type Handler = (
  host: Host,
  body: string,
  attachment: Attachment,
  signal: AbortSignal,
) => Promise<Answer>;

const decodeBody = Schema.decodeUnknownEffect(Schema.fromJsonString(Api.Body));

const problem = (status: number, failure: RenderProblem): Answer => ({
  status,
  body: {
    problem: { title: failure.title, detail: failure.detail },
    next: failure.next,
  },
});

const reasonOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Why the document could not be read: the host refused the token, or did not answer. */
const unread = (cause: unknown) =>
  Schema.is(StreamRefused)(cause) && (cause.status === 401 || cause.status === 403)
    ? new RenderProblem({
        title: "The host refused the token",
        detail: `The document could not be read: ${reasonOf(cause)}`,
        next: "Add the host again with its current token, then render again.",
        status: 422,
      })
    : new RenderProblem({
        title: "The host does not answer",
        detail: `The document could not be read: ${reasonOf(cause)}`,
        next: "Check the host is still running, then render again.",
        status: 503,
      });

/** The state of the notebook `reference` names on the host, read anew. */
const read = Effect.fnUntraced(function* (
  client: ReturnType<typeof Session.connect>,
  host: string,
  reference: string,
) {
  const timeout = Duration.toMillis(patience);
  const { notebooks } = yield* Effect.acquireUseRelease(
    Effect.sync(() => new Session.HostSession(client)),
    (catalog) =>
      Effect.tryPromise({
        try: () => catalog.waitFor((state) => state.phase === "live", timeout),
        catch: unread,
      }),
    (catalog) => Effect.sync(() => catalog.close()),
  );
  const record = Session.notebookNamed(notebooks.values(), reference);

  if (record === undefined) {
    return yield* new RenderProblem({
      title: "Unknown notebook",
      detail: `Host ${host} has no notebook ${reference}.`,
      next: "List the host's notebooks and name one by its id, path, or name.",
      status: 404,
    });
  }

  return yield* Effect.acquireUseRelease(
    Effect.sync(() => new Session.NotebookSession(client.notebook(record.id))),
    (session) =>
      Effect.tryPromise({
        try: () => session.waitFor((state) => state.phase === "live", timeout),
        catch: unread,
      }),
    (session) => Effect.sync(() => session.close()),
  );
});

/** `snapshot` with the canvas its layout file holds, when the notebook keeps none itself. */
const placed = (
  host: Host,
  snapshot: Snapshot.Snapshot,
  notebook: string,
  show: Api.Show,
) =>
  show.kind === "cell" || snapshot.operations.includes("mori.notebook.configure")
    ? Effect.succeed(snapshot)
    : Effect.tryPromise({
        try: (signal) => host.layout(notebook, signal),
        catch: (cause) =>
          new RenderProblem({
            title: "The canvas could not be read",
            detail: cause instanceof Error ? cause.message : String(cause),
            next: "Render a cell, or repair the canvas file and render again.",
          }),
      }).pipe(
        Effect.map((canvas) => (canvas === null ? snapshot : { ...snapshot, canvas })),
      );

/** Builds the handler. It renders with the {@link Render.Service} in context. */
export const make: Effect.Effect<Handler, never, Render.Service> = Effect.gen(
  function* () {
    const renderer = yield* Render.Service;
    const context = yield* Effect.context<never>();

    const answer = Effect.fnUntraced(function* (
      host: Host,
      text: string,
      attachment: Attachment,
    ) {
      const body = yield* decodeBody(text).pipe(
        Effect.mapError(
          (error) =>
            new RenderProblem({
              title: "The request does not match the render endpoint",
              detail: error.message,
              next: "Send a notebook and what to `show`: a cell, a frame, or the canvas.",
            }),
        ),
      );
      const { notebook: reference, ...request } = body;
      const client = Session.connect({ url: host.url, fetch: host.fetch, attachment });
      const state = yield* read(client, host.id, reference);
      const notebook = state.notebook?.id ?? reference;
      const snapshot = yield* placed(
        host,
        Snapshot.fromState(state),
        notebook,
        request.show,
      );
      const gateway = Gateway.Service.of({
        origin: host.url,
        identity: attachment.identity ?? "mori-render",
        fetch: host.fetch,
        attachment,
        clock: undefined,
        request: () =>
          Effect.fail(
            new Gateway.Unreachable({
              message: "A render reaches its host directly.",
            }),
          ),
        authorize: () => {},
      });
      // The views' own requests go straight to the host, as this one's stream does.
      Clients.assign(gateway, host.id, client);
      const rendered = yield* renderer
        .render({
          target: { host: host.id, notebook },
          snapshot,
          request,
          relay: async (path, query, signal) => {
            const response = await host.fetch(`${host.url}${path}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: query,
              signal,
            });
            return {
              status: response.status,
              type: response.headers.get("content-type") ?? "application/json",
              body: await response.text(),
            };
          },
        })
        .pipe(Effect.provideService(Gateway.Service, gateway));
      return {
        status: 200,
        body: {
          render: rendered.metadata,
          data: Buffer.from(rendered.data).toString("base64"),
        } satisfies Api.Reply,
      } satisfies Answer;
    });

    return (host, body, attachment, signal) =>
      Effect.runPromiseExitWith(context)(
        answer(host, body, attachment).pipe(
          // The answer says only that the render died, so the log says where.
          Effect.tapCause((cause) =>
            Cause.hasDies(cause)
              ? Effect.logError("mori.render.failed", cause).pipe(
                  Effect.annotateLogs({ host: host.id }),
                )
              : Effect.void,
          ),
        ),
        { signal },
      ).then((exit) => {
        if (Exit.isSuccess(exit)) {
          return exit.value;
        }
        const failure = Option.getOrUndefined(Exit.findErrorOption(exit));
        return failure === undefined
          ? problem(
              500,
              new RenderProblem({
                title: "The render failed",
                detail: reasonOf(Cause.squash(exit.cause)),
                next: "Try again, or read the output with notebook_read (`output`).",
              }),
            )
          : problem(failure.status ?? 422, failure);
      });
  },
);
